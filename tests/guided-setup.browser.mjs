import {chromium} from 'playwright';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {guides,setup} from '../Admin/js/guide-catalog.js';

const read=file=>readFileSync(file,'utf8');
const html=read('Admin/index.html'),ui=read('Admin/js/ui.js');
const ids=[...ui.slice(ui.indexOf('export const TAB_DEFS'),ui.indexOf('const ALL_TABS')).matchAll(/\['([^']+)',/g)].map(m=>m[1]);
assert.deepEqual(new Set(guides.map(g=>g.tab)),new Set(ids));
assert.equal(new Set(guides.map(g=>g.key)).size,guides.length);
assert.ok(setup.every(key=>guides.some(g=>g.key===key)));
const templates=html+['catalog','loyalty-view','menu-bank','staff-management'].map(f=>read('Admin/js/features/'+f+'.js')).join('');
for(const guide of guides)for(const step of guide.steps){
 assert.ok(step.label && step.detail && step.selector,guide.key);
 for(const [,id] of step.selector.matchAll(/#([a-zA-Z0-9_-]+)/g)){
   assert.ok(templates.includes('id="'+id+'"')||id.startsWith('lyd-tab-')&&templates.includes("['"+id.slice(8)+"',"),'Missing guide control '+id);
 }
}
const slice=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
const files={
 '/':'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>'+read('Admin/style.css')+read('Admin/guided-setup.css')+
 'body{display:block!important;height:auto!important;overflow:auto!important;padding:10px!important;margin:0!important} .tab-content:not(.hidden){display:block!important}.hidden,[hidden]{display:none!important}#staffModal.active{display:flex!important}</style>'+
 '<button id="fhGuideMobile">?</button><button id="fhGuideOpen">Guide</button><span id="currentTabTitle">Settings</span><div id="fhWelcome" hidden><button id="fhWelcomeHide"></button><button id="fhSetupOpen"></button></div>'+
 slice('<div id="tab-settings"','<div id="tab-customers"').replace('tab-content hidden','tab-content')+
 slice('<section id="tab-staff-management"','<section id="tab-riders"')+
 slice('<!-- STAFF MANAGEMENT MODAL -->','<!-- CUSTOMER NOTIFICATION CHECKLIST COMPOSER -->')+
 '<script type="module" src="/js/guided-setup.js"></script>',
 '/js/guided-setup.js':read('Admin/js/guided-setup.js'),
 '/js/guide-catalog.js':read('Admin/js/guide-catalog.js'),
 '/js/state.js':"export const state=window.state={adminData:{role:'admin'},features:{},currentActiveTab:'settings'};",
 '/js/firebase.js':"export const Outlet={current:'demo'}, BUSINESS_ID=()=>'b',auth={currentUser:{uid:'test'}};",
 '/js/ui.js':`import {state} from './state.js';
 state.features.expense=true;
 export const TAB_DEFS=${JSON.stringify(ids.map(id=>[id,id]))}, SETUP_TABS=[],canAccessTab=id=>state.adminData.role==='admin'||id==='dashboard';
 export function switchTab(id){state.currentActiveTab=id;document.querySelectorAll('.tab-content').forEach(p=>p.classList.toggle('hidden',p.id!=='tab-'+id));document.getElementById('currentTabTitle').textContent=id;}
 document.getElementById('smWorkspace').hidden=false;
 document.getElementById('smGate').hidden=true;
 document.getElementById('btnAddStaff').onclick=()=>document.getElementById('staffModal').classList.add('active');
 document.querySelectorAll('[data-settings-section]').forEach(el=>el.style.display=el.dataset.settingsSection==='general'?'':'none');
 `
};
const browser=await chromium.launch({args:['--no-sandbox']});
try {
 for(const width of [1366,360]){
 const p=await browser.newPage({viewport:{width,height:width===360?740:597}});
 p.setDefaultTimeout(4500);
 const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 await p.route('**/*',r=>{const path=new URL(r.request().url()).pathname;return Object.hasOwn(files,path)?r.fulfill({body:files[path],contentType:path==='/'?'text/html; charset=utf-8':'application/javascript'}):r.abort()});
 await p.goto('http://guide.test/');
 const click=s=>p.locator(s).click(), action=name=>p.locator('#fhCoach').getByRole('button',{name,exact:true}).click();
 const rail=p.locator('#fhSettingsTabs');
 await p.waitForFunction(()=>document.querySelector('.fh-next')?.disabled===false);
 await click('.fh-next');
 await p.waitForFunction(()=>document.getElementById('fhSettingsTabs').scrollLeft>50);
 await rail.locator('button').first().focus();await p.keyboard.press('End');
 assert.equal(await p.evaluate(()=>document.activeElement.dataset.subtab),'security-audit');
 await p.keyboard.press('Home');
 await rail.evaluate(el=>{el.scrollLeft=0;el.dispatchEvent(new WheelEvent('wheel',{deltaY:110,cancelable:true}))});
 assert.ok(await rail.evaluate(el=>el.scrollLeft>0));
 const cards=await p.locator('.fh-alert-grid .notification-setting-group').evaluateAll(ns=>ns.map(n=>n.getBoundingClientRect().top));
 assert.equal(cards.length,4);assert.equal(cards[0]===cards[1],width>600);
 assert.ok(await rail.evaluate(el=>el.getBoundingClientRect().right<=innerWidth));
 const opener=width===360?'#fhGuideMobile':'#fhGuideOpen';
 await click('.fh-directory summary');
await p.locator('.fh-directory button').filter({hasText:'Delivery Fee'}).click();
assert.equal(await p.locator('.fh-directory').evaluate(el=>el.open),false);
await click(opener);
assert.equal(await p.locator('.fh-lesson:visible').count(),1);
await click('.fh-other');
assert.ok(await p.locator('.fh-lesson:visible').count()>1);
await action('First setup');
assert.equal(await p.locator('.fh-lesson:visible').count(),1);
 assert.ok(await p.locator('#fhCoach .fh-lesson').count()>10);
 await action('All guides');
 assert.equal(await p.locator('.fh-lesson').filter({hasText:'Record a business expense'}).count(),1);
 await p.locator('.fh-lesson').filter({hasText:'First employee to first payroll'}).click();
 assert.match(await p.locator('#fhCoach').innerText(),/0\/5 reviewed/);
    assert.ok(await p.locator('#fhCoach progress').evaluate(el=>el.max<=10));
    await click('#btnAddStaff');
 await p.locator('#staffName.fh-spot').waitFor();
 await p.locator('#staffName').fill('Private sample name');
 await action('Next');await p.locator('#staffEmail.fh-spot').waitFor();
 await action('Minimise');await click('#fhCoach button');
 await action('Close guide');
 await p.evaluate(()=>document.getElementById('staffModal').classList.remove('active'));
 await click(opener);
 await p.locator('.fh-lesson').filter({hasText:'Resume at 3'}).click();
 await action('Find previous control');await click('#btnAddStaff');await p.locator('#staffName.fh-spot').waitFor();await action('Next');
 await p.locator('#staffEmail.fh-spot').waitFor();
 assert.equal(await p.evaluate(()=>JSON.stringify(localStorage).includes('Private sample name')),false);
 assert.ok(await p.locator('#fhCoach').evaluate(n=>n.getBoundingClientRect().right<=innerWidth));
 await p.evaluate(()=>{window.state.adminData.role='cashier'});
 await p.locator('#fhCoach').waitFor({state:'hidden'});
 assert.equal(await p.locator('.fh-spot').count(),0);
 assert.deepEqual(errors,[]);
 await p.close();console.log('Guide navigation, privacy and Settings passed at '+width);
 }
}finally{await browser.close()}
