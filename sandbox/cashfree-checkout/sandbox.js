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
const webhookTestEmail = 'cashfree-webhook-owner@example.test';
const directGrowthPaise = 130000;
let webhookTestAttempted = false;
let auth, showState, busy = false, returnOrder = new URLSearchParams(location.search).get('planPayment');
const date = stamp => stamp ? new Date(stamp).toLocaleString('en-IN') : '—';
// This isolated fixture can initiate exactly one direct Growth checkout.
// Its browser NEVER calls /confirm, including after the provider redirect.
const webhookTest = () => auth?.currentUser?.email === webhookTestEmail;
function directGrowthQuote(d) {
 if (!d || webhookTestAttempted || d.plan !== 'trial' || d.access.status !== 'trial' ||
     d.credits.growthPaise !== 0 || d.credits.whatsappPaise !== 0 ||
     d.purchases.length !== 0 || d.pendingOrderId) return null;
 return d.quotes.find(q => q.product === 'growth' && q.amountPaise === directGrowthPaise) || null;
}
function webhookEvidence(d) {
 const p = d.purchases[0];
 if (d.purchases.length === 1 && p.product === 'growth' && p.amountPaise === directGrowthPaise &&
     p.status === 'PAID' && d.plan === 'growth' && d.access.status === 'active' && d.paidUntil &&
     d.credits.growthPaise === 100000 && d.credits.whatsappPaise === 0 && !d.pendingOrderId)
  return 'Verified: one ₹1,300 paid receipt, Growth active, ₹1,000 Growth credit and ₹0 WhatsApp credit. Browser confirmation disabled.';
 if (p?.status === 'PENDING' && d.purchases.length === 1 && p.product === 'growth' && p.amountPaise === directGrowthPaise)
  return 'Waiting for Cashfree webhook. Use Refresh to read the stored receipt. Do not pay again.';
 if (directGrowthQuote(d)) return 'Ready: make one ₹1,300 Growth test payment. No other purchases or browser confirmation are allowed.';
 return 'Test stopped. Review the stored payment state before any further checkout.';
}
async function api(route, body = {}) {
 if(webhookTest() && route === '/confirm') throw Error('Browser confirmation is disabled for this webhook-only test.');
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
 const isolatedTest = webhookTest();
 $('confirmation').hidden = isolatedTest;
 if(isolatedTest){
  $('flag').textContent = 'Webhook-only test · '+webhookTestEmail+' · '+(d.checkoutEnabled?'Checkout enabled':'Checkout paused');
  $('paymentstate').textContent = webhookEvidence(d);
 }
 $('channels').replaceChildren(...['pos','qr','app','riders','whatsapp'].map(k=>{const el=document.createElement('span');el.className='chip'+(d.access[k]?'':' off');el.textContent=({pos:'POS',qr:'QR',app:'Customer App',riders:'Riders',whatsapp:'WhatsApp'})[k]+' · '+(d.access[k]?'Available':'Paused');return el;}));
 const direct = isolatedTest ? directGrowthQuote(d) : null;
 const quotes = isolatedTest ? (direct ? [direct] : []) : d.quotes;
 $('products').replaceChildren(...quotes.map(q=>{const el=document.createElement('button');el.type='button';el.disabled=!d.checkoutEnabled||busy;el.textContent=isolatedTest?'Pay ₹1,300 — Activate Growth':labels[q.product]||q.product;const sub=document.createElement('span');sub.textContent=money(q.amountPaise)+' test payment';el.append(sub);el.addEventListener('click',()=>run(()=>purchase(q.product)));return el;}));
 $('history').replaceChildren(...d.purchases.map(p=>{const el=document.createElement('div');el.textContent=[labels[p.product]||p.product,money(p.amountPaise),p.status,p.orderId].join(' · ');return el;}));
 if(d.pendingOrderId && !$('order').value) $('order').value=d.pendingOrderId;
}
async function refresh(){render(await api('/status'));}
async function run(action){
 if(busy)return;busy=true;if(showState)render(showState);status('Working…');
 try{await action();status('');}catch(e){status(e.message||'Request failed.');}finally{busy=false;if(showState)render(showState);}
}
async function confirm(id) {
 if(webhookTest())throw Error('Browser confirmation is disabled for this webhook-only test.');
 if(!validId(id))throw Error('Enter a valid payment order reference.');
 const result=await api('/confirm',{orderId:id});
 $('paymentstate').textContent=result.status==='PAID'?'Verified PAID — plan and credits updated once.':'Provider status: '+result.status+' — no plan or credit granted unless verified.';
 if(result.status==='PAID'&&id===returnOrder){returnOrder=null;history.replaceState({},'',location.pathname+'#costs');}
 await refresh();
}
async function purchase(product){
 if(webhookTest()){
  if(product !== 'growth' || !showState?.checkoutEnabled || !directGrowthQuote(showState))
   throw Error('Only the fresh ₹1,300 Growth test is allowed.');
  // Do not retry /create: the server may reconcile a previously pending order.
  webhookTestAttempted = true;
  render(showState);
 }
 const r=await api('/create',{product});
 if(webhookTest() && (r.status !== 'ACTIVE' || r.amountPaise !== directGrowthPaise || r.mode !== 'sandbox'))
  throw Error('Unexpected test order state. Do not pay again; review the stored receipt.');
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
  try{
   if(webhookTest()){
    $('confirmation').hidden=true;
    if(validId(returnOrder)){
     $('order').value=returnOrder;
     returnOrder=null;
     history.replaceState({},'',location.pathname+'#costs');
    }
    await refresh();
   }else{
    $('confirmation').hidden=false;
    if(validId(returnOrder)){$('order').value=returnOrder;await confirm(returnOrder);}else await refresh();
   }
  }catch(e){status(e.message);}
 });
}
boot().catch(e=>status(e.message));
