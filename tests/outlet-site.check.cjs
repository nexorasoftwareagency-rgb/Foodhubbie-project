// Local fixtures only: run the actual function callback via a loopback HTTP server.
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {transformSync} = require('esbuild');
const root = path.resolve(__dirname,'..');
const read = name => fs.readFileSync(path.join(root,name),'utf8');

(async () => {
  const site = await import('../shared/restaurant-site.js');
  const publication = await import('../shared/restaurant-publication.js');
  const fb = JSON.parse(read('firebase.json'));
  const marketing = fb.hosting.find(x=>x.target==='website');
  const menu = fb.hosting.find(x=>x.target==='menu');
  assert.deepEqual(marketing.rewrites,[{source:'/restaurant/**',function:{functionId:'outletSite',region:'us-central1'}}]);
  assert(!marketing.predeploy.some(x=>x.includes('build-outlet-sites')));
  assert.equal(marketing.redirects.find(x=>x.source==='/roshanipizza').destination,'/restaurant/roshani-pizza');
  assert(marketing.redirects.find(x=>x.source==='/demo').destination.endsWith('/demo'));
  assert.deepEqual(menu.rewrites.at(-1),{source:'**',destination:'/index.html'});
  assert(marketing.headers.find(x=>x.source==='/restaurant/**').headers.some(x=>x.key==='Cache-Control' && x.value.includes('no-store')));
  assert(read('website/robots.txt').includes('sitemap-outlets'));
  assert(read('website/sitemap-outlets.xml').includes('/apex-anjani'));
  assert(!read('website/sitemap-outlets.xml').includes('/roshani-pizza'));
  for (const f of ['roshani-pizza.html','roshanipizza.html']) {
    assert(!fs.existsSync(path.join(root,'website',f)));
  }
  const rules = JSON.parse(read('database.rules.json')).rules;
  const p = rules.outletSitePublications;
  const { prepare } = require('../tools/prepare-outlet-site-rules.cjs');
  const liveFixture = { rules: { '.read': false, privateData: { '.read': 'AUTH_LITERAL_FIXTURE' } } };
  const merged = prepare(liveFixture,{rules});
  const stripped = structuredClone(merged);
  delete stripped.rules.outletSitePublications;
  assert.deepEqual(stripped,liveFixture);
  assert.deepEqual(prepare(merged,{rules}),merged);
  assert.throws(()=>prepare({rules:{outletSitePublications:{'.read':true}}},{rules}));

  assert(p && p['$slug']['.write'].includes('isSupreme') && p['$slug']['.write'].includes('canPublishOutletSite'));
  assert(p['$slug']['.write'].includes("child('isSuper')") && !/isSupport|businessId|manager|owner/.test(p['$slug']['.write']));
  assert(p['$slug']['.write'].includes('newData.exists()'));
  assert(p['$slug']['.validate'].includes("data.child('bid').val()"));
  assert(p['$slug']['.validate'].includes("root.child('outletIndex')"));
  assert.equal(p['$slug'].updatedBy['.validate'],'newData.val() == auth.uid');
  assert.equal(p['$slug']['$other']['.validate'],'false');

  const seen=[];
  const scope = 'businesses/demo-business/outlets/demo-outlet';
  const planAccess = 'walletBilling/demo-business/demo-outlet/planAccess';
  const seed = new Map([
    ['outletSitePublications/venue-demo', {bid:'demo-business',oid:'demo-outlet',active:true}],
    ['outletIndex/demo-outlet',{bid:'demo-business',name:'Demo Cafe',disabled:false}],
    [scope+'/disabled',false],
    [scope+'/settings/Store',{storeName:'Fixture Cafe',address:'42 Test Road',whatsappNumber:'9000000000',
      wifiPass:'NO_UNAUTHORIZED_STORE_FIELDS', paymentQR:'INTERNAL_QR_PROOF', gstin:'PRIVATE_GST_FIXTURE', fssai:'PRIVATE_FSSAI_FIXTURE', tagline:'<sample>'}],
    [scope+'/categories',{c1:{name:'Kitchen'},c2:{name:'Desserts & Drinks'}}],
    [scope+'/dishes',{d1:{name:'Visible Test Meal',price:100,category:'Kitchen'},d2:{name:'Hidden Mock Dish',price:120,category:'Kitchen',stock:false},d3:{name:'Test Dessert',price:90,category:'Desserts & Drinks'}}],
  ]);
  let failDb=false;
  const fakeDb = {ref:key=>({get:async()=>{seen.push(key);if(failDb)throw Error('fixture error');return {val:()=>structuredClone(seed.get(key)??null)};}})};
  const compiled = transformSync(read('FIREBASE_SERVER_MIGRATION/functions/src/api/outletSite.ts'),{loader:'ts',format:'cjs'}).code;
  const mod={exports:{}};
  vm.runInNewContext(compiled,{
    module:mod,exports:mod.exports,__dirname:'/fixture/api',
    require(name) {
      if (name==='path') return path;
      if (name==='firebase-functions/v2/https') return {onRequest:(_opts,handler)=>handler};
      if (name==='firebase-functions/v2') return {logger:{error(){}}};
      if (name==='../shared/firebase/admin') return {initializeAdmin:async()=>{},getDB:()=>fakeDb};
      if (name.endsWith('restaurant-site.js')) return site;
      if (name.endsWith('restaurant-publication.js')) return publication;
      throw Error('Unrecognized dependency: '+name);
    },
  });
  const server=createServer((request,response)=>{
    const req={method:request.method,path:new URL(request.url,'http://127.0.0.1').pathname};
    const res={
      set(name,val){response.setHeader(name,val);return this;},
      status(code){response.statusCode=code;return this;},
      send(body){response.end(body);return this;},end(){response.end();return this;},
    };
    void mod.exports.outletSite(req,res);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    const req=(p,method)=>fetch('http://127.0.0.1:'+server.address().port+p,{method});
    let a=await req('/restaurant/venue-demo');
    assert.equal(a.status,200);assert.equal(a.headers.get('cache-control'),'no-store');
    const html=await a.text();
    assert.match(html,/Fixture Cafe/);assert.match(html,/Visible Test Meal/);
    assert.match(html,/<nav class="menu-categories" aria-label="Menu categories">/);
    assert.match(html,/<a href="#menu-category-\d+">Desserts &amp; Drinks<\/a>/);
    for (const [,id] of html.matchAll(/href="#(menu-category-\d+)"/g)) {
      assert(html.includes('class="menu-group" id="'+id+'"'));
    }
    assert.match(html,/restaurant\/venue-demo/);
    assert.match(html,/menu\.foodhubbie\.in\/\?b=demo-business&amp;o=demo-outlet/);
    assert.match(html,/&lt;sample&gt;/);assert(!/Hidden Mock Dish|NO_UNAUTHORIZED_STORE_FIELDS|INTERNAL_QR_PROOF|PRIVATE_GST_FIXTURE|PRIVATE_FSSAI_FIXTURE/.test(html));
    assert(seen.every(x=>x.startsWith(scope+'/')||x.startsWith('outletSitePublications/')||x==='outletIndex/demo-outlet'||x===planAccess));
    seen.length = 0;
    seed.set(planAccess, {version:1,plan:'starter'});
    assert.equal((await req('/restaurant/venue-demo')).status,404);
    assert(!seen.some(key => key.endsWith('/settings/Store') || key.endsWith('/dishes')));
    seed.set(planAccess, {version:2,plan:'growth'});
    assert.equal((await req('/restaurant/venue-demo')).status,404);
    seed.set(planAccess, {version:1,plan:'growth'});
    assert.equal((await req('/restaurant/venue-demo')).status,200);
    const store = seed.get(scope+'/settings/Store');
    assert.match(html,/data-website-theme="forest"/);
    for (const theme of ['forest','navy','burgundy','tangerine','burnt-orange','brick-red']) {
      store.websiteTheme = theme;
      const themed = await (await req('/restaurant/venue-demo')).text();
      assert(themed.includes('data-website-theme="' + theme + '"'));
    }
    store.websiteTheme = 'invalid-theme';
    assert.match(await (await req('/restaurant/venue-demo')).text(),/data-website-theme="forest"/);
    store.websiteAbout = 'Our story <sample>';
    store.websiteShowMenu = false;
    const customized = await (await req('/restaurant/venue-demo')).text();
    assert.match(customized,/Our story &lt;sample&gt;/);
    assert.doesNotMatch(customized,/Visible Test Meal|id="menu"|hasMenu/);
    assert.match(customized,/menu\.foodhubbie\.in\/\?b=demo-business&amp;o=demo-outlet/);
    a=await req('/restaurant/venue-demo','HEAD');
    assert.equal(a.status,200);assert.equal(await a.text(),'');
    seen.length=0;
    a=await req('/restaurant/venue-demo','POST');assert.equal(a.status,405);assert.deepEqual(seen,[]);
    for(const bad of ['/restaurant/not-found','/restaurant/%22test','/restaurant/venue-demo/x','/pricing','/sitemap-outlets.xml']){
      a=await req(bad);assert.equal(a.status,404,bad);assert.equal(a.headers.get('cache-control'),'no-store');
    }
    seed.get('outletSitePublications/venue-demo').active=false;
    seen.length=0;a=await req('/restaurant/venue-demo');assert.equal(a.status,404);
    assert.deepEqual(seen,['outletSitePublications/venue-demo']);
    seed.get('outletSitePublications/venue-demo').active=true;
    seed.get('outletIndex/demo-outlet').bid='another-business';
    a=await req('/restaurant/venue-demo');assert.equal(a.status,404);
    seed.get('outletIndex/demo-outlet').bid='demo-business';
    seed.set(scope+'/disabled',true);
    a=await req('/restaurant/venue-demo');assert.equal(a.status,404);
    failDb=true;a=await req('/restaurant/venue-demo');assert.equal(a.status,503);
  } finally { await new Promise(r=>server.close(r)); }
  console.log('PASS: read-only HTTP template, publication state/cache, scope, privacy, errors, routing and rule shape');
})().catch(e=>{console.error(e);process.exitCode=1});
