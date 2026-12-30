import { chromium } from 'playwright';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const read=p=>readFileSync(p,'utf8');
const html=read('Admin/index.html'), ui=read('Admin/js/ui.js');
const slice=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b));
const files={
 '/': '<meta name="viewport" content="width=device-width"><style>.hidden,[hidden]{display:none!important}'+read('Admin/staff-workspace.css')+'</style>'+
 slice('<section id="tab-staff-management"', '<section id="tab-riders"').replace('tab-content hidden','tab-content')+
 slice('<!-- STAFF MANAGEMENT MODAL -->','<!-- CUSTOMER NOTIFICATION CHECKLIST COMPOSER -->')+
 '<script type="module">import * as sm from "/js/features/staff-management.js";window.sm=sm;await sm.mountStaff()</script>',
 '/js/features/staff-management.js':read('Admin/js/features/staff-management.js'),
 '/shared/payroll-math.js':read('shared/payroll-math.js'),
 '/js/state.js':"export const state=window.state={currentActiveTab:'staff-management',adminData:{role:'Admin',uid:'boss'},features:{}};",
 '/js/ui.js':"import {state} from './state.js';export const loadLucide=async()=>null;"+ui.slice(ui.indexOf('export const TAB_DEFS'),ui.indexOf('export const canEditTab')),
 '/js/utils.js':`export const logAudit=()=>{},showToast=msg=>console.log('Toast',msg),showConfirm=async()=>true,hashPin=()=>'pin-test',hashEmail=()=>'hash',escapeHtml=String,showPinModal=()=>{},capitalize=String,formatRelativeTime=String,logStaffChange=()=>{},showPinPrompt=()=>{};`,
 '/js/firebase.js':`
 const data=window.records={}, listeners=new Map(), clean=p=>p.replace(/^businesses\\/b\\/outlets\\/o\\//,'');
 const snap=p=>{const value=structuredClone(clean(p).split('/').reduce((a,k)=>a?.[k],data)??null);
 return {val:()=>value,exists:()=>value!=null,forEach:fn=>Object.entries(value||{}).forEach(([key,v])=>fn({key,val:()=>v}))}};
 export const BUSINESS_ID=()=>'b',db={},Outlet={current:'o',ref:String,staff:id=>'staff/'+id},ref=(_,p='')=>p,
 get=async p=>snap(p),set=async(p,v)=>{p=clean(p);const parts=p.split('/'),k=parts.pop(),parent=parts.reduce((a,x)=>a[x]??={},data);parent[k]=structuredClone(v);
 for(const [path,fn] of listeners)if(p===path||p.startsWith(path+'/'))fn(snap(path))},
 update=async(p,obj)=>{for(const [k,v] of Object.entries(obj))await set(p?p+'/'+k:k,v)},
 push=(p,v)=>set(p+'/request',v),remove=p=>set(p,null),
 onValue=(p,fn)=>{listeners.set(p,fn);fn(snap(p));return ()=>listeners.delete(p)},
 query=String,orderByChild=String,equalTo=String,runTransaction=async(p,fn)=>{const v=fn(snap(p).val());if(v!==undefined)await set(p,v);return {committed:v!==undefined,snapshot:snap(p)}},
 auth={currentUser:{uid:'boss'}},signOut=()=>{},createUserWithEmailAndPassword=async()=>({user:{uid:'junior'}}),sendPasswordResetEmail=async()=>{window.mails=(window.mails||0)+1},getSecondaryAuth=()=>({});
 `
};
const browser=await chromium.launch({args:['--no-sandbox']});
try {
 const p=await browser.newPage(), errors=[];
 p.setDefaultTimeout(4000);
 p.on('pageerror',e=>{errors.push(e.message);console.error(e.stack)});
 p.on('console',m=>console.log(m.text()));
 await p.route('**/*',r=>{const path=new URL(r.request().url()).pathname;return Object.hasOwn(files,path)?r.fulfill({body:files[path],contentType:path==='/'?'text/html; charset=utf-8':'application/javascript'}):r.abort()});
 await p.goto('http://fixture.test/');
 const click=s=>p.locator(s).first().click(), fill=(s,v)=>p.locator(s).first().fill(v), tab=id=>click('[data-sm-page="'+id+'"]');
 await click('#smGate button');
 await click('#btnAddStaff');
 await fill('#staffName','Asha');
 await fill('#staffEmail','asha@example.test');
 await fill('#staffInitialPassword','Example123!');
 await fill('#staffRate','30000');
 await click('#staffSubmitBtn');
 await p.waitForFunction(()=>window.records.staff?.junior?.rate==30000);
 await fill('#smSearch','zzzz');
 assert.equal(await p.locator('.btn-edit-staff').count(),0);
 await fill('#smSearch','Asha');
 await click('.btn-edit-staff');
 await fill('#staffName','Asha K');
 await click('#staffSubmitBtn');
 await p.waitForFunction(()=>records.staff.junior.displayName==='Asha K');
 await click('.btn-reset-pin');await p.waitForFunction(()=>records.staff.junior.counterPinHash==='pin-test');
 await click('.btn-send-password-reset');await p.waitForFunction(()=>window.mails===2);
 await click('.btn-disable-staff');await p.waitForFunction(()=>records.staff.junior.isActive===false);
 await click('.btn-enable-staff');await p.waitForFunction(()=>records.staff.junior.isActive===true);
 await tab('roles');await click('#btnAddRole');await fill('#roleName','Helper');await click('#roleSelectAllTabs');await click('#roleSaveBtn');
 await p.waitForFunction(()=>Object.values(records.settings.roles||{}).some(x=>x.name==='Helper'));
 await tab('attendance');await click('[data-att=in]');await click('[data-att=out]');
 await tab('shifts');await fill('[data-shift-field=start]','09:00');await fill('[data-shift-field=end]','17:00');await click('#btnShiftSave');
 await p.waitForFunction(()=>!!records.shifts);
 await click('[data-shift-add]');
 await p.locator('[data-shift-field=start]').nth(1).fill('15:00');
 await p.locator('[data-shift-field=end]').nth(1).fill('18:00');
 await click('#btnShiftSave');
 assert.equal(await p.evaluate(()=>Object.values(records.shifts)[0].junior.length),1);
 await tab('leave');await click('#btnLeaveAdd');
 const today=new Date().toISOString().slice(0,10);
 await fill('#leaveFrom',today);await fill('#leaveTo',today);await click('#btnLeaveSubmit');await click('[data-leave-reject]');
 await p.waitForFunction(()=>records.leave.request.status==='rejected');
 await click('#btnLeaveAdd');await click('#btnLeaveSubmit');await click('[data-leave-approve]');
 await p.waitForFunction(()=>records.leave.request.status==='approved');
 await p.evaluate(day=>{
   records.attendance[day].junior={inAt:new Date(Date.now()-7200000).toISOString()};
   records.leave.request.paid=false;
   records.leave.duplicate={...records.leave.request};
 },today);
 await tab('payroll');await click('#btnPayPreview');
 await fill('#payPreviewNote input',new Date(Date.now()-3600000).toISOString().slice(0,16));
 await click('#payPreviewNote button');
 await p.waitForFunction(day=>records.attendance[day].junior.correctedBy==='boss',today);
 const [csv]=await Promise.all([p.waitForEvent('download'),click('#btnPayCsv')]);
 assert.match(read(await csv.path()),/Asha K/);
 await click('#btnPayClose');
 await p.waitForFunction(()=>!!records.payrollRuns);
 const deduction=await p.evaluate(()=>Object.values(Object.values(records.payrollRuns)[0].lines)[0].unpaidLeaveDeduction);
 assert.ok(deduction>900 && deduction<1100,'overlapping unpaid leave counts once');
 await p.setViewportSize({width:360,height:780});
 for(const role of ['Manager','cashier','custom']){
   await p.evaluate(async r=>{window.dispatchEvent(new Event('fh-staff-exit'));state.adminData.role=r;await sm.mountStaff()},role);
   assert.equal(await p.isVisible('#smWorkspace'),role==='Manager');
   if(role==='Manager'){await tab('roles');assert.equal(await p.isVisible('#btnAddRole'),false)}
   else assert.equal(await p.locator('#staffTableBody').innerText(),'');
 }
 assert.deepEqual(errors,[]);
 console.log('All six Staff Management sections and role changes passed with simulated Firebase');
} finally {await browser.close()}
