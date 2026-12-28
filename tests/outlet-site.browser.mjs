import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
const read = f => fs.readFileSync(new URL('../'+f,import.meta.url),'utf8');
const fixture = {
  'outletIndex/out-1': {bid:'business-1',name:'Demo Cafe',exact:true},
  'businesses/business-1/outlets/out-1/settings/Store': {storeName:'Demo Cafe',address:'42 Test Road',
    whatsappNumber:'9000000000',shopOpenTime:'11:00',shopCloseTime:'20:00',wifiPass:'PRIVATE-FIXTURE-ONLY'},
  'businesses/business-1/outlets/out-1/categories': {c:{name:'Main'}},
  'businesses/business-1/outlets/out-1/dishes': {dish:{category:'Main',name:'Test Dish',price:150}},
};
const firebaseModule = `
export const BUSINESS_ID=()=> 'business-1';
export const Outlet={current:'out-1',ref:key=>'businesses/business-1/outlets/out-1/'+key};
export const db={};
export const ref=(_db,path)=>path;
export const orderByChild=key=>key;
export const equalTo=value=>value;
export const query=(path,key,value)=>({path,key,value});
export const get=async p=>({val:()=>typeof p==='string' ? window.__seed[p]??null :
  Object.fromEntries(Object.entries(window.__seed)
    .filter(([path, record])=>path.startsWith(p.path+'/') && record[p.key]===p.value)
    .map(([path, record])=>[path.split('/').at(-1),record]))});
`;
const adminHtml=read('Admin/index.html').match(/<section class="glass-card p-20 grid-full" data-settings-section="website" aria-labelledby="restaurantWebsiteTitle" style="display:none">[\s\S]*?<\/section>/)?.[0];
const generalHtml=read('Admin/index.html').match(/<section class="glass-card p-20 grid-full" data-settings-section="general" aria-labelledby="restaurantWebsiteLinkTitle">[\s\S]*?<\/section>/)?.[0];
assert(adminHtml && generalHtml);
const adminScript = '<script type="module">import { loadRestaurantWebsiteFields, loadRestaurantWebsiteLink, resetRestaurantWebsitePreview, restaurantWebsiteFields } from "/Admin/js/features/restaurant-website.js"; resetRestaurantWebsitePreview(); loadRestaurantWebsiteFields({}); await loadRestaurantWebsiteLink(); document.querySelector("[data-settings-section=website]").style.display = ""; window.__websiteFields=restaurantWebsiteFields; window.__ready=true;</script>';
const supremeScript = '<main id="app-main"></main><script type="module">import {render} from "/js/features/restaurant-website.js"; await render("business-1","out-1"); window.__ready=true;</script>';
const b=await chromium.launch();
try {
  for (const role of ['owner','manager','super','support','claim-only','supreme','delegated']) {
    const ctx=await b.newContext();
    const pp=await ctx.newPage();
    await pp.addInitScript(({role,seed})=>{
      window.__seed=seed;
      if(role==='owner'){
        window.__seed['outletSitePublications/reserved-cafe']={bid:'business-1',oid:'out-1',active:true};
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async href=>{window.__copied=href;}}});
      }
      window.__writes=[];
      window.__confirm=true;
      const user={uid:'fixture-user',getIdTokenResult:async()=>({claims:{canPublishOutletSite:['delegated','claim-only'].includes(role)}})};
      const mock=(p)=>({
        once:async()=>({val:()=>p==='admins/fixture-user'?{isSupreme:role==='supreme',isSuper:['super','supreme','delegated'].includes(role),role}:window.__seed[p]??null}),
        orderByChild:()=>({equalTo:oid=>({
          once:async()=>({val:()=>Object.fromEntries(Object.entries(window.__seed)
            .filter(([k,v])=>k.startsWith(p+'/')&&v.oid===oid).map(([k,v])=>[k.split('/').at(-1),v]))})
        })}),
        transaction:async cb=>{
          const record=cb(null); // exercise the documented cold-cache first pass
          if (!record) return {committed:false};
          window.__writes.push({p,record});
          window.__seed[p]=record;
          return {committed:true};
        },
      });
      window.firebase={
        auth:()=>({currentUser:user}),
        database:Object.assign(()=>({ref:mock}),{ServerValue:{TIMESTAMP:{'.sv':'timestamp'}}}),
      };
    },{role,seed:fixture});
    await pp.route('**/*', r=>{
      const u=new URL(r.request().url());
      if (u.hostname!=='fixture.test') return r.abort();
      let p=u.pathname;
      if(p==='/supreme') return r.fulfill({contentType:'text/html',body:supremeScript});
      if(p==='/admin') return r.fulfill({contentType:'text/html',body:generalHtml+adminHtml+'<input id="settingStoreName" value="Unsaved Owner Name">'+adminScript});
      let body;
      if(p==='/Admin/js/firebase.js') body=firebaseModule;
      else if(p==='/js/utils.js') body='export const escapeHtml = x => String(x); export const showConfirm = async () => window.__confirm;';
      else if(p==='/js/features/restaurant-website.js') body=read('SupremeAdmin'+p);
      else if(p==='/Admin/js/features/restaurant-website.js') body=read(p.slice(1));
      else if(p.startsWith('/Admin/shared/') || p.startsWith('/shared/')) {
        body=read('shared/'+p.split('/').at(-1));
      } else return r.abort();
      return r.fulfill({contentType:'text/javascript',body});
    });
    if(role==='owner'){
      await pp.goto('http://fixture.test/admin');await pp.waitForFunction(()=>window.__ready);
      const link=pp.getByLabel('Public restaurant website');
      assert.equal(await link.inputValue(),'https://www.foodhubbie.in/restaurant/reserved-cafe');
      await pp.getByRole('button',{name:'Copy',exact:true}).click();
      assert.equal(await pp.evaluate(()=>window.__copied),await link.inputValue());
      await pp.getByLabel('Restaurant name').fill('New Owner Name');
      assert.equal(await pp.locator('#settingStoreName').inputValue(), 'New Owner Name');
      const about = '<img src=x onerror=alert(1)> A restaurant story';
      await pp.getByLabel('About your restaurant').fill(about);
      await pp.getByLabel('Show the menu on the website').uncheck();
      await pp.getByLabel('Colour combination').selectOption('tangerine');
      assert.deepEqual(await pp.evaluate(() => window.__websiteFields()), {
        websiteAbout: about, websiteShowMenu: false, websiteTheme: 'tangerine',
      });
      await pp.getByRole('button',{name:'Private website preview'}).click();
      await pp.frameLocator('#restaurantWebsiteFrame').getByRole('heading',{name:'New Owner Name',exact:true}).waitFor();
      const frame = pp.frameLocator('#restaurantWebsiteFrame');
      assert.equal(await frame.locator('.restaurant-about').innerText(),about);
      assert.equal(await frame.locator('#menu').count(),0);
      assert.equal(await frame.locator('body').getAttribute('data-website-theme'),'tangerine');
      assert.equal(await frame.locator('.hero').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(39, 34, 41)');
      assert.equal(await frame.getByRole('link',{name:'Order online',exact:true}).count(),1);
      const html=await pp.locator('#restaurantWebsiteFrame').getAttribute('srcdoc');
      assert.match(html,/noindex,nofollow/);
      assert(!html.includes('PRIVATE-FIXTURE-ONLY'));
      assert.equal(await pp.locator('#restaurantWebsiteFrame').getAttribute('sandbox'),'');
      assert.equal(await pp.evaluate(()=>window.__writes.length),0);
    }
    await pp.goto('http://fixture.test/supreme');
    await pp.waitForFunction(()=>window.__ready);
    if (['supreme','delegated'].includes(role)) {
      const activate=pp.getByRole('button',{name:'Activate website'});
      await activate.waitFor();
      await pp.evaluate(()=>window.__confirm=false);
      await activate.click();
      assert.equal(await pp.evaluate(()=>window.__writes.length),0);
      await pp.evaluate(()=>window.__confirm=true);
      await pp.getByRole('button',{name:'Private preview'}).click();
      await pp.frameLocator('#publication-preview').getByRole('heading',{name:'Demo Cafe',exact:true}).waitFor();
      await activate.click();
      const deactivate=pp.getByRole('button',{name:'Deactivate website'});
      await deactivate.waitFor();
      await deactivate.click();
      await activate.waitFor();
      assert.deepEqual(await pp.evaluate(()=>window.__writes.map(x=>[x.p,x.record.active,x.record.updatedBy])),
        [['outletSitePublications/demo-cafe',true,'fixture-user'],['outletSitePublications/demo-cafe',false,'fixture-user']]);
    } else {
      assert.match(await pp.getByRole('status').innerText(), /Only a Supreme website publisher/);
      assert.equal(await pp.getByRole('button',{name:'Activate website'}).count(),0);
      assert.equal(await pp.evaluate(()=>window.__writes.length),0);
    }
    await ctx.close();
  }
  const {resolveRestaurantPage}=await import('../shared/restaurant-publication.js');
  for (const width of [320,390,768,1440]) {
    const page=await b.newPage({viewport:{width,height:700}});
    const sample={
      ...fixture,
      'outletSitePublications/demo-cafe': {bid:'business-1',oid:'out-1',active:true},
      'businesses/business-1/outlets/out-1/settings/Store': {
        ...fixture['businesses/business-1/outlets/out-1/settings/Store'],
        ...(width===320 && {whatsappNumber:''}),
        ...(width===390 && {websiteAbout:'Our public story',websiteShowMenu:false}),
      },
    };
    await page.route('**/*',async r=>{
      const url=new URL(r.request().url());
      if(url.hostname!=='fixture.test')return r.abort();
      const view=await resolveRestaurantPage(url.pathname,async key=>sample[key]??null);
      return r.fulfill({status:view.status,contentType:'text/html',body:view.html});
    });
    await page.goto('http://fixture.test/restaurant/demo-cafe');
    const hero=page.locator('.hero');
    assert.equal(await hero.locator('.hero-media').count(),0);
    for (const label of ['Order online','Directions']) {
      const button=hero.getByRole('link',{name:label,exact:true});
      const box=await button.boundingBox();
      assert(box && box.y>=0 && box.y+box.height<700,label+' is visible without scrolling at '+width);
    }
    assert.match(await hero.getByRole('link',{name:'Directions',exact:true}).getAttribute('href'),/42%20Test%20Road/);
    assert.equal(await hero.getByRole('link',{name:'Call',exact:true}).count(),width===320?0:1);
    assert.equal(await hero.getByRole('link',{name:'WhatsApp',exact:true}).count(),width===320?0:1);
    if (width===390) {
      assert.equal(await page.locator('.restaurant-about').innerText(),'Our public story');
      assert.equal(await page.locator('#menu').count(),0);
      assert(!JSON.parse(await page.locator('script[type="application/ld+json"]').textContent()).hasMenu);
    }
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.close();
  }
  console.log('PASS: public outlet site at 320/390/768/1440px, first-screen order/directions, optional contacts, no hero placeholder');
  console.log('PASS: private preview/editor, no owner/manager/super/support publication control, qualified publish/deactivate & cancel via fixture only');
} finally { await b.close(); }
