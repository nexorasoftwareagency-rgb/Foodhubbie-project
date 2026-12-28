#!/usr/bin/env node
const fs=require('node:fs'), assert=require('node:assert/strict');
const fields=['wifiName','wifiPass'];
function plan(before, phase) {
 assert(['open-private','seal-public'].includes(phase));
 const out=structuredClone(before); const rules=out.rules;
 const admin="root.child('admins').child(auth.uid)";
 const validOutlet="root.child('outletIndex').child($outletId).child('bid').val() == $businessId";
 const operator="("+admin+".child('isSuper').val() == true || "+admin+".child('isSupreme').val() == true)";
 const ownerManager="(("+admin+".child('role').val() == 'owner' || "+admin+".child('role').val() == 'manager') && "+admin+".child('outlet').val() == $outletId && "+admin+".child('businessId').val() == $businessId)";
 const permitted="auth != null && "+validOutlet+" && ("+operator+" || "+ownerManager+")";
 const privateBranch={ '$businessId': { '$outletId': {
   '.read':permitted,'.write':permitted,
   wifiName:{'.validate':'newData.isString() && newData.val().length <= 128'},
   wifiPass:{'.validate':'newData.isString() && newData.val().length <= 256'},
   '$other':{'.validate':false}
 }}};
 if (rules.storePrivate) assert.deepEqual(rules.storePrivate,privateBranch,'Rebase: private rules differ');
 rules.storePrivate=privateBranch;
 const store=rules.businesses.$businessId.outlets.$outletId.settings.Store;
 assert.equal(store['.read'],'true','Legacy public read unexpectedly changed');
 if (phase==='seal-public') for(const name of fields){
   if(store[name]) assert.deepEqual(store[name],{'.validate':false},'Rebase: wifi field rules already exist');
   store[name]={'.validate':false};
 }
 return out;
}
if(require.main===module){
 const [source,target,phase]=process.argv.slice(2);
 const before=JSON.parse(fs.readFileSync(source,'utf8'));
 fs.writeFileSync(target,JSON.stringify(plan(before,phase),null,2)+'\n',{flag:'wx'});
 console.log('Prepared Store privacy phase:',phase);
}
module.exports={plan,fields};
