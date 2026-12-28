#!/usr/bin/env node
// Authorized Firebase RTDB migration. Dry run only reads shallow keys.
// No values, IDs, access tokens, or request bodies are printed.
const path=require('node:path');
const keys=['wifiName','wifiPass'];
const validId=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{1,80}$/.test(s);
const validValue=(name,v)=>typeof v==='string'&&v.length<=(name==='wifiName'?128:256);
async function moveField(read,put,root,privateRoot,name) {
 const from=root+'/'+name, to=privateRoot+'/'+name;
 for(let attempt=0;attempt<4;attempt++){
   const legacy=await read(from);
   if(legacy.body===null)return false;
   if(!validValue(name,legacy.body))throw Error('Unexpected legacy value');
   const saved=await read(to);
   if(saved.body===null){
     if(!await put(to,legacy.body,saved.etag))continue;
   }else if(!validValue(name,saved.body)||saved.body!==legacy.body)throw Error('Conflicting private and legacy values; both preserved');
   if(await put(from,null,legacy.etag))return true;
 }
 throw Error('Store settings changed while being migrated. Retry after edits finish.');
}
function assertId(...ids) { if(!ids.every(validId))throw Error('Invalid outlet identity'); }
async function run(){
 const [lib,project,instance,mode]=process.argv.slice(2);
 if (!lib || project!=='foodhubbie-10' || instance!=='foodhubbie-10-default-rtdb' || !['--inventory','--apply'].includes(mode))
   throw Error('Explicit authorized Firebase CLI location, project, instance, and migration mode required');
 const a=require(path.join(lib,'auth')), o={project,nonInteractive:true};
 const account=a.getGlobalDefaultAccount(); if(account)a.setActiveAccount(o,account);
 await require(path.join(lib,'requireAuth')).requireAuth(o);
 const client=new (require(path.join(lib,'apiv2')).Client)({urlPrefix:'https://'+instance+'.firebaseio.com',auth:true});
 const opts={skipLog:{resBody:true,body:true}};
 const list=async p=>Object.keys((await client.get('/'+p+'.json',{...opts,queryParams:{shallow:true}})).body||{});
 const value=async p=>{
  const r=await client.get('/'+p+'.json',{...opts,headers:{'X-Firebase-ETag':'true'}});
  const etag=r.response.headers.get('etag');
  if(!etag)throw Error('Missing compare-and-set token; nothing was cleared');
  return {body:r.body,etag};
 };
 const compareSet=async (p,body,etag)=>{
  const r=await client.request({method:'PUT',path:'/'+p+'.json',body:JSON.stringify(body),...opts,
      headers:{'If-Match':etag,'Content-Type':'application/json'},resolveOnHTTPError:true});
  if(r.status===412)return false;
  if(r.status!==200)throw Error('Store migration write did not succeed');
  return true;
 };
 let outlets=0, pending=0, applied=0;
 const work=[];
 for(const bid of await list('businesses'))for(const oid of await list('businesses/'+bid+'/outlets')){
   assertId(bid,oid);outlets++;
   const root='businesses/'+bid+'/outlets/'+oid+'/settings/Store';
   const fields=(await list(root)).filter(k=>keys.includes(k));
   if(!fields.length)continue;
   pending++;work.push({bid,oid,root,fields});
 }
 if(mode==='--apply'){
   for(const {bid,oid,root,fields} of work){
      let moved=false;
      for(const k of fields) if(await moveField(value,compareSet,root,'storePrivate/'+bid+'/'+oid,k))moved=true;
      if(moved)applied++;
   }
 }
 console.log(JSON.stringify({outlets,pending,applied}));
}
if(require.main===module)run().catch(e=>{
 // Never print errors containing the raw RTDB request or private values.
 console.error('Private Store migration stopped without printing data.',e.status||e.code||'');
 process.exitCode=1;
});
module.exports={moveField};
