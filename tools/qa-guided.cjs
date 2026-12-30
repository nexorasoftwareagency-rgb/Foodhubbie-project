const admin=require('../bot/node_modules/firebase-admin');
const assert=require('node:assert/strict');
const key=JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
delete process.env.FIREBASE_SERVICE_ACCOUNT;
assert.equal(key.project_id,'foodhubbie-10');
const base='https://foodhubbie-10-default-rtdb.firebaseio.com';
const bid='training-marigold-301226', oid='marigold301226', name='Marigold Kitchen · Training',email='marigold301226@example.invalid';
const cred=admin.credential.cert(key);
admin.initializeApp({credential:cred,databaseURL:base});
const root='businesses/'+bid, path=root+'/outlets/'+oid;
async function db(p,method='GET',body){
 const {access_token}=await cred.getAccessToken();
 const res=await fetch(base+'/'+p+'.json',{method,headers:{Authorization:'Bearer '+access_token,'content-type':'application/json',...(method==='PUT'?{'if-match':'null_etag'}:{})},body:body===undefined?undefined:JSON.stringify(body)});
 if(!res.ok)throw Error(method+' failed '+res.status+' for '+p.split('/')[0]);
 return res.json();
}
const crypto=require('node:crypto');
const {chromium}=require('playwright');
const uid='qa_marigold_301226_812a97',stamp='guided-training-301226-r1';
async function main(){
 const profile=await db('admins/'+uid),user=await admin.auth().getUser(uid);
 assert.equal(profile.businessId,bid);assert.equal(profile.outlet,oid);assert.equal(user.email,email);
 assert.equal(profile.role,'Admin');assert(!profile.isSuper&&!profile.isSupreme);
 assert.equal(await db(path+'/metadata/seededBy'),stamp);
 const browser=await chromium.launch({args:['--no-sandbox']});
 try{
 const p=await browser.newPage({viewport:{width:1366,height:720},timezoneId:'Asia/Kolkata'});
 p.setDefaultTimeout(9000);
 let errors=[];
 p.on('pageerror',e=>errors.push(e.name));
 p.on('console',msg=>{if(msg.type()==='error'&&/permission.denied|PERMISSION_DENIED/i.test(msg.text()))errors.push('Permission denied')});
 const $=s=>p.locator(s).first(), click=async s=>$(s).click(), wait=async s=>$(s).waitFor({state:'visible'});
 await p.goto('https://app.foodhubbie.in/index.html?email='+encodeURIComponent(email),{waitUntil:'domcontentloaded'});
 await wait('#loginEmail');
 assert.equal(new URL(p.url()).origin,'https://app.foodhubbie.in');
 const password=crypto.randomBytes(24).toString('base64url');
 const encrypted=crypto.publicEncrypt({key:Buffer.from('MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAteNVEkFMlkRaUk+oxlvyQLebKUXbIDOcD1AmE6VlMAwCsSSzNmsETjnyzcHxqWek59f0r4aUPQkKw5YTewZQsZRXS+DxgNaJpWFU8o7LybQTMdPCQWvFT5EwqeJhxpUFOXBJmIT68wntshWtqWdamjC5yp76QmaGIgqFG+AH5q92+MEsFN7uaauFIPb7eTryYN8hGZ82nX0gGzAofvUFiiNEI8L3oaMHk55cS+78sTMkA/jLycrr+viKpugsfAZpcEn9UvLz0XwGiHI4HN7POAFVMFZx6pp4W2s9XDW8/qhla0uJi8uD5TQGlaLtzb9TpHL1+nw/wtr9tai5EQsOzQIDAQAB','base64'),type:'spki',format:'der',oaepHash:'sha256'},Buffer.from(password));
 console.log('Envelope '+encrypted.toString('base64'));
 await admin.auth().updateUser(uid,{password});
 await $('#loginEmail').fill(email);await $('#loginPassword').fill(password);
 await click('#loginBtn');await wait('#fhGuideOpen');
 console.log('Verified login on live Admin');
 await p.waitForFunction(()=>/marigold/i.test(document.querySelector('#outletBadge')?.innerText||''),null,{timeout:15000});
 console.log('Verified correct training outlet');
 const nav=async id=>{
   const btn='.nav-btn[data-tab="'+id+'"]';
   await click(btn);await wait('#tab-'+id+':visible');
 };
 await click('#fhSetupOpen');await wait('#fhCoach .fh-lesson');
 console.log('QA setup lessons '+await p.locator('#fhCoach .fh-lesson').count());
 await p.locator('#fhCoach').getByText('All guides',{exact:true}).click();
 console.log('QA accessible guides '+await p.locator('#fhCoach .fh-lesson').count());
 await click('#fhCoach [aria-label="Close guide"]');
 const sections=['settings','menu','staff-management','orders','live','tables','inventory','riders','customers','loyalty','reports','riderAnalytics','liveTracker','expenses','notifications','feedback','payments','costs','promotions','customer-app','discounts','chat','walkin'];
 const failed=[];
 for(const id of sections){
  try{
    await nav(id);
    await click('#fhGuideOpen');await wait('#fhCoach .fh-lesson');
    const count=await p.locator('#fhCoach .fh-lesson').count();
    if(id==='staff-management'){
      await p.locator('#fhCoach .fh-lesson').filter({hasText:'First employee to first payroll'}).click();
      await wait('#btnAddStaff.fh-spot');await click('#btnAddStaff');await wait('#staffName.fh-spot');
      console.log('Verified staff guide advances into the live form');
      await click('#fhCoach [aria-label="Close guide"]');
      await click('#staffModal [data-action=closeStaffModal]');
      await wait('#staffTableBody .staff-row');
      console.log('QA staff profiles '+await p.locator('#staffTableBody .staff-row').count());
      for(const pane of ['roles','attendance','shifts','leave','payroll']){
        await click('[data-sm-page='+pane+']');await wait('[data-sm-pane='+pane+']');
      }
      await click('#btnPayPreview');
      const attendance=await db(path+'/attendance');
      let fixed=0;
      const field='#payPreviewNote input[type=datetime-local]';
      const waitResult=()=>wait(field+', #payPreviewBody tr');
      await waitResult();
      for(const day of Object.keys(attendance).sort()){
        for(const staff of ['staff_s1','staff_s3']){
          const a=attendance[day][staff];
          if(!a?.inAt || a.outAt || !await $(field).isVisible())continue;
          const note=await $('#payPreviewNote').innerText();
          const person=await db(path+'/staff/'+staff+'/displayName');
          if(!note.includes(person)||!note.includes(day))continue;
          const end=Math.min(Date.now()-120000,Date.parse(a.inAt)+8*3600000);
          if(end<=Date.parse(a.inAt))continue;
          await $(field).fill(new Date(end+19800000).toISOString().slice(0,16));
          await click('#payPreviewNote button');
          await p.waitForFunction(prev=>document.querySelector('#payPreviewNote').innerText!==prev,note);
          await waitResult();fixed++;
        }
      }
      console.log('QA corrected sample attendance '+fixed);
      if(await $(field).isVisible()){
        const saved=Object.values(await db(path+'/payrollRuns'))[0];
        await $('#payPeriodStart').fill(saved.periodStart);await $('#payPeriodEnd').fill(saved.periodEnd);await click('#btnPayPreview');
        console.log('QA previewing closed period');
      }
      await wait('#payPreviewBody tr');await wait('#payRunsList [data-run-csv]');
      const rows=await p.locator('#payPreviewBody tr').count();assert.equal(rows,5);
      const [download]=await Promise.all([p.waitForEvent('download'),click('#btnPayCsv')]);
      const csv=require('node:fs').readFileSync(await download.path(),'utf8');
      assert(csv.includes('NetPay')&&csv.trim().split('\n').length===6);
      console.log('Verified export of five payroll lines and historical closed run');
      console.log('QA payroll preview lines '+await p.locator('#payPreviewBody tr').count());
    }else{
      await click('#fhCoach [aria-label="Close guide"]');
      if(id==='settings'){
        await wait('#settingStoreName');await p.waitForFunction(()=>/Marigold/.test(document.querySelector('#settingStoreName').value));
        await click('.fh-next');await p.waitForFunction(()=>document.querySelector('#fhSettingsTabs').scrollLeft>5);
        assert.equal(await p.locator('.fh-alert-grid .notification-setting-group').count(),4);
        console.log('Verified settings scrolling, four notification panels, store name');
      }
      if(id==='menu'){
        for(const group of ['categories','combos','menu']){
          await click('.mc-subtab[data-tab='+group+']:visible');await wait('#tab-'+group+':visible');
          await click('#fhGuideOpen');await wait('#fhCoach .fh-lesson');await click('#fhCoach [aria-label="Close guide"]');
          console.log('Verified menu section '+group);
        }
        await p.getByText('Margherita',{exact:true}).first().waitFor({state:'visible'});
        await click('#fhGuideOpen');await p.locator('#fhCoach .fh-lesson').filter({hasText:'Create a dish from scratch'}).click();
        await click('#btnAddDishChoice.fh-spot');await click('[data-choice=self].fh-spot');await wait('#dishCategory.fh-spot');
        await click('#fhCoach [aria-label="Close guide"]');
        console.log('Verified menu guide reaches category selection');
        await p.reload({waitUntil:'domcontentloaded'});await wait('#fhGuideOpen');
      }
    }
    console.log('QA page '+id+' guides '+count);
  }catch(e){failed.push(id);console.log('Issue '+id+' '+e.name+' '+String(e.message).split('\n').filter(x=>x.includes('waiting for locator')).join(' ').slice(0,105));await p.reload({waitUntil:'domcontentloaded'});await wait('#fhGuideOpen');}
 }
 console.log('QA summary '+(sections.length-failed.length)+' of '+sections.length+' modules; errors '+errors.length+' '+[...new Set(errors)].join(','));
 await p.setViewportSize({width:390,height:844});
 await p.goto('https://app.foodhubbie.in/index.html#settings',{waitUntil:'domcontentloaded'});
 await p.reload({waitUntil:'domcontentloaded'});
 await wait('#fhGuideMobile');await click('#fhGuideMobile');await wait('#fhCoach .fh-lesson');
 console.log('Verified mobile guide opens');
 if(failed.length)throw Error('Incomplete '+failed.join(','));
 }finally{await browser.close()}
}
main().catch(e=>{console.log('Issue '+(e.code||e.name)+' '+e.message.split('\n')[0].slice(0,100));process.exitCode=1;});
