import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js';
import { getAuth, setPersistence, browserSessionPersistence, signInWithEmailAndPassword, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js';

const $ = id => document.getElementById(id);
const project = location.hostname.replace(/\.web\.app$/,'');
const permitted = /^foodhubbie-payment-sandbox(?:-[a-z0-9]{1,4})?$/.test(project) && location.origin === 'https://'+project+'.web.app';
const labels = {starter:'Starter · POS', growth:'Growth · QR & Customer App', 'growth-credit':'Growth usage top-up', whatsapp:'WhatsApp add-on / top-up'};
const money = paise => (Number(paise)/100).toLocaleString('en-IN',{style:'currency',currency:'INR',maximumFractionDigits:2});
const validId = id => /^fh_[a-f0-9]{32}$/.test(id || '');
const status = m => { $('message').textContent = m; };
const endpoint = 'https://us-central1-'+project+'.cloudfunctions.net/tenantPlanBilling';
let auth, showState, busy = false, returnOrder = new URLSearchParams(location.search).get('planPayment');
const date = stamp => stamp ? new Date(stamp).toLocaleString('en-IN') : '—';
async function api(route, body = {}) {
 const user = auth?.currentUser;
 if(!user) throw Error('Sign in to check billing.');
 const r = await fetch(endpoint+route,{method:'POST',headers:{'Authorization':'Bearer '+await user.getIdToken(),'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
 const result=await r.json().catch(()=>({}));
 if(!r.ok) throw Error(result.error || 'Sandbox service is unavailable ('+r.status+').');
 return result;
}
function render(d) {
 showState=d; $('plan').textContent=d.plan+' · '+d.access.status;
 $('validity').textContent=d.plan==='trial'?'Trial until '+date(d.trialEndsAt):'Paid until '+date(d.paidUntil);
 $('growth').textContent=money(d.credits.growthPaise); $('whatsapp').textContent=money(d.credits.whatsappPaise);
 $('flag').textContent=d.checkoutEnabled?'Test checkout enabled. Use only Cashfree sandbox payment methods.':'Checkout paused. You can still confirm existing payments.';
 $('flag').classList.toggle('enabled',d.checkoutEnabled);
 $('channels').replaceChildren(...['pos','qr','app','riders','whatsapp'].map(k=>{const el=document.createElement('span');el.className='chip'+(d.access[k]?'':' off');el.textContent=({pos:'POS',qr:'QR',app:'Customer App',riders:'Riders',whatsapp:'WhatsApp'})[k]+' · '+(d.access[k]?'Available':'Paused');return el;}));
 $('products').replaceChildren(...d.quotes.map(q=>{const el=document.createElement('button');el.type='button';el.disabled=!d.checkoutEnabled||busy;el.textContent=labels[q.product]||q.product;const sub=document.createElement('span');sub.textContent=money(q.amountPaise)+' test payment';el.append(sub);el.addEventListener('click',()=>run(()=>purchase(q.product)));return el;}));
 $('history').replaceChildren(...d.purchases.map(p=>{const el=document.createElement('div');el.textContent=[labels[p.product]||p.product,money(p.amountPaise),p.status,p.orderId].join(' · ');return el;}));
 if(d.pendingOrderId && !$('order').value) $('order').value=d.pendingOrderId;
}
async function refresh(){render(await api('/status'));}
async function run(action){
 if(busy)return;busy=true;if(showState)render(showState);status('Working…');
 try{await action();status('');}catch(e){status(e.message||'Request failed.');}finally{busy=false;if(showState)render(showState);}
}
async function confirm(id) {
 if(!validId(id))throw Error('Enter a valid payment order reference.');
 const result=await api('/confirm',{orderId:id});
 $('paymentstate').textContent=result.status==='PAID'?'Verified PAID — plan and credits updated once.':'Provider status: '+result.status+' — no plan or credit granted unless verified.';
 if(result.status==='PAID'&&id===returnOrder){returnOrder=null;history.replaceState({},'',location.pathname+'#costs');}
 await refresh();
}
async function purchase(product){
 const r=await api('/create',{product});
 if(!validId(r.orderId))throw Error('Invalid checkout response.');
 $('order').value=r.orderId;
 if(r.status==='PAID'){await confirm(r.orderId);return;}
 if(r.mode!=='sandbox'||typeof r.paymentSessionId!=='string'||!r.paymentSessionId||typeof window.Cashfree!=='function')throw Error('Cashfree sandbox checkout is not available.');
 await window.Cashfree({mode:'sandbox'}).checkout({paymentSessionId:r.paymentSessionId,redirectTarget:'_self'});
}
async function boot(){
 if(!permitted)throw Error('This page can only run on the isolated FoodHubbie sandbox.');
 const cfg=await fetch('/__/firebase/init.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error('Register a Firebase web app in this sandbox project.');return r.json();});
 if(cfg.projectId!==project||!cfg.apiKey)throw Error('Firebase configuration is not the sandbox project.');
 auth=getAuth(initializeApp(cfg));
 await setPersistence(auth,browserSessionPersistence);
 $('login').addEventListener('submit',e=>{e.preventDefault();run(async()=>{const pw=$('password').value;try{await signInWithEmailAndPassword(auth,$('email').value,pw);}finally{$('password').value='';}});});
 $('logout').addEventListener('click',()=>run(()=>signOut(auth)));
 $('refresh').addEventListener('click',()=>run(refresh));
 $('confirmation').addEventListener('submit',e=>{e.preventDefault();run(()=>confirm($('order').value.trim()));});
 onAuthStateChanged(auth,async user=>{
  $('signin').hidden=!!user;$('dashboard').hidden=!user;
  if(!user){showState=null;$('order').value='';$('history').replaceChildren();$('products').replaceChildren();$('paymentstate').textContent='';return;}
  try{if(validId(returnOrder)){$('order').value=returnOrder;await confirm(returnOrder);}else await refresh();}catch(e){status(e.message);}
 });
}
boot().catch(e=>status(e.message));
