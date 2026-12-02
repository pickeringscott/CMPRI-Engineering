import test from 'node:test';import assert from 'node:assert/strict';import {JSDOM} from 'jsdom';
import {loadTs} from './helpers/load-ts.mjs';
import {DeviceDataCache} from '../src/lib/data-cache/core.ts';import {MemoryDataStore} from '../src/lib/data-cache/store.ts';import * as policy from '../src/lib/data-cache/policy.ts';
function fixture(){const dom=new JSDOM('<body></body>',{url:'https://fixture.invalid'}),host=dom.window,store=new MemoryDataStore();let calls=0,block=false,responder=null;
 host.AbortController=AbortController;host.DOMException=DOMException;
 host.fetch=async request=>{calls++;if(responder)return responder(request);if(block)return new Promise((_resolve,reject)=>request.signal.addEventListener('abort',()=>reject(request.signal.reason),{once:true}));return Response.json({ok:true})};
 const load=()=>{const iframe=host.document.createElement('iframe');iframe.src='https://fixture.invalid/notes';host.document.body.append(iframe);const view=iframe.contentWindow;view.fetch=host.__cmpriNativeFetch||host.fetch;
  const cacheApi=loadTs('src/lib/data-cache/browser.ts',{'./core':{DeviceDataCache},'./store':{MemoryDataStore:class{constructor(){return store}},IndexedDataStore:class{constructor(){return store}}},'./policy':policy},{window:view,Request,Response,URL,AbortController,AbortSignal,DOMException});cacheApi.installDeviceDataCache();return{iframe,view,cacheApi}};
 return{dom,host,store,load,calls:()=>calls,respond:fn=>{responder=fn},block:()=>{block=true}};
}
test('an iframe-created shared cache releases its owner and leaves native fetch usable on reload',async()=>{const f=fixture();try{const first=f.load(),old=f.host.__cmpriDeviceData;assert.equal(old.creatorDocument,first.view.document);assert.equal((await f.host.fetch('/api/notes')).status,200);first.view.dispatchEvent(new first.view.Event('pagehide'));assert.equal(f.host.__cmpriDeviceData,undefined);assert.equal(f.host.fetch,f.host.__cmpriNativeFetch);first.iframe.remove();const second=f.load();assert.notEqual(f.host.__cmpriDeviceData,old);assert.equal(f.host.__cmpriDeviceData.creatorDocument,second.view.document);assert.equal((await second.view.fetch('/api/notes')).status,200);assert.equal(f.calls(),2)}finally{f.dom.window.close()}});
test('pending reads abort when their creator closes; a surviving sibling can create a fresh owner',async()=>{const f=fixture();try{const first=f.load(),second=f.load();f.block();const pending=second.view.fetch('/api/notes');first.view.dispatchEvent(new first.view.Event('pagehide'));await assert.rejects(pending,/cache owner document closed/);assert.equal(f.host.__cmpriDeviceData,undefined);const next=second.view.fetch('/api/notes');assert.equal(f.host.__cmpriDeviceData.creatorDocument,second.view.document);second.view.dispatchEvent(new second.view.Event('pagehide'));await assert.rejects(next,/cache owner document closed/)}finally{f.dom.window.close()}});
test('sign-out still clears persistent records after the previous cache owner has gone away',async()=>{const f=fixture();try{const first=f.load();await f.store.put({scope:'account',key:'private',payload:{secret:'fixture'},expires:100,topics:['orders']});first.view.dispatchEvent(new first.view.Event('pagehide'));assert.ok(f.store.entries.size);await first.cacheApi.clearDeviceDataCache();assert.equal(f.store.entries.size,0)}finally{f.dom.window.close()}});
test('a still-live cache from an older parent bundle remains usable during an incremental release',async()=>{const f=fixture();try{f.host.__cmpriDeviceData={fetch:async()=>Response.json({legacy:true})};const view=f.load();assert.deepEqual(await(await view.view.fetch('/api/notes')).json(),{legacy:true})}finally{f.dom.window.close()}});

test('cache invalidation during an in-flight session check is distinguishable from server denial',async()=>{const f=fixture();try{const view=f.load();let complete;f.respond(()=>new Promise(resolve=>complete=resolve));const pending=view.view.fetch('/api/session');await view.cacheApi.clearDeviceDataCache();complete(Response.json({user:{id:'a'},hotelId:'hotel',capabilities:[]}));const restarted=await pending;assert.equal(restarted.status,401);assert.equal(restarted.headers.get('X-CMPRI-Session-Changed'),'1');f.respond(()=>new Response('{}',{status:401}));const denied=await view.view.fetch('/api/session');assert.equal(denied.status,401);assert.equal(denied.headers.get('X-CMPRI-Session-Changed'),null)}finally{f.dom.window.close()}});

test('a late layout denial cannot invalidate a newly signed-in session for the same user', async () => {
 const f=fixture();
 try {
  const {view,cacheApi}=f.load();
  const headers=token=>({Authorization:`Bearer ${token}`});
  const setup={user:{id:'actor',role:'chief_engineer'},hotelId:'hotel',capabilities:[]};
  let finish;
  f.respond(request=>{
   const path=new URL(request.url).pathname;
   if(path==='/api/session')return Response.json(setup);
   if(path==='/api/resource-revisions')return Response.json({userId:'actor',hotelId:'hotel',versions:{}});
   assert.equal(request.headers.get('authorization'),'Bearer outgoing');
   return new Promise(resolve=>{finish=resolve});
  });
  assert.equal((await view.fetch('/api/session',{headers:headers('outgoing')})).status,200);
  const save=view.fetch('/api/profile/header-layout',{method:'PUT',headers:headers('outgoing')});
  await cacheApi.clearDeviceDataCache();
  assert.equal((await view.fetch('/api/session',{headers:headers('fresh')})).status,200);
  const scope=f.host.localStorage.getItem('cmpri:data-cache:scope');
  assert.ok(scope);
  finish(new Response(null,{status:401}));
  assert.equal((await save).status,401);
  assert.equal(f.host.localStorage.getItem('cmpri:data-cache:scope'),scope);
 } finally { f.dom.window.close(); }
});
