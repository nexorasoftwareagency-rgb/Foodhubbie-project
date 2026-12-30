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
async function verify(){
 const uid='qa_marigold_301226_812a97';
 const profile=await db('admins/'+uid);
 if(profile.outlet!==oid||profile.businessId!==bid||profile.isSuper||profile.isSupreme)throw Error('Wrong training login');
 const o=await db(path);
 if(o?.metadata?.seededBy!=='guided-training-301226-r1'||o.training!==true||o.email!==email)throw Error('Wrong outlet');
 const store=o.settings.Store;
 const values={websiteAbout:'Marigold Kitchen is a training restaurant with sample pizzas, pasta, sides and desserts. No real orders are accepted.',websiteTheme:'burnt-orange',websiteShowMenu:true,appWelcomeMessage:'Welcome to Marigold Kitchen. Training only. All orders and payments are simulated.',themeColor:'#C65318',loyaltyEnabled:true,'appFeatures/loyalty':true,minOrder:149,deliveryFee:29,gstRate:5,dineInEnabled:true,deliveryEnabled:true,pickupEnabled:true};
 const add=Object.fromEntries(Object.entries(values).filter(([key])=>key.split('/').reduce((a,k)=>a?.[k],store)==null));
 if(Object.keys(add).length)await db(path+'/settings/Store','PATCH',add);
 const after=await db(path+'/settings/Store');
 if(!after.websiteAbout||!after.appWelcomeMessage||!after.loyaltyEnabled||!after.appFeatures?.loyalty)throw Error('Missing settings');
 console.log('Verified website draft, customer app welcome, app theme, service options and rewards');
 console.log('QA active tables '+Object.values(o.tableSessions).filter(s=>s.status==='active').length+'; payroll staff '+Object.keys(o.staff).length+'; open attendance '+Object.values(o.attendance).flatMap(d=>Object.values(d)).filter(a=>a.inAt&&!a.outAt).length);
 console.log('QA number of sample orders '+Object.keys(o.orders).length+'; menu '+Object.keys(o.dishes).length+'; closed payroll runs '+Object.keys(o.payrollRuns).length);
 assert.equal(await db('outletIndex/'+oid),null);
 assert(!o.whatsapp&&!o.bot.promotions.enabled&&!o.settings.Delivery.notifyPhone);
 console.log('Verified disconnected external delivery and no public menu index');
}
const crypto=require('node:crypto');
const {chromium}=require('playwright');
const uid='qa_marigold_301226_812a97',stamp='guided-training-301226-r1';
async function main(){
 await verify();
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
 if(await db(path+'/metadata/loginFinalised'))throw Error('Already finalised');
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
      const rows=await p.locator('#payPreviewBody tr').count();const active=Object.values(await db(path+'/staff')).filter(s=>s.isActive!==false&&s.rate>0);
      console.log('QA payroll preview rows '+rows+' eligible '+active.length);
      assert.equal(active.length,4);assert.equal(rows,active.length);
      const [download]=await Promise.all([p.waitForEvent('download'),click('#btnPayCsv')]);
      const csv=require('node:fs').readFileSync(await download.path(),'utf8');
      assert(csv.includes('NetPay')&&csv.trim().split('\n').length===active.length+1);assert(active.every(s=>csv.includes(s.displayName)));
      console.log('Verified export of four eligible payroll lines and historical closed run');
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
 await db(path+'/metadata/loginFinalised','PUT',true);
 }finally{await browser.close()}
}
main().catch(e=>{console.log('Issue '+(e.code||e.name)+' '+e.message.split('\n')[0].slice(0,100));process.exitCode=1;});
