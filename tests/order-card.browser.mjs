import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';

const source = readFileSync('Admin/js/features/notifications.js', 'utf8');
const card = source.slice(source.indexOf('export function freshPlacedOrder'), source.indexOf('/**\n * ADD NOTIFICATION')).replaceAll('export function', 'function');
const browser = await chromium.launch();
try {
  {
    const readPos=file=>readFileSync('Admin/'+file,'utf8');
    const src=readPos('js/features/pos.js').replaceAll('export ','');
    const section=(a,b)=>src.slice(src.indexOf(a),b?src.indexOf(b,src.indexOf(a)):undefined);
    const picker=section('function renderWalkinCategoryTabs()', 'async function openPOSSelectionModal')+
        section('function _comboTilesHtml(', 'function addComboToWalkinCart(')+
        section('function selectWalkinPayment(', 'let collectingSale')+
        section('let _keyboardShortcutsActive');
    const html=readPos('index.html');
    const page=await browser.newPage({viewport:{width:320,height:680}});
    await page.route('**/*',route=>route.abort());
    await page.setContent('<main>'+html.slice(html.indexOf('<div id="tab-walkin"'),html.indexOf('<!-- PROMOTIONS TAB',html.indexOf('<div id="tab-walkin"'))).replace('tab-content hidden','tab-content')+'</main>');
    await page.addStyleTag({content:readPos('style.css')+readPos('mobile-overrides.css')+readPos('pos-checkout-mobile.css')});
    await page.addScriptTag({content:`
        const state={activeWalkinCategory:'All',categories:[{name:'Drinks'}],walkinCart:{p:{qty:1}},
          allWalkinDishes:[{id:'p',name:'Pizza',category:'Food',price:100},{id:'t',name:'Tea',category:'Drinks',price:20}],
          combos:[{id:'meal',name:'Lunch deal',discountType:'percentage',discountValue:10,items:[{dishId:'p',qty:2}]}]};
        let _lastWalkinSearch='';
        const dishPrice=d=>d.price,hasSizeVariants=()=>false,escapeHtml=x=>x,comboPriceTotal=()=>180;
        window.sales=0;
        function submitWalkinSale(){window.sales++}
        ${picker}
        document.addEventListener('click',e=>{
          const tab=e.target.closest('[role="tab"]');
          if(tab)filterWalkinByCategory(tab.dataset.val,tab);
        });
        renderWalkinCategoryTabs();
        applyWalkinFilters();
        _initPosKeyboardShortcuts();
        document.getElementById('walkinDishSearch').oninput=applyWalkinFilters;
    `});
    const submit=page.locator('#walkinSubmitBtn');
    assert.ok(await submit.isDisabled());
    assert.equal((await submit.textContent()).trim(),'Record Sale');
    assert.equal(await submit.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(233, 238, 243)');
    const search=page.locator('#walkinDishSearch'), combo=page.locator('.pos-combo-tile');
    await search.fill(' tea ',{timeout:4000});
    assert.equal(await combo.count(),0);
    assert.equal(await page.locator('#walkinMatches').textContent(),'1 match');
    await search.fill('pizza');
    assert.equal(await combo.count(),1);
    await page.locator('#tab-walkin-All').press('ArrowRight');
    assert.equal(await page.locator('#walkinDishGrid').getAttribute('aria-labelledby'),'tab-walkin-Combos');
    await page.locator('#tab-walkin-Combos').press('Enter');
    assert.equal(await page.evaluate(()=>window.sales),0);
    await search.fill('Tea');
    await page.getByText('Search all categories',{exact:true}).click({timeout:4000});
    assert.equal(await search.inputValue(),'Tea');
    assert.equal(await page.locator('.pos-dish-btn-v4').count(),1);
    await search.fill('unmatched');
    await page.getByText('Show all items',{exact:true}).click({timeout:4000});
    assert.equal(await search.inputValue(),'');
    await page.evaluate(()=>selectWalkinPayment('UPI'));
    assert.equal(await page.locator('.walkin-pay-btn[aria-pressed="true"]').getAttribute('data-method'),'UPI');
    await page.evaluate(()=>{
      const grid=document.getElementById('walkinDishGrid');
      const tile=grid.querySelector('.pos-dish-btn-v4');
      for(let i=0;i<32;i++) grid.append(tile.cloneNode(true));
    });
    for(const width of [320,390,768,1025,1125,1280,1366]){
      await page.setViewportSize({width,height:width===1125?597:680});
      const fit=await page.evaluate(()=>{
        const box=id=>document.getElementById(id).getBoundingClientRect();
        const grid=document.getElementById('walkinDishGrid');
        const name=box('walkinCustName'),phone=box('walkinCustPhone');
        document.getElementById('posSendTable').hidden=false;
        const button=box('posSendTable');
        const bill=document.querySelector('.pos-bill');
        const code=box('walkinCouponCode'),apply=box('walkinCouponApplyBtn'),discount=box('walkinDiscount');
        return {billFits:bill.scrollWidth<=bill.clientWidth+1 && code.width>=80 && code.right<=apply.left+1 &&
          apply.height>=44 && discount.width>=80 && discount.bottom<=box('walkinTotal').top+1,
          widths:[name.width,phone.width,button.width],separate:button.height>=44 && !document.getElementById('walkinTableNo'),
          menu:grid.clientHeight,content:grid.scrollHeight};
      });
      assert.ok(fit.billFits,'Bill layout at '+width+JSON.stringify(fit));
      assert.ok(fit.widths.every(w=>w>=90)&&fit.separate,'Customer fields at '+width+JSON.stringify(fit));
      if(width>=1025)assert.ok(fit.menu>680 && fit.content<=fit.menu+1,'Clipped menu at '+width+JSON.stringify(fit));
      assert.ok(await combo.evaluate(el=>el.clientWidth>0 && el.scrollWidth<=el.clientWidth+1),'Combo overflow at '+width);
    }
    await page.close();
  }
  {
    const read12=file=>readFileSync(file,'utf8');
    const archive12=read12('Admin/js/features/receipt-history.js').replace(/^import .*$/gm,'').replaceAll('export ','');
    const amounts=Function(archive12+';return receiptAmounts')();
    const source12=read12('bot/utils.js');
    const invoice=Function('formatOrderId',source12.slice(source12.indexOf('function formatOrderInvoice('),source12.indexOf('return msg;',source12.indexOf('function formatOrderInvoice('))+11)+'};return formatOrderInvoice')(x=>x);
    const bill12={orderId:'s / B',tableNo:'07',items:[{name:'Lunch',qty:2,unitPrice:100}],subtotal:200,tax:10,
      serviceCharge:5,total:215,loyaltyTender:{amountPaise:5000},totalDue:165,paymentStatus:'Paid',
      paymentEntries:[{method:'Cash',amount:65},{method:'UPI',amount:100}]};
    const a=amounts(bill12);
    assert.equal(a.received,16500);
    assert.ok(!a.check && !a.checkTax);
    assert.ok(amounts({...bill12,totalDue:215}).check);
    assert.ok(amounts({...bill12,taxItems:[{amount:9}]}).checkTax);
    const msg=invoice('r',bill12);
    for(const part of ['₹200.00','Tax:* ₹10.00','charge:* ₹5.00','₹215.00','-₹50.00','*PAID*'])assert.ok(msg.includes(part),part);
    assert.doesNotMatch(msg,/undefined|NaN|PAYABLE/);
    assert.match(invoice('r',{...bill12,paymentStatus:'Unpaid',paymentEntries:null}),/PAYABLE: ₹165.00/);
    const gst=Function(read12('shared/gst-register.js').replaceAll('export ','')+';return buildGstRegisters')();
    const doc12={kind:'tax-invoice',id:'i',number:'12',date:'2027-01-01',supplier:{},customer:{},lines:[],gross:20000,
      taxable:20500,cgst:500,sgst:500,igst:0,cess:0,discount:0,roundOff:0,total:a.total};
    const payments12=[a.received,a.reward].map((amount,i)=>({key:String(i),date:doc12.date,documentId:'i',kind:'receipt',amount}));
    assert.equal(gst({documents:[doc12],payments:payments12}).reconciliation.rows[0].at(-1),0);
    assert.equal(gst({documents:[doc12],payments:payments12.slice(0,1)}).reconciliation.rows[0].at(-1),50);
    const page12=await browser.newPage();
    await page12.addScriptTag({content:archive12});
    await page12.evaluate(bill=>{
      const adjust=document.createElement('button');
      adjust.textContent='Adjustments';
      document.body.append(receiptCard('RCP-01234567890123456789',{bill,issuedAt:1234,keys:['A','B']},receiptAmounts(bill),()=>{},adjust));
    },bill12);
    await page12.locator('summary').press('Enter');
    await page12.getByText('Original bill ₹215.00',{exact:false}).waitFor({state:'visible',timeout:3000});
    for(const width of [320,390,768,1366]){
      await page12.setViewportSize({width,height:600});
      assert.ok(await page12.evaluate(()=>document.body.scrollWidth<=innerWidth && [...document.querySelectorAll('button,summary')].every(n=>n.offsetHeight>=44)));
    }
    await page12.close();
  }
  {
    const read=p=>readFileSync('Admin/'+p,'utf8');
    const html=read('index.html'),settings=read('js/features/settings.js');
    const start=html.lastIndexOf('<div',html.indexOf('data-settings-section="receipt-dev"'));
    const block=html.slice(start,html.indexOf('<!-- Store Coordinates -->',start));
    const page=await browser.newPage({viewport:{width:1125,height:597}});
    await page.setContent('<div id="tab-settings"><div class="panel"><div class="panel-header"><h3>Delivery &amp; Store Settings</h3><span id="fhDirty" hidden>Unsaved changes</span><button>Save Settings</button></div>'+block+'</div></div>');
    await page.addStyleTag({content:read('guided-setup.css')+' .form-input{width:100%} .hidden{display:none} #tab-settings{width:min(940px,calc(100vw - 290px))} @media(max-width:600px){#tab-settings{width:100%}}'});
    await page.addScriptTag({content:read('receipt-templates.js')});
    await page.addScriptTag({content:`
      const state={settingsDirty:false},markSettingsDirty=v=>{state.settingsDirty=v;document.getElementById('fhDirty').hidden=!v};
      const fields={settingStoreName:'Test Outlet',settingStoreAddress:'Test Street',settingGSTIN:'GST-TEST',settingFSSAI:'FSSAI-TEST',settingTagline:'Come again',settingInstagram:'test_handle'};
      const val=id=>fields[id]||document.getElementById(id)?.value||'',isChecked=id=>document.getElementById(id).checked;
      document.querySelector('#settingPoweredBy').value='Powered by Sample';
      document.querySelector('#settingQRUrl').value='private-payment-link';
      document.querySelectorAll('[id^=checkShow]').forEach(x=>x.checked=true);
      ${settings.slice(settings.indexOf('// Mark settings as dirty'),settings.indexOf('// Set initial sub-tab state'))}
      ${settings.slice(settings.indexOf('const _receiptLiveFields'),settings.indexOf("renderReceiptLivePreview();\n});",settings.indexOf("document.addEventListener('change'",settings.indexOf('const _receiptLiveFields')))+31)}
      renderReceiptLivePreview();
    `});
    const frame=page.frameLocator('#receiptLiveFrame');
    const expectText=async (s,present=true)=>frame.getByText(s,{exact:false}).first().waitFor({state:present?'visible':'detached',timeout:3500});
    await expectText('Payment QR · Sample only');
    await page.selectOption('#sampleReceiptState','split');
    await expectText('Online (UPI)');
    await expectText('Feedback QR · Sample only');
    assert.equal(await page.locator('#fhDirty').isVisible(),false);
    const toggle=async (key,label)=>{
      const box=page.locator('#checkShow'+key);
      await expectText(label);
      await box.uncheck({timeout:2500});
      await expectText(label,false);
      await box.check({timeout:2500});
      await expectText(label);
    };
    for(const pair of Object.entries({StoreName:'Test Outlet',Address:'Test Street',GSTIN:'GST-TEST',FSSAI:'FSSAI-TEST',Tagline:'Come again',PoweredBy:'Powered by Sample',WifiInfo:'Guest Wi-Fi',Social:'test_handle',FeedbackQR:'Feedback QR · Sample only'}))await toggle(...pair);
    assert.equal(await page.locator('#fhDirty').isVisible(),true);
    assert.equal(await page.locator('.panel-header').evaluate(el=>getComputedStyle(el).position),'static');
    assert.equal(await frame.locator('img').count(),0);
    await page.selectOption('#sampleReceiptState','unpaid');
    await expectText('AMOUNT TO PAY');
    await toggle('QR','Payment QR · Sample only');
    for(const width of [1366,1125,390,320]){
      await page.setViewportSize({width,height:597});
      assert.ok(await page.locator('#receiptWorkspace').evaluate(el=>el.scrollWidth<=el.clientWidth+1),String(width));
      assert.ok(await frame.locator('body').evaluate(el=>el.scrollWidth<=el.clientWidth+1),String(width));
    }
    await page.close();
  }
  {
    const src=name=>readFileSync('Admin/js/features/'+name+'.js','utf8').replace(/^import .*$/gm,'').replaceAll('export ','');
    const {paymentView}=Function(src('instalments')+'\n'+src('payments')+';return {paymentView}')();
    const {reconcile}=Function(src('closing')+';return {reconcile}')();
    const order={id:'1',status:'Delivered',paymentStatus:'Pending',total:120.25};
    const partial={...order,id:'2',paymentStatus:'Partial',depositPaise:2000,paymentEntries:[{method:'Cash',amount:20}]};
    const rider={...order,id:'3',paymentStatus:'Paid',paidAt:1,paymentMethod:'CASH',riderId:'r',paymentCollected:true,loyaltyTender:{amountPaise:2000},totalDue:100.25};
    const upi={...rider,id:'4',paymentMethod:'UPI'};
    const missing={...rider,id:'5',riderId:null};
    assert.equal(paymentView(order).amount,12025);
    assert.equal(paymentView(partial).amount,10025);
    assert.equal(paymentView(rider).amount,10025);
    assert.equal(paymentView(upi).group,'other');
    assert.equal(paymentView({...rider,paymentCollected:false}).group,'other');
    const legacy={...order,paymentStatus:'Paid',paymentMethod:'Cash'};
    assert.equal(paymentView(legacy).group,'review');
    assert.equal(paymentView({...legacy,paidAt:'invalid'}).amount,0);
    assert.equal(paymentView({...legacy,receiptId:'saved'}).group,'other');
    assert.match(paymentView({...legacy,paidAt:'2026-12-03T12:12:12Z'}).note,/03 Dec/);
    assert.equal(paymentView({...partial,depositPaise:3000}).group,'review');
    assert.equal(paymentView({...order,riderId:'r'}).group,'review');
    assert.equal(paymentView({...order,status:'Cancelled'}).group,'other');
    assert.equal(paymentView({...order,tableId:'T'}).group,'other');
    const day=reconcile({},{rider,upi,missing},{});
    assert.equal(day.riderCash,10025);
    assert.equal(day.totals.UPI,10025);
    assert.equal(day.totals.net,20050);
    assert.equal(day.issues,1);
    const writes=[];
    const logic=src('instalments').replace("await import('./receipt-history.js')","history");
    const collect=Function('sale','writes',`
      const auth={currentUser:{uid:'a'}},Outlet={ref:x=>x,current:'t'},BUSINESS_ID=()=>'b',db={},ref=(_,p)=>p,isConnected=()=>true;
      const tenantPath=(_,p)=>p,serverTimestamp=()=>1,logAudit=()=>{},showToast=()=>{},confirmPlanUsage=()=>{};
      const history={recordOrderPayment:async(...values)=>writes.push(values)};
      const get=async path=>({val:()=>path==='orders/1'?sale:null});
      ${logic}
      ask=async()=>({method:'UPI',amount:12025});
      return recordInstalment;
    `)(order,writes);
    await collect('1',true);
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0][2].paymentEntries,[{method:'UPI',amount:120.25}]);
    assert.equal(writes[0][2].paymentStatus,'Paid');
    const page=await browser.newPage({viewport:{width:320,height:620}});
    await page.setContent('<span id="payTableCount"></span><div class="mob-table-scroll" style="overflow:auto"><table id="payDataTable"><tbody id="payDataTableBody"></tbody></table></div>');
    await page.addScriptTag({content:src('instalments')+'\n'+src('payments')+`
      const state={adminData:{role:'Manager'}},escapeHtml=s=>String(s);
      const auth={currentUser:{uid:'admin'}},Outlet={ref:x=>x,current:'test'},BUSINESS_ID=()=>'b',db={},ref=(_,p)=>p,isConnected=()=>true;
      const tenantPath=(_,p)=>p,serverTimestamp=()=>1,logAudit=()=>{},showToast=s=>window.message=s;
      const get=async path=>({val:()=>path==='orders/1'?window.sale:null});
    `});
    await page.evaluate(data=>{window.sale=data[0];_payData=data;_initPayTable();_renderPayTable();},[order,partial,rider,upi,missing]);
    await page.getByRole('button',{name:/Outstanding/}).click({timeout:3000});
    assert.equal(await page.locator('tr').count(),2);
    assert.match(await page.locator('#collectionFilters').innerText(),/220.50/);
    await page.getByText('Record ₹120.25').click({timeout:3000});
    assert.ok(await page.locator('dialog input[type=text]').isEditable()===false);
    await page.selectOption('dialog select','UPI');
    await page.check('dialog input[type=checkbox]');
    await page.evaluate(()=>{window.sale.total=300;});
    await page.getByRole('button',{name:'Record payment'}).click({timeout:3000});
    assert.match(await page.evaluate(()=>window.message),/Do not collect twice/);
    await page.getByRole('button',{name:/Rider cash/}).click({timeout:3000});
    assert.equal(await page.locator('tr').count(),1);
    assert.equal(await page.locator('button[data-full]').count(),0);
    await page.getByRole('button',{name:/Review/}).click({timeout:3000});
    assert.match(await page.locator('tbody').innerText(),/Check payment record/);
    await page.close();
  }
  {
    const page=await browser.newPage({viewport:{width:320,height:568}});
    const printing=readFileSync('Admin/js/features/printing.js','utf8');
    const code=printing.slice(printing.indexOf('let printGeneration='),printing.indexOf('export function showReceiptPreview'));
    await page.setContent('<main></main>');
    await page.addScriptTag({content:code+`
      function showReceiptPreview(html,id){document.querySelector('main').textContent=id;}
      printWithIframe('<body>Saved</body>','saved-copy');
      document.querySelector('iframe').contentWindow.print=()=>{throw Error('blocked');};
    `});
    await page.getByRole('button',{name:'View copy'}).click({timeout:4000});
    assert.equal(await page.locator('main').innerText(),'saved-copy');
    assert.equal(await page.getByRole('alert').count(),0);
    await page.close();
  }
  {
    const read=name=>readFileSync('Admin/js/features/'+name+'.js','utf8');
    const source=read('closing').replace(/^import .*$/gm,'').replaceAll('export ','');
    const at=Date.parse('2027-01-01T12:00:00+05:30');
    const id='RCP-'+'a'.repeat(20);
    const data={
      'receiptArchive/b/o':{a:{anchor:'x',issuedAt:at,bill:{paymentStatus:'Paid',paymentMethod:'Cash',total:100,tax:5}}},
      'orderDeposits/b/o':{d:{method:'Cash',amount:2000,at}},
      'partialRefunds/b/o':{a:{kind:'partial',method:'Cash',amount:1000,at}},
      'receiptAdjustments/b/o':{old:{kind:'refund',method:'UPI',amount:500,at}},
      'receiptArchive/b/o/old':{bill:{paymentStatus:'Paid',total:5,paymentMethod:'UPI'}},
      ['receiptArchive/b/o/'+id]:{anchor:'late'},
      orders:{late:{receiptId:id,paidAt:at},x:{receiptId:'a',paidAt:at},r:{paymentStatus:'Paid',total:30,paymentCollected:true,riderId:'r',paymentMethod:'Cash',paidAt:at}},
      iso:{legacy:{paidAt:new Date(at).toISOString(),paymentStatus:'Paid',paymentMethod:'Card',total:7}}
    };
    const api=Function('get',`
      const db={},auth={currentUser:{uid:'user'}},state={adminData:{isSuper:true}},BUSINESS_ID=()=>'b',Outlet={current:'o',ref:x=>x};
      const isConnected=()=>true,ref=(_,path)=>path,startAt=x=>x,endBefore=x=>x,orderByChild=x=>x;
      const query=(root,key,start)=>typeof start==='string'?'iso':root;
      ${source}
      return {loadClosing,reconcile};
    `)(async key=>({val:()=>data[key]}));
    const result=await api.loadClosing('2027-01-01','2027-01-01');
    assert.equal(result.rows.length,6);
    assert.equal(result.totals.net,14200);
    assert.equal(result.riderCash,3000);
    assert.equal(result.totals.Card,700);
    assert.equal(result.issues,1);
    delete data['receiptArchive/b/o/'+id];
    assert.equal((await api.loadClosing('2027-01-01','2027-01-01')).issues,2);
    const rec={bill:{paymentStatus:'Paid',total:30,loyaltyTender:{amountPaise:500},paymentMethod:'Cash'}};
    assert.equal(api.reconcile({a:rec},{},{},{},{},data['partialRefunds/b/o']).totals.reward,500);
    const t=read('tables');
    const signature=Function('_orders','session',`
      const groupId=null,tableId='t',_billReward=null,_sessionForTable=()=>session,_collectPaymentEntries=()=>[];
      ${t.slice(t.indexOf('    const signature = () => {',t.indexOf('async function settleTable')),t.indexOf('    const before = signature();',t.indexOf('async function settleTable')))}
      return signature();
    `);
    const bill={orders:['x'],sessionId:'s',status:'billing'};
    const order={sessionId:'s',total:100,paymentStatus:'Pending'};
    assert.ok(signature({x:order},bill));
    assert.equal(signature({},bill),null);
    for(const diff of [{receiptId:'old'},{sessionId:'other'},{paidAt:at},{paymentStatus:'Partial'},{paymentStatus:'Paid'}])
      assert.equal(signature({x:{...order,...diff}},bill),null);
    assert.ok(signature({x:{...order,adjustedReceiptId:'voided',paymentStatus:'Unpaid'}},bill));
  }
  {
    const page=await browser.newPage({viewport:{width:320,height:650}});
    const templates=readFileSync('Admin/receipt-templates.js','utf8');
    const printing=readFileSync('Admin/js/features/printing.js','utf8');
    const exportCode=printing.slice(printing.indexOf('async function receiptPdf('),printing.indexOf('export async function downloadReceiptPdf'));
    await page.setContent('<iframe id="bill" style="width:100%;border:none"></iframe>');
    await page.addScriptTag({content:templates});
    await page.addScriptTag({content:exportCode});
    for(const mm of [58,80]){
      const result=await page.evaluate(async mm=>{
        const t=window.ReceiptTemplates;
        const store={storeName:'Sample Restaurant',config:{showQR:true,showFeedbackQR:true},paymentQR:'sample'};
        const items=Array.from({length:64},(_,i)=>({name:'Extra-long-item-name-'+i+'x'.repeat(34),quantity:1,price:100}));
        const render=paymentStatus=>t.fitPaper(t.generateThermalReceipt({items,orderId:'Test',paymentStatus,total:6667.5,subtotal:6400,discount:50,tax:317.5},store),mm);
        const unpaid=render('Unpaid'),paid=render('Paid'),refund=render('Refunded');
        const frame=document.querySelector('#bill');
        await new Promise(resolve=>{frame.onload=resolve;frame.srcdoc=refund;});
        const doc=frame.contentDocument;
        const pages=[];
        window.jspdf={jsPDF:class{
          constructor(o){this.format=o.format;}
          addImage(canvas,type,x,y,w,h){pages.push([w,h]);}
          addPage(){}
        }};
        const slices=[];
        let exportHeight;
        window.loadReceiptCanvas=async()=>async(body,opts)=>{exportHeight=body.scrollHeight;slices.push([opts.y,opts.height]);return {};};
        const pdf=await receiptPdf(refund,mm);
        return {width:doc.body.offsetWidth,overflow:doc.documentElement.scrollWidth>doc.documentElement.clientWidth,
          qr:[unpaid,paid,refund].map(s=>[s.includes('SCAN TO PAY'),s.includes('SCAN TO GIVE FEEDBACK')]),
          pages,format:pdf.format,complete:slices.reduce((n,s)=>s[0]===n ? n+s[1] : NaN,0)===exportHeight && Math.abs(exportHeight-doc.body.scrollHeight)<=2};
      },mm);
      assert.ok(Math.abs(result.width-mm*96/25.4)<2);
      assert.equal(result.overflow,false);
      assert.deepEqual(result.qr,[[true,false],[false,true],[false,false]]);
      assert.deepEqual(result.format,[mm,297]);
      assert.ok(result.complete && result.pages.length>1 && result.pages.every(([w,h])=>w===mm && h<=289.01),JSON.stringify(result));
      const html=await page.locator('#bill').getAttribute('srcdoc');
      const paper=await browser.newPage();
      await paper.setContent(html);
      const bytes=await paper.pdf({width:mm+'mm',height:'297mm'});
      assert.ok(bytes.length>4000);
      await paper.close();
    }
    await page.close();
  }
  {
    const moduleText=name=>readFileSync('Admin/js/features/'+name+'.js','utf8').replace(/^import .*$/gm,'').replaceAll('export ','');
    const {instalmentDue}=Function(moduleText('instalments')+';return {instalmentDue}')();
    const {reconcile,countLines}=Function(moduleText('closing')+';return {reconcile,countLines}')();
    const sale={status:'Delivered',total:100.25,paymentStatus:'Unpaid'};
    assert.equal(instalmentDue(sale),10025);
    for(const skip of [{riderId:'r'},{receiptId:'r'},{tableId:'t'},{paymentStatus:'Paid'},{status:'Placed'},{loyaltyTender:{amountPaise:5}}])
      assert.equal(instalmentDue({...sale,...skip}),null);
    const first={method:'Cash',amount:20};
    assert.equal(instalmentDue({...sale,paymentStatus:'Partial',depositPaise:2000,paymentEntries:[first]}),8025);
    const deposits={x:{method:'Cash',amount:2000,at:1}};
    const receipts={a:{anchor:'x',keys:['x'],issuedAt:2,bill:{paymentStatus:'Paid',total:100.25,tax:5,depositPaise:2000,paymentEntries:[first,{method:'UPI',amount:80.25}]}}};
    const partials={a:{kind:'partial',method:'UPI',amount:3000,at:3}};
    const rest={a:{kind:'refund',amount:7025,method:'Cash',at:4}};
    assert.equal(reconcile({},{},{},{},deposits).totals.net,2000);
    assert.equal(reconcile(receipts,{},{}).totals.net,8025);
    const part=reconcile(receipts,{},{},{},deposits,partials);
    assert.equal(part.totals.net,7025);
    assert.equal(part.issues,1);
    const done=reconcile(receipts,{},rest,{},deposits,partials);
    assert.equal(done.totals.net,0);
    assert.equal(done.totals.tax,0);
    const rider={paymentCollected:true,paidAt:1,paymentStatus:'Paid',riderId:'r',paymentMethod:'Cash',total:10};
    const day=reconcile(receipts,{ride:rider},{},{},deposits);
    assert.equal(countLines(day)[2][1],1000);
    const p=await browser.newPage({viewport:{width:320,height:568}});
    await p.setContent('<main></main>');
    await p.addScriptTag({content:moduleText('closing')+`
      const db={},auth={currentUser:{uid:'admin'}},state={adminData:{isSuper:true}},BUSINESS_ID=()=>'test',Outlet={current:'t'};
      const isConnected=()=>true,serverTimestamp=()=>1000,ref=(_,path)=>path;
      const saved={},get=async()=>({val:()=>saved}),set=async(path,value)=>{saved[path]=value};
      loadClosing=async()=>window.day;
    `});
    await p.evaluate(value=>{window.day=value;renderClosing(document.querySelector('main'),value,'2026-12-31',true);},day);
    await p.getByLabel(/Counter cash counted/).fill('20');
    await p.getByLabel(/UPI net received/).fill('80.25');
    await p.getByLabel(/Cash handed in/).fill('10');
    await p.check('input[type=checkbox]');
    await p.getByRole('button',{name:'Save closing'}).click({timeout:3000});
    await p.getByText('Closing saved · Version 1').waitFor({timeout:3000});
    await p.check('input[type=checkbox]');
    assert.ok(await p.getByRole('button',{name:'Save revised closing'}).isDisabled());
    await p.getByLabel('Closing note').fill('Recounted drawer');
    await p.getByRole('button',{name:'Save revised closing'}).click({timeout:3000});
    await p.getByText('Closing saved · Version 2').waitFor({timeout:3000});
    await p.close();
    const q=await browser.newPage({viewport:{width:320,height:568}});
    await q.addScriptTag({content:moduleText('instalments')});
    await q.evaluate(()=>{window.reply=ask('test',10025,false)});
    await q.fill('input[type=text]','101');
    await q.selectOption('select','Cash');
    await q.check('input[type=checkbox]');
    assert.ok(await q.getByText('Record deposit').isDisabled());
    await q.fill('input[type=text]','20');
    await q.check('input[type=checkbox]');
    await q.getByText('Record deposit').click({timeout:3000});
    assert.deepEqual(await q.evaluate(()=>window.reply),{method:'Cash',amount:2000});
    await q.close();
  }
  {
    const closing=readFileSync('Admin/js/features/closing.js','utf8').replace(/^import .*$/gm,'').replaceAll('export ','');
    const {reconcile,closingReport,variance}=Function(closing+';return {reconcile,closingReport,variance}')();
    const entry=(amount,method)=>({amount,method});
    const bill={total:332.9,paymentStatus:'Paid',tableNo:'01',loyaltyTender:{amountPaise:10000},tax:12.9,taxItems:[{amount:6.45},{amount:6.45}],paymentEntries:[entry(32.9,'Cash'),entry(200,'UPI')]};
    const receipt={bill,keys:['one','two'],issuedAt:1000};
    const rider={total:100,paymentStatus:'Paid',paidAt:1111,paymentMethod:'CASH',paymentCollected:true,riderId:'r'};
    const refund={kind:'refund',at:1500,method:'UPI'};
    const result=reconcile({a:receipt},{one:rider,two:rider,r:rider},{yesterday:refund},{yesterday:{bill:{paymentStatus:'Paid',total:50,tax:2,paymentMethod:'Cash'}}});
    assert.equal(result.rows.length,3);
    assert.equal(result.totals.net,28290);
    assert.equal(result.totals.tax,1090);
    assert.equal(result.totals.reward,10000);
    assert.equal(result.riderCash,10000);
    assert.equal(result.totals.Cash-result.riderCash,3290);
    assert.deepEqual(closingReport(result).rows.find(r=>r[0]==='UPI'),['UPI',2,200,-50,150]);
    const split={keys:['Y','X'],issuedAt:1000,bill:{paymentStatus:'Paid',tableNo:'7',total:100,tax:5,taxItems:[{amount:2.5},{amount:2.5}],paymentMethod:'Cash'}};
    const groupEvent={...refund,amount:10000,sessionId:'s',groupId:'A',members:split.keys};
    const nextDay=reconcile({},{},{a:groupEvent},{a:split});
    assert.equal(nextDay.totals.tax,-500);
    assert.equal(nextDay.totals.UPI,-10000);
    const sameDay=reconcile({a:split,b:{...split,keys:['Z']}},{},{a:groupEvent});
    assert.equal(sameDay.totals.tax,500);
    assert.equal(sameDay.totals.net,10000);
    const reversed=reconcile({a:receipt},{},{a:{kind:'void',at:1300}});
    for (const key of ['net','reward','tax','Cash','UPI']) assert.equal(reversed.totals[key],0);
    const broken=reconcile({a:{...receipt,bill:{...bill,total:350}}},{},{orphan:refund});
    assert.equal(broken.issues,2);
    assert.equal(broken.totals.net,0);
    assert.equal(reconcile({a:{...receipt,bill:{...bill,tax:10}}},{},{}).issues,1);
    assert.equal(variance('32.90',3290),'Matches');
    assert.equal(variance('32',3290),'Short ₹0.90');
    assert.equal(variance('1e3',3290),'Enter a valid amount');
    const p=await browser.newPage({viewport:{width:320,height:568}});
    await p.setContent('<main></main>');
    await p.addScriptTag({content:closing});
    await p.evaluate(result=>renderClosing(document.querySelector('main'),result,'2026-12-31'),result);
    await p.getByLabel(/Counter cash counted/).fill('33');
    assert.match(await p.locator('main').innerText(),/Over ₹0.10/);
    await p.getByText(/Review entries ·/).click();
    assert.equal(await p.locator('tr').count(),4);
    assert.ok(await p.evaluate(()=>document.body.scrollWidth<=innerWidth));
    await p.close();
  }
  {
    const helpers=readFileSync('Admin/js/features/adjustments.js','utf8').replace(/^import .*$/gm,'').replaceAll('export ','');
    const {refundable,manager,closedTableEligible}=Function(helpers+';return {refundable,manager,closedTableEligible}')();
    const seat={receiptId:'r',status:'Served',paymentStatus:'Paid',tableId:'t',sessionId:'s',total:120};
    const session={status:'closed',tableId:'t',orders:['A'],paidAmount:100,discount:20};
    const doc={anchor:'A',keys:['A'],bill:{total:100,paymentStatus:'Paid',orderId:'s',paymentEntries:[{method:'Cash',amount:100}]}};
    assert.ok(closedTableEligible(doc,seat,session,'r'));
    const multi={...doc,keys:['B','A']}, rows=[{...seat,total:50},{...seat,total:70}];
    const paid={...session,status:'paid',orders:multi.keys};
    const grouped={...session,orderGroups:{g:paid,h:{orders:['C'],status:'paid'}}};
    const selected={...multi,bill:{...doc.bill,orderId:'s / g'}};
    assert.ok(closedTableEligible(multi,rows[1],{...session,orders:multi.keys},'r',rows));
    assert.ok(closedTableEligible(selected,rows[1],grouped,'r',rows));
    for(const change of [{receiptId:'other'},{paymentStatus:'Refunded'},{total:49},{loyaltyTender:{}},{riderId:'r'}])
      assert.ok(!closedTableEligible(selected,rows[1],grouped,'r',[{...rows[0],...change},rows[1]]));
    for(const change of [{status:'billing'},{paidAmount:90},{orders:['A','B']},{paymentEntries:[{amount:20}]}])
      assert.ok(!closedTableEligible(selected,rows[1],{...grouped,orderGroups:{g:{...paid,...change}}},'r',rows));
    assert.ok(!closedTableEligible(selected,rows[1],{...grouped,orderGroups:{g:paid,h:{orders:['B']}}},'r',rows));
    for(const diff of [{status:'billing'},{paidAmount:80},{orders:['A','B']},{tableId:'other'},{loyaltyTender:{}},{orderGroups:{g:{}}}])
      assert.ok(!closedTableEligible(doc,seat,{...session,...diff},'r'));
    for(const diff of [{sessionId:'other'},{receiptId:'new'},{total:102},{paymentStatus:'Refunded'},{loyaltyTableSession:{}},{riderId:'x'}])
      assert.ok(!closedTableEligible(doc,{...seat,...diff},session,'r'));
    const receipt={anchor:'A',keys:['A'],bill:{total:101.25}};
    const sale={receiptId:'r',total:101.25,status:'Delivered',paymentStatus:'Paid'};
    assert.ok(refundable(receipt,sale,'r'));
    for (const change of [{riderId:'x'},{tableId:'t'},{paymentStatus:'Refunded'},{totalDue:99},{receiptId:'new'},{loyaltyTender:{amountPaise:500}}])
      assert.ok(!refundable(receipt,{...sale,...change},'r'));
    assert.ok(manager({role:'Manager'}) && !manager({role:'cashier'}) && !manager({role:'Admin',isDemo:true}));
    const payments=readFileSync('Admin/js/features/payments.js','utf8');
    const note=Function(payments.slice(payments.indexOf('function collectionNote'),payments.indexOf('function _renderPayTable'))+';return collectionNote')();
    const part={paymentStatus:'Partial',total:105.25,loyaltyTender:{amountPaise:500},paymentEntries:[{amount:70}]};
    assert.equal(note(part),'Received ₹70.00 · Due ₹30.25');
    assert.equal(note({...part,total:50}),'Check payment record');
    const page=await browser.newPage({viewport:{width:320,height:568}});
    await page.addScriptTag({content:helpers});
    await page.evaluate(()=>{window.answer=promptAdjustment('refund','Order A · ₹101.25');});
    const save=page.getByRole('button',{name:'Record refund'});
    assert.ok(await save.isDisabled());
    await page.locator('textarea').fill('Wrong item');
    await page.locator('select').selectOption('Cash');
    assert.ok(await save.isDisabled());
    await page.check('input');
    await save.click();
    assert.deepEqual(await page.evaluate(()=>window.answer),{kind:'refund',reason:'Wrong item',method:'Cash'});
    await page.evaluate(()=>{window.answer=promptAdjustment('refund','Receipt A',10025);});
    await page.fill('input[inputmode=decimal]','30');
    await page.locator('textarea').fill('Missing item');
    await page.locator('select').selectOption('UPI');
    await page.check('input[type=checkbox]');
    await save.click({timeout:3000});
    assert.deepEqual(await page.evaluate(()=>window.answer),{kind:'refund',reason:'Missing item',method:'UPI',amount:3000,prior:0});
    await page.evaluate(()=>{window.answer=promptAdjustment('refund','Closed table 1',10000,null,true);});
    assert.equal(await page.locator('input[inputmode=decimal]').isEditable(),false);
    await page.fill('textarea','Wrong order');
    await page.selectOption('select','Cash');
    await page.check('input[type=checkbox]');
    await save.click({timeout:3000});
    assert.deepEqual(await page.evaluate(()=>window.answer),{kind:'refund',method:'Cash',amount:10000,prior:0,reason:'Wrong order'});
    await page.evaluate(()=>{window.answer=promptAdjustment('void','Table 1');document.dispatchEvent(new Event('switchOutlet'));});
    assert.equal(await page.evaluate(()=>window.answer),null);
    await page.close();
  }
  {
    const page = await browser.newPage({viewport:{width:320,height:568}});
    await page.setContent('<main><input id="walkinDishSearch"><div id="walkinCartItems"></div></main>');
    await page.addScriptTag({content:readFileSync('Admin/js/features/cashier.js','utf8').replaceAll('export ','')});
    await page.evaluate(()=>{window.result=reviewCollection([{method:'Cash',amount:132.90},{method:'UPI',amount:200}], 'Table 3');});
    const input=page.locator('dialog input[type=text]'), finish=page.locator('.finish');
    await page.check('dialog input[type=checkbox]');
    for(const v of ['','132.89','133.001','1e3','-1']){
      await input.fill(v);
      assert.ok(await finish.isDisabled());
    }
    await page.getByText('Exact',{exact:true}).click();
    assert.equal(await page.locator('output').innerText(),'Return change ₹0.00');
    await page.uncheck('dialog input[type=checkbox]');
    await page.getByText('₹500',{exact:true}).click();
    assert.ok(await finish.isDisabled());
    assert.equal(await page.locator('output').innerText(),'Return change ₹367.10');
    await page.check('dialog input[type=checkbox]');
    assert.ok(await page.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth));
    await finish.click();
    assert.deepEqual(await page.evaluate(()=>window.result),{cashReceivedPaise:50000,changePaise:36710,upiManual:true});
    await page.evaluate(()=>{window.result=reviewCollection([{method:'UPI',amount:5}], 'Counter');});
    assert.ok(await finish.isDisabled());
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(()=>window.result),null);
    await page.evaluate(()=>{window.result=reviewCollection([], 'Covered');});
    await finish.click();
    assert.deepEqual(await page.evaluate(()=>window.result),{});
    await page.evaluate(()=>receiptActions({bill:{total:100,collection:{changePaise:500}}},null));
    assert.match(await page.locator('#lastPosReceipt').innerText(),/Change ₹5.00/);
    await page.getByText('Next sale').click();
    assert.equal(await page.locator('#lastPosReceipt').count(),0);
    await page.close();
  }
  for (const width of [1366, 320]) {
    const page = await browser.newPage({viewport:{width,height:597}});
    await page.setContent('<main>Orders</main>');
    await page.clock.install();
    await page.addScriptTag({content:`
      const formatOrderId = id => id;
      const escapeHtml = value => { const n=document.createElement('span'); n.textContent=value; return n.innerHTML; };
      ${card}
      document.addEventListener('click', e => {document.body.dataset.last = e.target.dataset.action + ':' + e.target.dataset.id;});
    `});
    const cases = await page.evaluate(() => {
      const now = Date.now();
      const sample = {status:'Placed', createdAt:now, customerName:'<img src=x>', tableNo:'01', total:767.8, items:[{name:'Pizza',qty:2}]};
      showOrderCard(sample,'one');
      showOrderCard(sample,'two');
      return [{},{status:'Delivered'},{createdAt:now-86400000},{createdAt:now-130000},{training:true},{source:'TRAINING'},{createdAt:null},{status:'Pending'}]
        .map(patch => freshPlacedOrder({...sample,...patch},now-300000,now));
    });
    assert.deepEqual(cases,[true,false,false,false,false,false,false,false]);
    const el = page.locator('#fh-order-card');
    await page.clock.fastForward(13000);
    assert.equal(await el.count(),1);
    // The installed clock continues after fastForward.
    assert.equal(await el.locator('img').count(),0);
    assert.match(await el.innerText(),/767\.80/);
    assert.match(await el.innerText(),/2 × Pizza/);
    assert.equal(await el.locator('small').innerText(),'+1 more');
    const box = await el.boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 597);
    assert.ok(width > 600 ? box.y < 100 : box.y > 100 && box.y + box.height <= 530);
    await el.getByText('View order').click();
    await page.waitForSelector('[data-id="two"]');
    assert.equal(await page.locator('body').getAttribute('data-last'),'openOrderDrawer:one');
    await el.getByText('Print').click();
    await el.waitFor({state:'detached'});
    assert.equal(await page.locator('body').getAttribute('data-last'),'printReceiptById:two');
    await page.close();
  }
  const p=await browser.newPage();
  const read=file=>readFileSync(file,'utf8');
  {
const utils=read('Admin/js/utils.js');
const normalise=Function('window',utils.slice(utils.indexOf('export const standardizeOrderData'),utils.indexOf('export const logAudit')).replace('export ','')+';return standardizeOrderData;')({});
const win={};
Function('window',read('Admin/receipt-templates.js'))(win);
const template=win.ReceiptTemplates;
const sample={orderId:'MG-121226-5',type:'Dine-in',tableNo:'07',total:210,subtotal:200,tax:10,items:[{name:'Pizza',qty:2,price:100}]};
const render=o=>template.generateThermalReceipt(normalise({...sample,...o}),{storeName:'Sample',paymentQR:'sample',config:{showQR:true,showFeedbackQR:true}});
assert.match(render({items:[{name:'Lunch',qty:2,total:200}]}),/200\.00/);
assert.doesNotMatch(render({items:[{name:'Lunch',qty:2,total:200}]}),/400\.00/);
const unpaid=render({});
assert.match(unpaid,/MG-121226-5/);
assert.match(unpaid,/UNPAID/);
assert.doesNotMatch(unpaid,/Cash|SCAN TO GIVE FEEDBACK/);
assert.match(unpaid,/SCAN TO PAY/);
const paid={paymentStatus:'Paid',paymentEntries:[{method:'Cash',amount:100},{method:'UPI',amount:110}]};
assert.match(render(paid),/class="paid-methods"[\s\S]*Cash[\s\S]*₹100.00[\s\S]*Online \(UPI\)[\s\S]*₹110.00/);
assert.doesNotMatch(render(paid),/BALANCE DUE|AMOUNT TO PAY/);
assert.doesNotMatch(render(paid),/SCAN TO PAY|AMOUNT TO PAY/);
assert.match(render({totalDue:160,loyaltyTender:{amountPaise:5000}}),/AMOUNT TO PAY[\s\S]*₹160.00/);
assert.match(render({paymentStatus:'Partial',paymentEntries:[{method:'Cash',amount:100}]}),/AMOUNT TO PAY[\s\S]*₹110.00/);
for (const status of ['Cancelled','Walkout','Refunded','Void']) assert.doesNotMatch(render({status}),/SCAN TO PAY|AMOUNT TO PAY/);
assert.doesNotMatch(render({testPrint:true}),/SCAN TO PAY/);
assert.doesNotMatch(render({paymentCollected:true}),/SCAN TO PAY|AMOUNT TO PAY/);
assert.match(render({totalDue:5}),/CHECK PAYMENT RECORD/);
const order={...sample,paymentStatus:'Paid'};
const closed=template.tableOrder([order,order,{status:'Cancelled',total:75}],{status:'closed',paidAmount:400,discount:20,paymentEntries:[{method:'UPI',amount:350}],loyaltyTender:{amountPaise:5000}},{id:'session-1',number:'07'});
assert.match(render(closed),/PAID[\s\S]*₹400.00[\s\S]*₹50.00[\s\S]*₹350.00/);
assert.match(render(template.tableOrder([order],{status:'closed',paidAmount:0,discount:210},{id:'free'})),/PAYMENT RECEIPT · PAID/);
assert.throws(()=>template.tableOrder([null],{},{}));

  }
  {
    const printing=read('Admin/js/features/printing.js');
    const history=printing.slice(printing.indexOf('export async function printReceiptById'),printing.indexOf('export async function printKotById')).replace('export ','');
    const fixtures={'orders/a':{orderId:'a',sessionId:'s',tableId:'t',paymentStatus:'Paid',total:80},'orders/b':{sessionId:'s',paymentStatus:'Paid',total:20},'tableSessions/s':{status:'closed',paidAmount:90,discount:10,orders:['a','b']}};
    const window={};
    Function('window',read('Admin/receipt-templates.js'))(window);
    let captured;
    const callback=Function('window','Outlet','get','query','orderByChild','equalTo','printOrderReceipt','showToast',history+';return printReceiptById;')(window,{current:'test',ref:x=>x},async key=>({exists:()=>false,val:()=>fixtures[key]}),()=>null,()=>{},()=>{},o=>{captured=o},msg=>{throw Error(msg)});
    await callback('a');
    assert.equal(captured.total,90);
    assert.equal(captured.paymentStatus,'Paid');
    assert.equal(captured.receiptCopy,true);
  }
  {
    const source=read('rider-app/src/lib/collection.ts');
    const due=Function(source.slice(source.indexOf('export function collectionDue')).replace('export ','').replace('order: Collection','order').replace('): number | null',')')+';return collectionDue;')();
    const ticket={total:332.90,loyaltyTender:{amountPaise:20000},totalDue:132.90};
    assert.equal(due(ticket),132.90);
    assert.equal(due({...ticket,paymentStatus:'Paid'}),0);
    assert.equal(due({...ticket,totalDue:332.90}),null);
    assert.equal(due({...ticket,paymentCollected:true}),null);
    assert.equal(due({total:10.99}),10.99);
    assert.equal(due({total:50,loyaltyTender:{amountPaise:5000}}),0);
    assert.equal(due({total:10,paymentStatus:'Refunded'}),null);
  }
  {
    const utils=read('Admin/js/utils.js');
    const normalise=Function('window',utils.slice(utils.indexOf('export const standardizeOrderData'),utils.indexOf('export const logAudit')).replace('export ','')+';return standardizeOrderData;')({});
    const source=read('Admin/js/features/receipt-history.js').replace(/^import .*$/gm,'').replaceAll('export ','');
    const shop={storeName:'Sample outlet',paymentQR:'private-qr'};
    const db={}, auth={currentUser:{uid:'cashier'}}, outlet={current:'pizza',ref:x=>x};
    const writes=[];
    const api=Function('db','auth','ref','push','get','update','serverTimestamp','Outlet','tenantPath','BUSINESS_ID','standardizeOrderData',
      source+';return {saveSettlement,recordOrderPayment,validId};')(db,auth,(_,path)=>path,()=>({key:'-0123456789012345678'}),
      async path=>({val:()=>path==='settings/Store'?shop:{}}),async (_,patch)=>writes.push(patch),()=>1234,outlet,(_,x)=>'tenant/'+x,()=>'b1',normalise);
    const raw={orderId:'one',items:[{name:'Pizza',qty:1,price:100}],subtotal:100,tax:5,total:105,paymentMethod:'UPI',
      paymentStatus:'Paid',customerNote:'secret note',phone:'private contact',loyaltyTender:{amountPaise:500,entry:'private-token'},totalDue:100};
    raw.paymentEntries=[{method:'Cash',amount:100}];
    raw.paymentMethod='Cash';
    raw.collection={cashReceivedPaise:20000,changePaise:10000};
    const result=await api.saveSettlement(raw,['one'],{},true);
    assert.ok(api.validId(result.id));
    assert.equal(writes[0]['tenant/orders/one'].receiptId,result.id);
    const record=writes[0]['receiptArchive/b1/pizza/'+result.id];
    shop.storeName='New outlet name';raw.items[0].price=500;
    assert.equal(record.store.storeName,'Sample outlet');
    assert.equal(record.bill.items[0].price,100);
    assert.equal(record.bill.tax,5);
    assert.deepEqual(record.bill.collection,raw.collection);
    await assert.rejects(()=>api.saveSettlement({...raw,collection:{cashReceivedPaise:9900,changePaise:0}},['one'],{},true));
    assert.doesNotMatch(JSON.stringify(record),/private-|secret note|private contact/);
    await api.saveSettlement(raw,['one','two'],{'orders/one/paymentStatus':'Paid','orders/two/paymentStatus':'Paid'});
    assert.equal(writes[1]['tenant/orders/one/receiptId'],writes[1]['tenant/orders/two/receiptId']);
    await assert.rejects(()=>api.saveSettlement(raw,['one'],{},false,()=>false));
    assert.equal(writes.length,2);
    const pending=api.saveSettlement(raw,['two','one'],{});
    await assert.rejects(()=>api.saveSettlement(raw,['one'],{}),/in progress/);
    await pending;
    assert.equal(writes.length,3);
    assert.equal(writes[2]['receiptArchive/b1/pizza/'+result.id].anchor,'one');
    await assert.rejects(()=>api.saveSettlement(raw,['one','one'],{}),/order list/);
  }
  const html=read('Admin/index.html');
  const banner=html.split('// A network interface')[1].split('</script>')[0];
  await p.setContent('<div class="hidden" id="connectionBanner"><span></span></div><div id="promoKillWidgetStatus"></div>');
  await p.addScriptTag({content:'//'+banner});
  const sync=p.locator('#connectionBanner');
  await p.evaluate(()=>{window.updateConnectionIndicator(true); window.updateConnectionIndicator(false);});
  assert.match(await sync.innerText(),/Reconnecting/);
  await p.evaluate(()=>window.updateConnectionIndicator(true));
  assert.match(await sync.innerText(),/restored/);
  const promo=read('Admin/js/features/promotions.js');
  await p.addScriptTag({content:'let _promoEnabledLocal=true,_killSwitchLocal=false; const isConnected=()=>true;'+promo.slice(promo.indexOf('function _renderPromoStatus()'),promo.indexOf('function _anyActive()'))});
  const line=p.locator('#promoKillWidgetStatus');
  await p.evaluate(()=>{window._botOnline=false;_renderPromoStatus();});
  assert.match(await line.innerText(),/Waiting/);
  await p.evaluate(()=>{window._botOnline=true;_renderPromoStatus();});
  assert.match(await line.innerText(),/Check campaigns/);
  await p.evaluate(()=>{_killSwitchLocal=true;_renderPromoStatus();});
  assert.match(await line.innerText(),/PAUSED/);
  await p.route('https://test.invalid/**',route=>route.fulfill({contentType:'text/html',body:'<main></main>'}));
  await p.goto('https://test.invalid/?planPayment=fh_'+'a'.repeat(32));
  const billing=read('Admin/js/features/plan-billing.js').replace(/^import .*$/gm,'').replace('export function renderPlanBilling','function renderPlanBilling');
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  await p.addScriptTag({content:`{
    const planState=()=>({status:'active'}), purchaseQuote=()=>({amountPaise:30000});
    const ensurePlanExperienceStyles=()=>{};
    const auth={currentUser:{getIdToken:async()=>'synthetic-token'}};
    window.billingCalls=[];
    const fetch=async (url,options)=>{
      window.billingCalls.push({url,body:JSON.parse(options.body)});
      const data=url.endsWith('/confirm') ? {status:window.result||'PENDING'} :
        {plan:'starter',checkoutEnabled:false,quotes:[]};
      return {ok:true,json:async()=>data};
    };
    ${billing}
    window.firebaseConfig={projectId:'foodhubbie-payment-sandbox'};
    window.FOODHUBBIE_PLAN_BILLING_ENDPOINT='https://test.invalid/';
    window.drawPlan=()=>renderPlanBilling(document.querySelector('main'),{planAccess:{version:2,plan:'starter',ledgerEnabled:true}});
    drawPlan();
  }`});
  assert.deepEqual(errors,[]);
  const notice=p.locator('[data-plan-checkout-notice]');
  assert.match(await notice.innerText(),/Online payment activation is not available/);
  assert.deepEqual(await p.evaluate(()=>window.billingCalls),[]);
  assert.equal(await p.locator('[data-plan-buy]:enabled').count(),0);
  // Production must ignore the configured URL and reconcile even with checkout paused.
  await p.evaluate(()=>{window.firebaseConfig.projectId='foodhubbie-10';window.drawPlan();});
  const retry=p.getByText('Check payment',{exact:true});
  await retry.waitFor();
  assert.match(await notice.innerText(),/currently unavailable/);
  assert.equal(await p.locator('[data-plan-buy]:enabled').count(),0);
  await p.evaluate(()=>window.result='PAID');
  await retry.click();
  await p.locator('[data-plan-status]').filter({hasText:'confirmed'}).waitFor();
  assert.ok(!p.url().includes('planPayment'));
  const endpoint='https://us-central1-foodhubbie-10.cloudfunctions.net/tenantPlanBilling';
  const expected=[{url:endpoint+'/confirm',body:{orderId:'fh_'+'a'.repeat(32)}},{url:endpoint+'/status',body:{}}];
  assert.deepEqual(await p.evaluate(()=>window.billingCalls),[...expected,...expected]);
  assert.equal(await p.locator('[data-plan-buy]:enabled').count(),0);
  assert.deepEqual(errors,[]);
  const bot=read('Admin/js/bot-status.js').replace(/^import .*$/gm,'');
  await p.addScriptTag({content:`{
    window.currentBusinessId='sample';window.currentOutlet='sample';window.handlers={};
    const Outlet={current:'sample'}, BUSINESS_BY_OUTLET={}, auth={}, logger={info(){},warn(){}};
    const onAuthStateChanged=(_,fn)=>fn({}),tenantRef=(_,path)=>path,onValue=(path,fn)=>{window.handlers[path]=v=>fn({val:()=>v});};
    ${bot}
  }`});
  assert.deepEqual(await p.evaluate(()=>{
    const h=window.handlers, states=[];
    const record=()=>states.push([window._waRoute,window._botOnline]);
    h['bot/status']({status:'Online',lastSeen:Date.now()});record();
    h['bot/transport']('meta');h['whatsapp/status']('inactive');record();
    h['bot/status']({status:'Offline',lastSeen:1});h['whatsapp/status']('active');record();
    h['bot/transport']('baileys');record();
    const old=h['bot/transport'];
    document.dispatchEvent(new Event('tenantResolved'));old('meta');record();
    return states;
  }),[['checking',false],['cloud-inactive',false],['cloud-linked',true],['device',false],['checking',false]]);
  const settings=read('Admin/js/features/settings.js');
  await p.setContent('<button id="btnTestReceipt" disabled></button><p id="receiptPrintStatus"></p><iframe id="receiptLiveFrame"></iframe>');
  await p.addScriptTag({content:`{
    const _receiptLiveFields={},_receiptLiveChecks=[],_receiptLiveSample={};
    window.ReceiptTemplates={generateThermalReceipt:()=>'<body>Preview Guest</body>'};
    ${settings.slice(settings.indexOf('let _receiptLiveTimer'),settings.indexOf("document.addEventListener('input'",settings.indexOf('let _receiptLiveTimer')))}
    renderReceiptLivePreview();
  }`});
  await p.frameLocator('iframe').getByText('TEST PRINT · NOT A SALE').waitFor();
  await p.evaluate(()=>{document.querySelector('iframe').contentWindow.print=()=>{window.printAttempt=true;};});
  await p.click('#btnTestReceipt');
  assert.equal(await p.evaluate(()=>window.printAttempt),true);
  await p.evaluate(()=>{document.querySelector('iframe').contentWindow.print=()=>{throw Error('blocked');};});
  await p.click('#btnTestReceipt');
  assert.match(await p.locator('#receiptPrintStatus').innerText(),/Could not open/);
  await p.close();
} finally { await browser.close(); }
