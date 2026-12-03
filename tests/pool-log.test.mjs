import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { poolLogInput, poolLogTodayDate, validLogDate, poolLocationValue, prepareMcpPoolLogInput, poolClosureReasons, poolReadings, poolReadingWarnings, mergePoolLogBody, PoolLogConflictError, poolLogStatus, poolCurrentClosureReasons, sampleLocations, sampleLocationLabel } from '../src/lib/pool-log.ts';
import { fetchAllPages } from '../src/lib/server/paginated-query.ts';
import { membershipRole } from '../src/lib/server/roles.ts';
const facilityId='00000000-0000-0000-0000-000000000001';
const input={pool_facility_id:facilityId,log_date:'2026-09-15',ph_am:7.4,sanitizer_am:4,sample_location_am:'shallow',temperature_f:84,flow_rate_gpm:60,main_drain_visible:true,filter_backwashed:false,requires_attention:false,closure_condition:false,closure_reason:'',remarks:''};
test('pool input preserves explicit false Booleans, unmeasured fields, and measured zero',()=>{
 const row=poolLogInput({...input,flow_rate_gpm:0,created_by:'spoof'});assert.equal(row.flow_rate_gpm,0);assert.equal(row.ph_pm,null);assert.equal(row.main_drain_visible,true);assert.equal(row.filter_backwashed,false);assert.equal(row.requires_attention,false);assert.equal(row.closure_condition,false);assert.equal('created_by' in row,false);
});
test('selected bromine bands are stored as labels and closure-triggering bands force a closure record',()=>{
 const row=poolLogInput({...input,sanitizer_am:null,sanitizer_band_am:'1-2',closure_reason:'Bromine level outside the safe range.'});
 assert.equal(row.sanitizer_am,null);assert.equal(row.sanitizer_band_am,'1-2');assert.equal(row.closure_condition,true);
 assert.equal(poolLocationValue(row,'sanitizer_shallow_am'),'1-2');
 assert.equal(poolLocationValue(row,'sanitizer_deep_am'),'1-2');
});
test('closure thresholds include zero and both ends of the selected pH range',()=>{
 for(const [ph,band] of [[7.0,'2-4'],[8.0,'2-4'],[7.4,'0'],[7.4,'1-2'],[7.4,'7.5-15'],[7.4,'10-20']]){
  const row=poolLogInput({...input,ph_am:ph,sanitizer_am:null,sanitizer_band_am:band,closure_reason:'Reading requires the pool to remain closed.'});
  assert.equal(row.closure_condition,true,`${ph}/${band}`);
  assert.ok(poolClosureReasons(row).length);
 }
 for(const band of ['2-4','3-6','5-10']){
  const row=poolLogInput({...input,sanitizer_am:null,sanitizer_band_am:band});
  assert.equal(row.closure_condition,false,band);
 }
 for(const ph of [7.2,7.8]){
  const row=poolLogInput({...input,ph_am:ph,sanitizer_am:null,sanitizer_band_am:'2-4'});
  assert.equal(row.closure_condition,false,String(ph));
 }
});
test('invalid bromine bands and simultaneous numeric/band entries are rejected',()=>{
 assert.throws(()=>poolLogInput({...input,sanitizer_am:null,sanitizer_band_am:'4-8'}),/valid bromine range/);
 assert.throws(()=>poolLogInput({...input,sanitizer_band_am:'1-2'}),/both a numeric bromine reading and a selected range/);
});
test('middle of pool is no longer a sample location; each period records shallow or deep',()=>{
 assert.deepEqual(sampleLocations.map(([value])=>value),['shallow','deep']);
 assert.throws(()=>poolLogInput({...input,sample_location_am:'middle'}),/shallow or deep/);
 const row=poolLogInput({...input,ph_pm:7.5,sanitizer_pm:5,sample_location_pm:'deep'});
 assert.equal(row.sample_location_am,'shallow');
 assert.equal(row.sample_location_pm,'deep');
 assert.equal(poolLogInput({...input,ph_pm:7.5,sanitizer_pm:5}).sample_location_pm,'shared');
 const historical=poolLogInput({...input,sample_location_am:'middle'},{sample_location_am:'middle'});
 assert.equal(historical.sample_location_am,'middle');
});
test('closure at pH 8.0 derives the automatic reason without a supplied reason',()=>{
 assert.ok(poolClosureReasons({...input,ph_am:8.0}).length);
 const automatic=poolLogInput({...input,ph_am:8.0});
 assert.equal(automatic.closure_condition,true);assert.match(poolCurrentClosureReasons(automatic).join(),/AM pH 8\.0/);
 const row=poolLogInput({...input,ph_am:8.0,closure_reason:'pH is above the approved operating range.'});
 assert.equal(row.closure_condition,true);
 assert.equal(row.closure_reason,'pH is above the approved operating range.');
});
test('daily checks (temperature, flow, drain, backwash) are required and chlorine/CYA are not pool readings',()=>{
 assert.throws(()=>poolLogInput({...input,main_drain_visible:null}),/daily checks.*main drain visible/i);
 assert.throws(()=>poolLogInput({...input,filter_backwashed:null}),/daily checks.*filter backwashed/i);
 assert.throws(()=>poolLogInput({...input,temperature_f:null}),/daily checks.*water temperature/i);
 assert.throws(()=>poolLogInput({...input,flow_rate_gpm:undefined}),/daily checks.*flow rate/i);
 assert.equal(poolReadings.some(([,label])=>/chlorine|cyanuric/i.test(label)),false);
 const row=poolLogInput({...input,combined_chlorine_ppm:3,cyanuric_acid_ppm:9});
 assert.equal('combined_chlorine_ppm' in row,false);
 assert.equal('cyanuric_acid_ppm' in row,false);
});
test('pH and bromine come from one sample: a partial sample is rejected',()=>{
 assert.throws(()=>poolLogInput({...input,sanitizer_am:null}),/AM sample needs its bromine/);
 assert.throws(()=>poolLogInput({...input,ph_am:null}),/AM sample needs its pH/);
});
test('main drain not visible or water above 104F closes the pool; low flow is flagged',()=>{
 assert.match(poolClosureReasons({...input,main_drain_visible:false}).join(),/Main drain is not visible/);
 assert.match(poolClosureReasons({...input,temperature_f:105}).join(),/above 104/);
 assert.equal(poolClosureReasons({...input,temperature_f:104}).length,0);
 assert.match(poolCurrentClosureReasons(poolLogInput({...input,main_drain_visible:false})).join(),/Main drain is not visible/);
 const closed=poolLogInput({...input,temperature_f:106,closure_reason:'Heater fault; pool closed.'});
 assert.equal(closed.closure_condition,true);
 assert.deepEqual(poolReadingWarnings({flow_rate_gpm:40}),['Flow rate 40 GPM is below the required 48 GPM']);
 assert.equal(poolReadingWarnings({flow_rate_gpm:48}).length,0);
 assert.equal(poolLogInput({...input,flow_rate_gpm:40}).closure_condition,false);
});
test('a later PM sample merges without erasing the saved AM sample or daily checks',()=>{
 const saved={...poolLogInput(input),id:'saved',revision:3};
 const merged=mergePoolLogBody(saved,{pool_facility_id:facilityId,log_date:input.log_date,ph_pm:7.6,sanitizer_band_pm:'3-6',sample_location:'deep'},false);
 const row=poolLogInput(merged,saved);
 assert.equal(row.ph_am,7.4);assert.equal(row.sanitizer_am,4);assert.equal(row.sample_location_am,'shallow');
 assert.equal(row.ph_pm,7.6);assert.equal(row.sanitizer_band_pm,'3-6');assert.equal(row.sample_location_pm,'deep');
 assert.equal(row.temperature_f,84);assert.equal(row.flow_rate_gpm,60);assert.equal(row.main_drain_visible,true);
 assert.equal(poolLogStatus(row).pm_sample_recorded,true);
 assert.deepEqual(poolLogStatus({ph_am:7.4,sanitizer_am:4}).daily_checks_missing,['Water temperature','Flow rate','Main drain visible','Filter backwashed']);
});
test('only System Administrators can change a saved value',()=>{
 const saved=poolLogInput(input);
 assert.throws(()=>mergePoolLogBody(saved,{...input,ph_am:7.6},false),(error)=>error instanceof PoolLogConflictError&&/AM pH \(saved as 7\.4\)/.test(error.message));
 assert.throws(()=>mergePoolLogBody(saved,{...input,temperature_f:90},false),PoolLogConflictError);
 assert.equal(mergePoolLogBody(saved,{...input,ph_am:7.6},true).ph_am,7.6);
 assert.equal(mergePoolLogBody(saved,{log_date:input.log_date,pool_facility_id:facilityId,ph_am:null},false).ph_am,7.4);
 const remarks=mergePoolLogBody({...saved,remarks:'AM ok'},{...input,remarks:'PM ok'},false);
 assert.equal(remarks.remarks,'AM ok\nPM ok');
});
for(const change of [{log_date:'2026-02-30'},{ph_am:15},{sanitizer_am:-1},{ph_am:'7.4'},{flow_rate_gpm:Infinity},{main_drain_visible:'yes'},{remarks:{}},{requires_attention:'false'}])test(`invalid pool input rejected: ${JSON.stringify(change)}`,()=>assert.throws(()=>poolLogInput({...input,...change})));
test('date validation rejects impossible and future dates while retaining leap days',()=>{
 assert.equal(validLogDate('2028-02-29','2028-02-29'),true);
 assert.equal(validLogDate('2026-02-29','2026-10-03'),false);
 assert.equal(validLogDate('2026-10-03','2026-10-03'),true);
 assert.equal(validLogDate('2026-10-04','2026-10-03'),false);
});
test('pool log dates follow the property timezone at midnight boundaries',()=>{
 assert.equal(poolLogTodayDate(new Date('2026-10-03T04:59:59.999Z')),'2026-10-02');
 assert.equal(poolLogTodayDate(new Date('2026-10-03T05:00:00.000Z')),'2026-10-03');
});
test('MCP pool save maps read date and pool name to the existing API fields',()=>{
 const facilities=[{id:facilityId,pool_name:'Indoor Pool',facility_name:'Residence Inn Indoor Pool'}];
 const payload=prepareMcpPoolLogInput({date:'2026-09-29',pool:'indoor pool',ph_am:7.4,main_drain_visible:true,filter_backwashed:false,requires_attention:false,closure_condition:false},facilities);
 assert.equal(payload.log_date,'2026-09-29');
 assert.equal(payload.pool_facility_id,facilityId);
 assert.equal(payload.requires_attention,false);
 assert.equal(payload.closure_condition,false);
 assert.equal('date' in payload,false);
 assert.equal('pool' in payload,false);
});
test('MCP pool save accepts the facility object returned by pool-log read',()=>{
 const facilities=[{id:facilityId,pool_name:'Indoor Pool'}];
 const payload=prepareMcpPoolLogInput({log_date:'2026-09-29',facility:facilities[0],main_drain_visible:true,filter_backwashed:false,requires_attention:false,closure_condition:false},facilities);
 assert.equal(payload.pool_facility_id,facilityId);
 assert.equal(payload.requires_attention,false);
 assert.equal(payload.closure_condition,false);
});
test('MCP pool save accepts omitted checks but rejects non-Boolean values',()=>{
 const facilities=[{id:facilityId,pool_name:'Indoor Pool'}];
 const payload=prepareMcpPoolLogInput({date:'2026-09-29',pool:'Indoor Pool',ph_pm:7.4,sanitizer_band_pm:'3-6'},facilities);
 assert.equal('requires_attention' in payload,false);
 assert.equal('main_drain_visible' in payload,false);
 for(const field of ['requires_attention','closure_condition','main_drain_visible','filter_backwashed']){
  assert.throws(()=>prepareMcpPoolLogInput({date:'2026-09-29',pool:'Indoor Pool',[field]:'yes'},facilities),new RegExp(`true or false for ${field.replaceAll('_',' ')}`));
 }
});
const mcpDay={date:'2026-09-29',pool:'Indoor Pool',ph_am:7.4,sanitizer_band_am:'3-6',sample_location_am:'shallow',temperature_f:84,flow_rate_gpm:60,main_drain_visible:true,filter_backwashed:false};
test('MCP pool writes need a reason when a log is marked closed',()=>{
 const facilities=[{id:facilityId,pool_name:'Indoor Pool'}];
 const payload=prepareMcpPoolLogInput({...mcpDay,closure_condition:true},facilities);
 assert.throws(()=>poolLogInput(payload),/reason whenever the pool is closed/i);
});
test('MCP pool test entry adds a remark and still needs a real sample',()=>{
 const facilities=[{id:facilityId,pool_name:'Indoor Pool'}];
 const payload=prepareMcpPoolLogInput({...mcpDay,test_entry:true},facilities);
 assert.equal(payload.remarks,'Test entry');
 assert.equal('test_entry' in payload,false);
 assert.equal(poolLogInput(payload).remarks,'Test entry');
 assert.throws(()=>poolLogInput(prepareMcpPoolLogInput({date:'2026-09-29',pool:'Indoor Pool',test_entry:true},facilities)),/Record the AM or PM water sample/);
});
test('MCP pool save still rejects an empty entry',()=>{
 const facilities=[{id:facilityId,pool_name:'Indoor Pool'}];
 const payload=prepareMcpPoolLogInput({date:'2026-09-29',pool:'Indoor Pool',temperature_f:84,flow_rate_gpm:60,main_drain_visible:true,filter_backwashed:false},facilities);
 assert.throws(()=>poolLogInput(payload),/Record the AM or PM water sample/);
});
test('MCP pool save rejects ambiguous pool names and non-ISO dates before saving',()=>{
 const facilities=[{id:facilityId,pool_name:'Indoor Pool'},{id:'00000000-0000-0000-0000-000000000002',pool_name:'Indoor Pool'}];
 assert.throws(()=>prepareMcpPoolLogInput({date:'September 29',pool:'Indoor Pool'},facilities),/YYYY-MM-DD/);
 assert.throws(()=>prepareMcpPoolLogInput({date:'2026-09-29',pool:'Indoor Pool'},facilities),/More than one active pool/);
});
const root=fileURLToPath(new URL('../src/',import.meta.url));
function fixture(config={}) {
 const calls=[],writes=[],notifications=[],pushes=[];
 const user={id:'actor'};
 const profile={id:user.id,role:config.role||'system_admin',full_name:'Scott Pickering',active:true};
 const hotelId='c81ad01a-7a9f-4880-ac1c-5e849f30bad6';
 const principal={identity:user,profile,hotelId,permissions:[],membership:{
  user_id:user.id,hotel_id:config.membershipHotel||hotelId,active:config.memberActive!==false,role:membershipRole(profile.role),
 }};
 const db={from(table){const filters=[];let changed;
  const q={like(){return q;},limit(){return q;},select(){return q;},eq(key,value){filters.push([key,value]);return q;},gte(key,value){filters.push([key,value]);return q;},lt(key,value){filters.push([key,value]);return q;},in(key,value){filters.push([key,value]);return q;},order(){return table==='pool_facilities'?Promise.resolve({data:[{id:facilityId,pool_name:'Indoor Pool'}],error:null}):q;},
   range(from,to){q.from=from;q.to=to;return q;},
   then(resolve,reject){
    if(table==='profiles')return Promise.resolve({data:config.profiles||[],error:config.profileListError?new Error('Unavailable'):null}).then(resolve,reject);
    if(table==='hotel_members'){
     const eligible=filters.find(([key])=>key==='user_id')?.[1]||[];
     const memberships=config.memberships||[];
     return Promise.resolve({data:memberships.filter(({user_id})=>eligible.includes(user_id)),error:config.membershipError?new Error('Unavailable'):null}).then(resolve,reject);
    }
    if(table==='cmpri_dashboard_notifications')return Promise.resolve({data:[{notification_key:'pool-closed:status:test:1',message:'Pool closed',target_path:'/pool'}],error:config.notificationError?new Error('Unavailable'):null}).then(resolve,reject);
    if(table==='cmpri_pool_log_history'){calls.push({table,filters});return Promise.resolve({data:config.retestsHistory||[],error:config.readingHistoryError?new Error('Unavailable'):null}).then(resolve,reject);}
    if(table==='cmpri_pool_control_history'){calls.push({table,filters});return Promise.resolve({data:config.controlHistory||[],error:config.controlHistoryError?new Error('Unavailable'):null}).then(resolve,reject);}
    if(table!=='pool_daily_logs')return Promise.resolve({data:[],error:null}).then(resolve,reject);
    calls.push({table,filters});
    if(config.historyError&&q.from>=1000)return Promise.resolve({data:null,error:new Error('Unavailable')}).then(resolve,reject);
    const all=config.history||[];
    return Promise.resolve({data:all.slice(q.from??0,(q.to??999)+1),error:null}).then(resolve,reject);
   },
   maybeSingle:async()=>{calls.push({table,filters});return table==='pool_facilities'?{data:config.noFacility?null:{id:facilityId},error:config.lookupError?{message:'Unavailable'}:null}:{data:config.existing||null,error:config.readError?{message:'Unavailable'}:null};},
   insert(row){writes.push(row);changed=row;return q;},update(row){writes.push(row);changed=row;return q;},
   upsert(rows){notifications.push(...rows);return q;},
   single:async()=>config.dbError?{data:null,error:config.dbError}:config.saveError||config.concurrent?{data:null,error:{code:config.concurrent?'PGRST116':'23505'}}:{data:{...changed,id:'saved',revision:2},error:null}};
  return q;
 }};
 function load(file){const exports={};vm.runInNewContext(ts.transpileModule(readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,process:{env:{NEXT_PUBLIC_SUPABASE_URL:'https://test.invalid',NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:'fake',SUPABASE_SERVICE_ROLE_KEY:'fake',CMPRI_PO_ENABLED:config.inventoryDisabled?'false':'true'}},
  require(name){
   if(name==='next/server')return {NextResponse:{json:(body,init={})=>({body,status:init.status??200})}};
   if(name==='@/lib/server/request-auth')return {authenticatedUser:async()=>config.unauthorized?null:{user,profile,principal,admin:db}};
   if(name==='@/lib/server/paginated-query')return {fetchAllPages};
   if(name==='@/lib/notifications/web-push')return {dispatchWebPushNotifications:async(_admin,id)=>{pushes.push(id);}};
   if(name==='server-only')return {};
   if(name==='@supabase/supabase-js')return {createClient:function(){return {auth:{getUser:function(){return {data:{user:{id:'actor'}},error:null}}}}}};
   let target=name.startsWith('@/')?path.join(root,name.slice(2)):path.resolve(path.dirname(file),name);if(!existsSync(target))target+='.ts';return load(target);
  }});return exports;
 }
 return {handlers:load(path.join(root,'app/api/pool-log/route.ts')),calls,writes,notifications,pushes,request:{nextUrl:new URL('https://test.invalid/api/pool-log?date=2026-09-15'),headers:new Headers({authorization:'Bearer fake'}),json:async()=>({...input,...config.body})}};
}
for(const config of [{unauthorized:true},{role:'Front Desk'},{role:'Housekeeping'},{memberActive:false},{membershipHotel:'another-hotel'}])test(`pool writes reject unavailable authority ${JSON.stringify(config)}`,async()=>{
 const f=fixture(config);assert.equal((await f.handlers.POST(f.request)).status,config.unauthorized?401:403);assert.equal(f.writes.length,0);
});
test('Senior Management can submit a pool log, while saved readings remain locked',async()=>{
 const read=fixture({role:'Senior Management'});
 const response=await read.handlers.GET(read.request);
 assert.equal(response.status,200);
 assert.equal(response.body.can_edit,true);
 assert.equal(response.body.can_edit_saved,false);
 assert.equal((await read.handlers.POST(read.request)).status,200);
 const locked=fixture({role:'Senior Management',existing:{...poolLogInput(input),id:'saved',revision:1},body:{ph_am:7.8,edit_mode:'replace',expected_revision:1}});
 assert.equal((await locked.handlers.POST(locked.request)).status,403);
 assert.equal(locked.writes.length,0);
});
test('pool save uses authenticated actor and profile initials, never submitted attribution',async()=>{
 const f=fixture({body:{created_by:'spoof',updated_by:'spoof',completed_by_initials:'XX'}});assert.equal((await f.handlers.POST(f.request)).status,200);assert.equal(f.writes[0].created_by,'actor');assert.equal(f.writes[0].updated_by,'actor');assert.equal(f.writes[0].completed_by_initials,'SP');
 assert.ok(f.calls.every(c=>c.filters.some(([key,value])=>key==='hotel_id'&&value==='c81ad01a-7a9f-4880-ac1c-5e849f30bad6')));
});
test('pool API persists selected bromine ranges and forces closure for unsafe readings',async()=>{
 const f=fixture({body:{ph_am:7.4,sanitizer_am:null,sanitizer_band_am:'10-20',sample_location_am:'deep',closure_condition:false,closure_reason:'Bromine level is outside the approved range.'}});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);
 assert.equal(f.writes[0].sanitizer_band_am,'10-20');
 assert.equal(f.writes[0].sample_location_am,'deep');
 assert.equal(result.body.closure_required,true);
 assert.match(result.body.closure_reasons.join(),/AM bromine/);
 assert.equal(f.writes[0].closure_condition,true);
});
test('pool route preserves existing phone recipients while the database owns in-app notification writes',async()=>{
 const profiles=[
  {id:'housekeeping',role:'Housekeeping',active:true},
  {id:'front-desk',role:'Front Desk',active:true},
  {id:'front-desk-manager',role:'Front Desk Manager',active:true},
  {id:'assistant-manager',role:'Assistant General Manager',active:true},
  {id:'general-manager',role:'General Manager',active:true},
  {id:'technician',role:'Maintenance Technician',active:true},
  {id:'chief-engineer',role:'Chief Engineer',active:true},
  {id:'system-admin',role:'System Administrator',active:true},
  {id:'inactive-chief',role:'Chief Engineer',active:false},
 ];
 const memberships=profiles.filter(({active})=>active).map(({id})=>({user_id:id}));
 const f=fixture({profiles:profiles.filter(({active})=>active),memberships,body:{temperature_f:105,closure_reason:'Water temperature exceeded the operating limit.'}});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);
 assert.equal(result.body.notifications_recorded,true);
 assert.deepEqual(f.pushes.sort(),[
  'assistant-manager','chief-engineer','front-desk','front-desk-manager','general-manager','housekeeping','system-admin','technician',
 ]);
 assert.equal(f.notifications.length,0);
});
test('an already-closed pool log does not create duplicate closure notifications',async()=>{
 const closed=poolLogInput({...input,temperature_f:105,closure_reason:'Water temperature exceeded the operating limit.'});
 const f=fixture({existing:{...closed,id:'saved',revision:2},body:closed});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);
 assert.equal(result.body.unchanged,true);
 assert.equal(f.notifications.length,0);
});
test('pool history returns every saved entry across database pages',async()=>{
 const history=Array.from({length:1001},(_,index)=>({id:`log-${index}`,log_date:'2026-09-15'}));
 const f=fixture({history});
 f.request.nextUrl=new URL(`https://test.invalid/api/pool-log?history=1&facility=${facilityId}`);
 const result=await f.handlers.GET(f.request);
 assert.equal(result.status,200);
 assert.equal(result.body.history.length,1001);
 assert.equal(result.body.history[1000].id,'log-1000');
 assert.ok(f.calls.filter((call)=>call.table==='pool_daily_logs').every((call)=>
  call.filters.some(([key,value])=>key==='hotel_id'&&value==='c81ad01a-7a9f-4880-ac1c-5e849f30bad6')
  &&call.filters.some(([key,value])=>key==='pool_facility_id'&&value===facilityId)));
});
test('pool history surfaces later-page errors instead of returning a partial log',async()=>{
 const history=Array.from({length:1001},(_,index)=>({id:`log-${index}`,log_date:'2026-09-15'}));
 const f=fixture({history,historyError:true});
 f.request.nextUrl=new URL(`https://test.invalid/api/pool-log?history=1&facility=${facilityId}`);
 const result=await f.handlers.GET(f.request);
 assert.equal(result.status,503);
 assert.equal(result.body.history,undefined);
});
for(const config of [{noFacility:true},{lookupError:true},{readError:true},{existing:{id:'saved',revision:2},body:{edit_mode:'replace',expected_revision:1}}])test(`unsafe pool save rejected ${JSON.stringify(config)}`,async()=>{
 const f=fixture(config);assert.ok((await f.handlers.POST(f.request)).status>=400);assert.equal(f.writes.length,0);
});
test('a stale revision on a new pool log still saves the readings',async()=>{
 const f=fixture({body:{expected_revision:2}});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);
 assert.equal(f.writes.length,1);
});
test('pool edit checks revision and preserves original creator',async()=>{
 const f=fixture({existing:{id:'saved',revision:2},body:{expected_revision:2,created_by:'spoof'}});assert.equal((await f.handlers.POST(f.request)).status,200);assert.equal(f.writes[0].created_by,undefined);
});
test('an engineer adds the PM sample by voice without erasing the saved AM sample',async()=>{
 const f=fixture({role:'Engineer',existing:{...poolLogInput(input),id:'saved',revision:2,completed_by_initials:'JD'}});
 f.request.json=async()=>({pool_facility_id:facilityId,log_date:input.log_date,ph_pm:7.6,sanitizer_band_pm:'3-6',sample_location_pm:'deep',remarks:''});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);
 assert.equal(f.writes.length,1);
 assert.equal(f.writes[0].ph_am,7.4);assert.equal(f.writes[0].sanitizer_am,4);assert.equal(f.writes[0].sample_location_am,'shallow');
 assert.equal(f.writes[0].ph_pm,7.6);assert.equal(f.writes[0].sample_location_pm,'deep');
 assert.equal(f.writes[0].temperature_f,84);
 assert.equal(f.writes[0].completed_by_initials,'JD / SP');
 assert.equal(result.body.status.pm_sample_recorded,true);
});
test('an engineer cannot change a saved value; nothing is written',async()=>{
 const f=fixture({role:'Engineer',existing:{...poolLogInput(input),id:'saved',revision:2,completed_by_initials:'JD'},body:{ph_am:7.6}});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,403);
 assert.match(result.body.error,/only a System Administrator/);
 assert.equal(f.writes.length,0);
});
test('resending the saved readings is reported as unchanged',async()=>{
 const f=fixture({role:'Engineer',existing:{...poolLogInput(input),id:'saved',revision:2,completed_by_initials:'JD'}});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);
 assert.equal(result.body.unchanged,true);
 assert.equal(f.writes.length,0);
});
test('a System Administrator correction on the web page replaces the saved log',async()=>{
 const f=fixture({existing:{...poolLogInput(input),id:'saved',revision:2,completed_by_initials:'JD'},body:{edit_mode:'replace',expected_revision:2,ph_am:7.6}});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);
 assert.equal(f.writes[0].ph_am,7.6);
});
test('engineers can still create a new pool log',async()=>{
 const f=fixture({role:'Engineer'});
 assert.equal((await f.handlers.POST(f.request)).status,200);
 assert.equal(f.writes.length,1);
});
test('pool log read identifies System Administrator saved-log edit access',async()=>{
 const admin=fixture({role:'System Administrator'});
 const operator=fixture({role:'Engineer'});
 assert.equal((await admin.handlers.GET(admin.request)).body.can_edit_saved,true);
 assert.equal((await operator.handlers.GET(operator.request)).body.can_edit_saved,false);
});
for(const role of ['General Manager','manager','Assistant General Manager','assistant_manager'])test(role+' can create and correct saved pool logs with revision protection',async()=>{
 const manager=fixture({role});
 assert.equal((await manager.handlers.GET(manager.request)).status,200);
 assert.equal((await manager.handlers.GET(manager.request)).body.can_edit,true);
 assert.equal((await manager.handlers.GET(manager.request)).body.can_edit_saved,true);
 assert.equal((await manager.handlers.POST(manager.request)).status,200);
 assert.equal(manager.writes.length,1);
 const existing={...poolLogInput(input),id:'saved',revision:2,completed_by_initials:'JD'};
 const correction=fixture({role,existing,body:{edit_mode:'replace',expected_revision:2,ph_am:7.6}});
 assert.equal((await correction.handlers.POST(correction.request)).status,200);
 assert.equal(correction.writes[0].ph_am,7.6);
 const stale=fixture({role,existing,body:{edit_mode:'replace',expected_revision:1,ph_am:7.6}});
 assert.equal((await stale.handlers.POST(stale.request)).status,409);
 assert.equal(stale.writes.length,0);

});
for(const config of [{saveError:true},{concurrent:true,existing:{id:'saved',revision:2},body:{expected_revision:2}}])test('conflicting pool saves report a conflict',async()=>{
 const f=fixture(config);assert.equal((await f.handlers.POST(f.request)).status,409);
});
test('housekeeping cannot access pool logs (dashboard access required)',async()=>{
 const f=fixture({role:'Housekeeping'});const result=await f.handlers.GET(f.request);assert.equal(result.status,403);assert.equal(f.writes.length,0);
});
test('pool API rejects future dates before reading or writing a daily log',async()=>{
 const f=fixture();
 f.request.nextUrl=new URL('https://test.invalid/api/pool-log?date=9999-12-31');
 const read=await f.handlers.GET(f.request);
 assert.equal(read.status,400);
 assert.equal(f.calls.filter(call=>call.table==='pool_daily_logs').length,0);
 f.request.json=async()=>({...input,log_date:'9999-12-31'});
 const write=await f.handlers.POST(f.request);
 assert.equal(write.status,400);
 assert.equal(f.calls.filter(call=>call.table==='pool_daily_logs').length,0);
 assert.equal(f.writes.length,0);
});
test('pool API requires daily checks and automatically records a chemical closure reason',async()=>{
 for(const body of [{main_drain_visible:null},{filter_backwashed:null}]){
  const f=fixture({body});
  const result=await f.handlers.POST(f.request);
  assert.equal(result.status,400);
  assert.equal(f.writes.length,0);
 }
 const f=fixture({body:{ph_am:8.0}});const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);assert.equal(f.writes[0].closure_condition,true);assert.match(result.body.closure_reasons.join(),/AM pH 8\.0/);
});
test('pool-log UI flags closures, requires daily checks, and has no sample-location dropdown',()=>{
 const page=readFileSync(new URL('../src/app/engineering/pool-log/page.tsx',import.meta.url),'utf8');
 assert.match(page,/View entire pool log/);
 assert.doesNotMatch(page,/Middle of pool/);
 assert.doesNotMatch(page,/pool-sample_location_|sampleLocations\.map|Sample taken at \(required|where the sample was taken/);
 assert.match(page,/one shared water sample/);
 assert.match(page,/The pool must be closed/);
 assert.match(page,/Still needed before saving/);
 assert.match(page,/Daily checks/);
 assert.match(page,/automatically/i);
 assert.match(page,/type="date" max=\{poolLogTodayDate\(\)\}/);
 assert.doesNotMatch(page,/Combined chlorine|Cyanuric acid/i);
});
test('daily pool form has exactly one pH and sanitizer result for AM and PM',()=>{
 const row=poolLogInput({...input,ph_pm:7.5,sanitizer_pm:5,sample_location_pm:'shallow',ph_shallow_am:8,ph_deep_am:9});
 assert.equal(row.ph_am,7.4);assert.equal(row.ph_pm,7.5);assert.equal(row.sanitizer_am,4);assert.equal(row.sanitizer_pm,5);assert.equal('ph_shallow_am' in row,false);assert.equal('ph_deep_am' in row,false);
});

test('one sample is recorded for both shallow and deep while historical values remain',()=>{
 const row=poolLogInput({...input,ph_pm:7.5,sanitizer_pm:5,sample_location_pm:'deep'});
 assert.equal(poolLocationValue(row,'ph_shallow_am'),7.4);
 assert.equal(poolLocationValue(row,'ph_deep_am'),7.4);
 assert.equal(poolLocationValue(row,'sanitizer_shallow_pm'),5);
 assert.equal(poolLocationValue(row,'sanitizer_deep_pm'),5);
 assert.equal(poolLocationValue(row,'ph_middle_am'),null);
 assert.equal(poolLocationValue({...row,ph_deep_am:7.2},'ph_deep_am'),7.2);
});
test('a reading defaults to shared without inventing a collection location',()=>{
 for(const value of [undefined,null,'','shared']) {
 const row=poolLogInput({...input,sample_location_am:value});
 assert.equal(row.sample_location_am,'shared');
 assert.equal(poolLocationValue(row,'ph_shallow_am'),7.4);
 assert.equal(poolLocationValue(row,'ph_deep_am'),7.4);
 assert.equal(poolLocationValue(row,'ph_middle_am'),null);
 }
 assert.equal(sampleLocationLabel('shared'),'Shared sample (location unspecified)');
 assert.throws(()=>poolLogInput({...input,sample_location_am:'both'}),/Invalid AM sample attribution/);
});
test('database failures are reported instead of a generic conflict',async()=>{
 const missing=fixture({dbError:{code:'PGRST204',message:"Could not find the 'closure_reason' column in the schema cache"}});
 const missingResult=await missing.handlers.POST(missing.request);
 assert.equal(missingResult.status,503);
 assert.match(missingResult.body.error,/missing the latest pool-log update/);
 const rejected=fixture({dbError:{code:'P0001',message:'Only a System Administrator can change saved pool-log values'}});
 const rejectedResult=await rejected.handlers.POST(rejected.request);
 assert.equal(rejectedResult.status,400);
 assert.match(rejectedResult.body.error,/Only a System Administrator/);
 const unknown=fixture({dbError:{code:'XX000',message:'boom'}});
 assert.equal((await unknown.handlers.POST(unknown.request)).status,500);
});

test('MCP PM shared sample clears current automatic closure without rewriting AM',async()=>{
 const existing={...poolLogInput({...input,ph_am:7.6,sanitizer_am:null,sanitizer_band_am:'0',flow_rate_gpm:55,closure_reason:'AM bromine zero; pool closed.'}),id:'saved',revision:4};
 const payload=prepareMcpPoolLogInput({date:input.log_date,pool:'Indoor Pool',ph_pm:7.4,sanitizer_band_pm:'3-6'},[{id:facilityId,pool_name:'Indoor Pool'}]);
 const f=fixture({existing,role:'engineer'});
 f.request.json=async()=>payload;
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);
 const row=f.writes[0];
 assert.equal(row.ph_am,7.6);assert.equal(row.sanitizer_band_am,'0');
 assert.equal(row.sample_location_am,'shallow');assert.equal(row.sample_location_pm,'shared');
 assert.equal(row.ph_pm,7.4);assert.equal(row.sanitizer_band_pm,'3-6');assert.equal(row.sanitizer_pm,null);
 assert.equal(row.flow_rate_gpm,55);assert.equal(row.temperature_f,84);assert.equal(row.filter_backwashed,false);
 assert.equal(row.closure_condition,false);assert.equal(result.body.closure_reasons.length,0);assert.match(result.body.status.historical_closure_reasons.join(),/AM bromine/);
 assert.equal(f.notifications.length,0);
});

test('legacy unknown and attributed samples remain unchanged when adding a shared PM sample',()=>{
 for(const location of [null,'shallow','deep','middle']) {
 const existing={...input,sample_location_am:location,ph_shallow_am:7.2,ph_deep_am:7.6};
 const row=poolLogInput(mergePoolLogBody(existing,{log_date:input.log_date,pool_facility_id:facilityId,ph_pm:7.4,sanitizer_band_pm:'3-6'},false),existing);
 assert.equal(row.sample_location_am,location);assert.equal(row.sample_location_pm,'shared');
 assert.equal(poolLocationValue(existing,'ph_shallow_am'),7.2);assert.equal(poolLocationValue(existing,'ph_deep_am'),7.6);
 }
 assert.equal(poolLocationValue({ph_am:7.4,sanitizer_am:4},'ph_deep_am'),null);
});

test('pool UI completeness requires a paired sample and daily checks, without collection location',()=>{
 const source=readFileSync(new URL('../src/app/engineering/pool-log/page.tsx',import.meta.url),'utf8').replace(/\r\n/g,'\n');
 const start=source.indexOf('function missingFields(');
 const end=source.indexOf('\n}\n',start)+2;
 const code=ts.transpile(source.slice(start,end),{target:ts.ScriptTarget.ES2022});
 const missing=vm.runInNewContext(`${code}; missingFields`,{periods:['am','pm'],dailyPoolChecks:[['temperature_f','Temperature'],['flow_rate_gpm','Flow'],['main_drain_visible','Drain'],['filter_backwashed','Backwash']],filled:value=>value!=null&&value!==''});
 const form={...input,sample_location_am:'',sanitizer_band_am:'3-6'};
 assert.equal(missing(form,false).length,0);
 assert.match(JSON.stringify(missing({...form,sanitizer_band_am:''},false)),/AM bromine/);
 assert.match(JSON.stringify(missing({...form,flow_rate_gpm:''},false)),/daily check/);
});

const retestId='00000000-0000-0000-0000-000000000010';
const passingRetest={id:retestId,ph:7.4,sanitizer_band:'3-6'};
const closedAutomatic=()=>poolLogInput({...input,sanitizer_am:null,sanitizer_band_am:'0',closure_reason:'AM bromine zero; pool closed.'});
const updatePool=(saved,body,admin=false)=>poolLogInput(mergePoolLogBody(saved,{log_date:input.log_date,pool_facility_id:facilityId,...body},admin),saved);
test('any existing pool operator can submit a retest that clears a reading closure',async()=>{
 for(const role of ['engineer','Chief Engineer','Maintenance Technician','Front Desk Manager','General Manager','Assistant General Manager','system_admin']) {
  const saved={...closedAutomatic(),id:'saved',revision:2};const f=fixture({existing:saved,role});
  f.request.json=async()=>({log_date:input.log_date,pool_facility_id:facilityId,retest:passingRetest,expected_revision:2});
  const result=await f.handlers.POST(f.request);assert.equal(result.status,200,role);
  assert.equal(result.body.closure_required,false,role);assert.equal(f.writes[0].sanitizer_band_am,'0');
  assert.equal(f.writes[0].closure_reason,saved.closure_reason);assert.equal(f.writes[0].latest_test.period,'retest');
 }
});
test('remarks, duplicate submissions and administrator corrections cannot reopen',()=>{
 const saved=closedAutomatic();
 assert.equal(updatePool(saved,{remarks:'Retest planned'}).closure_condition,true);
 assert.equal(updatePool(saved,{ph_am:7.4,sanitizer_band_am:'3-6'},true).closure_condition,true);
 const open=updatePool(saved,{retest:passingRetest});
 const manual={...open,manual_closure:true,closure_condition:true};
 assert.equal(updatePool(manual,{retest:passingRetest}).closure_condition,true);
 assert.throws(()=>updatePool(open,{retest:{...passingRetest,ph:7.6}}),/different readings/);
});
test('later failed retest closes again without replacing original readings or reasons',()=>{
 const saved=updatePool(closedAutomatic(),{retest:passingRetest});
 const failed=updatePool(saved,{retest:{id:'00000000-0000-0000-0000-000000000011',ph:8,sanitizer_band:'3-6'},closure_reason:'Later retest pH high.'});
 assert.equal(failed.closure_condition,true);assert.equal(failed.ph_am,7.4);assert.equal(failed.sanitizer_band_am,'0');
 assert.match(failed.closure_reason,/AM bromine zero; pool closed\./);
 assert.match(failed.closure_reason,/Later retest pH high\./);
 assert.match(poolCurrentClosureReasons(failed).join(),/RETEST pH 8/);
});
test('manual and unclassified legacy holds remain closed after passing retests',()=>{
 for(const manual_closure of [true,null,undefined]) {
  const saved={...closedAutomatic(),manual_closure};const row=updatePool(saved,{retest:passingRetest});
  assert.equal(row.closure_condition,true);assert.equal(row.manual_closure,manual_closure===true?true:null);
 }
 assert.throws(()=>updatePool({...closedAutomatic(),manual_closure:true},{manual_closure:false,retest:passingRetest}),PoolLogConflictError);
});
test('partial, invalid and stale retests never write',async()=>{
 for(const retest of [{id:retestId,ph:7.4},{id:retestId,sanitizer_band:'3-6'},{...passingRetest,ph:99},{...passingRetest,sanitizer_band:'invalid'},{...passingRetest,id:'bad'}]) assert.throws(()=>updatePool(closedAutomatic(),{retest}));
 const f=fixture({existing:{...closedAutomatic(),id:'saved',revision:3}});
 f.request.json=async()=>({log_date:input.log_date,pool_facility_id:facilityId,retest:passingRetest,expected_revision:2});
 assert.equal((await f.handlers.POST(f.request)).status,409);assert.equal(f.writes.length,0);
});
test('daily failed checks keep closure; low flow keeps its existing warning-only behavior',()=>{
 for(const checks of [{main_drain_visible:false},{temperature_f:105}]) assert.equal(updatePool({...closedAutomatic(),...checks},{retest:passingRetest}).closure_condition,true);
 const row=updatePool({...closedAutomatic(),flow_rate_gpm:40},{retest:passingRetest});
 assert.equal(row.closure_condition,false);assert.equal(poolReadingWarnings(row).length,1);
});
test('a historical AM backfill cannot displace PM or a later retest',()=>{
 const saved=poolLogInput({...input,ph_am:null,sanitizer_am:null,ph_pm:8,sanitizer_band_pm:'3-6',closure_reason:'PM pH high'});
 const row=updatePool(saved,{ph_am:7.4,sanitizer_band_am:'3-6'});
 assert.equal(row.latest_test.period,'pm');assert.equal(row.closure_condition,true);
});
test('correction of the current sample can close but cannot reopen, and client snapshots cannot forge passing evidence',()=>{
 const saved=poolLogInput(input);
 const closed=updatePool(saved,{ph_am:8,closure_reason:'Corrected reading high'},true);
 assert.equal(closed.closure_condition,true);
 const corrected=updatePool(closed,{ph_am:7.4},true);assert.equal(corrected.closure_condition,true);
 const forged=updatePool(closed,{latest_test:{period:'pm',ph:7.4,sanitizer_band:'3-6'},closure_condition:false},true);
 assert.equal(forged.closure_condition,true);
});
test('GET returns distinct recorded retests without writes or turning audit edits into tests',async()=>{
 const open=updatePool(closedAutomatic(),{retest:passingRetest});
 const snapshot={...open,revision:2};
 const f=fixture({existing:{...open,id:'saved',revision:3},retestsHistory:[
  {snapshot:{...snapshot,revision:3,remarks:'Unrelated edit'},actor_id:'later-actor',recorded_at:'2026-10-12T20:01:00Z'},
  {snapshot,actor_id:'actor',recorded_at:'2026-10-12T20:00:00Z'},
 ]});
 const result=await f.handlers.GET(f.request);assert.equal(result.status,200);
 assert.equal(result.body.retests.length,1);assert.equal(result.body.retests[0].recorded_at,'2026-10-12T20:00:00Z');
 assert.equal(result.body.status.closure_required,false);assert.equal(f.writes.length,0);
});
test('GET returns dated, facility-scoped reading history and manual actions with actor attribution',async()=>{
 const f=fixture({existing:{id:'saved',revision:2,updated_at:'2026-09-15T16:00:00Z'},
  retestsHistory:[{id:'reading',actor_id:'actor',recorded_at:'2026-09-15T15:00:00Z',snapshot:{revision:1,ph_am:7.4,remarks:'Pool checked'}}],
  controlHistory:[{id:'closure',actor_id:'actor',recorded_at:'2026-09-15T16:00:00Z',action:'close',request:{reason:'Equipment repair'}},
   {id:'outside-day',actor_id:'actor',recorded_at:'2026-09-16T05:00:00Z',action:'open',request:{}}],
  profiles:[{id:'actor',full_name:'Scott Pickering'}]});
 const result=await f.handlers.GET(f.request);
 assert.equal(result.status,200);assert.equal(result.body.daily_entries.length,2);
 assert.equal(result.body.daily_entries[0].snapshot.remarks,'Pool checked');
 assert.equal(result.body.daily_entries[0].actor_name,'Scott Pickering');
 assert.equal(result.body.daily_entries[1].kind,'close');assert.equal(result.body.daily_entries[1].reason,'Equipment repair');
 const controls=f.calls.find(c=>c.table==='cmpri_pool_control_history');
 assert.ok(controls.filters.some(([key,value])=>key==='hotel_id'&&value==='c81ad01a-7a9f-4880-ac1c-5e849f30bad6'));
 assert.ok(controls.filters.some(([key,value])=>key==='facility_id'&&value===facilityId));
 assert.equal(f.writes.length,0);
});
test('GET allows safe readings while reporting unavailable activity, without claiming it is empty',async()=>{
 const f=fixture({controlHistoryError:true});const result=await f.handlers.GET(f.request);
 assert.equal(result.status,200);assert.equal(result.body.daily_entries,null);assert.match(result.body.daily_entries_error,/activity could not be loaded/);
});
test('editor GET returns a usable saved day and role flags without waiting for the audit',async()=>{
 for(const [role,canEditSaved] of [['system_admin',true],['technician',false]]) {
  const f=fixture({role,existing:{id:'saved',revision:2,retest_submission:{id:'retest'}},readingHistoryError:true,controlHistoryError:true});
  f.request.nextUrl.searchParams.set('view','editor');
  const result=await f.handlers.GET(f.request);
  assert.equal(result.status,200);
  assert.equal(result.body.facility.id,facilityId);
  assert.equal(result.body.log.revision,2);
  assert.equal(result.body.can_edit,true);
  assert.equal(result.body.can_edit_saved,canEditSaved);
  assert.equal('daily_entries' in result.body,false);
  assert.ok(f.calls.every(call=>call.table==='pool_daily_logs'));
  assert.equal(f.writes.length,0);
 }
 const unauthorized=fixture({role:'Front Desk'});
 unauthorized.request.nextUrl.searchParams.set('view','editor');
 assert.equal((await unauthorized.handlers.GET(unauthorized.request)).status,403);
 assert.equal(unauthorized.calls.length,0);
});
test('GET does not hide missing retest audit history',async()=>{
 const f=fixture({existing:{id:'saved',retest_submission:{id:'retest'}},readingHistoryError:true});
 const result=await f.handlers.GET(f.request);
 assert.equal(result.status,503);assert.match(result.body.error,/retest history could not be loaded/);
});
test('existing pool operators can add an independent hold but cannot silently clear it',()=>{
 const saved=poolLogInput(input);
 const held=updatePool(saved,{manual_closure:true,closure_reason:'Equipment repair pending'});
 assert.equal(held.manual_closure,true);assert.equal(held.closure_condition,true);
 assert.throws(()=>updatePool(held,{manual_closure:false}),PoolLogConflictError);
 const legacyCaller=updatePool(saved,{closure_condition:true,closure_reason:'Equipment repair pending'});
 assert.equal(legacyCaller.manual_closure,true);assert.equal(legacyCaller.closure_condition,true);
});

const chemicalUse={id:'00000000-0000-4000-8000-000000000010',item:'00000000-0000-4000-8000-000000000011',quantity:2,unit:'OZ'};
test('pool chemical usage is part of the same pool log write, with authenticated attribution',async()=>{
 const f=fixture({body:{chemical_uses:[{...chemicalUse,actor:'spoof'}]}});
 assert.equal((await f.handlers.POST(f.request)).status,200);
 assert.equal(f.writes.length,1);assert.equal(f.writes[0].chemical_uses.length,1);
 assert.equal(f.writes[0].chemical_uses[0].id,chemicalUse.id);
 assert.equal('actor' in f.writes[0].chemical_uses[0],false);assert.equal(f.writes[0].updated_by,'actor');
});
test('chemical writes reject disabled inventory, invalid quantities and duplicate operation IDs',async()=>{
 for(const config of [{inventoryDisabled:true,body:{chemical_uses:[chemicalUse]}},{body:{chemical_uses:[{...chemicalUse,quantity:0}]}},{body:{chemical_uses:[chemicalUse,chemicalUse]}}]) {
  const f=fixture(config);assert.ok([400,409].includes((await f.handlers.POST(f.request)).status));assert.equal(f.writes.length,0);
 }
});
test('lost-response chemical retry confirms existing saved log before stale replace revision checks',async()=>{
 const existing={...poolLogInput(input),id:'saved',revision:3,chemical_uses:[{...chemicalUse,actor:'actor'}]};
 const f=fixture({existing,body:{chemical_uses:[chemicalUse],edit_mode:'replace',expected_revision:2}});
 const result=await f.handlers.POST(f.request);assert.equal(result.status,200);assert.equal(result.body.unchanged,true);assert.equal(f.writes.length,0);
 const conflicting=fixture({existing,body:{chemical_uses:[{...chemicalUse,quantity:3}]}});
 assert.equal((await conflicting.handlers.POST(conflicting.request)).status,409);assert.equal(conflicting.writes.length,0);
});

test('an exact lost-response retest is acknowledged before its now-stale revision without another write or push', async () => {
 const saved={...updatePool(closedAutomatic(),{retest:passingRetest,remarks:'Retest clear'}),id:'saved',revision:3};
 const f=fixture({existing:saved,role:'Engineer'});
 f.request.json=async()=>({log_date:input.log_date,pool_facility_id:facilityId,retest:passingRetest,remarks:saved.remarks,expected_revision:2});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);assert.equal(result.body.unchanged,true);assert.equal(f.writes.length,0);assert.equal(f.pushes.length,0);
});
test('a stale retest retry cannot add different notes or hide a different test behind the previous submission id', async () => {
 const saved={...updatePool(closedAutomatic(),{retest:passingRetest,remarks:'First test note'}),id:'saved',revision:3};
 for(const extra of [{remarks:'First test note\nAnother note'},{retest:{...passingRetest,id:'00000000-0000-0000-0000-000000000099'}},{retest:{...passingRetest,ph:7.6}}]) {
  const f=fixture({existing:saved,role:'Engineer'});
  f.request.json=async()=>({log_date:input.log_date,pool_facility_id:facilityId,retest:passingRetest,remarks:saved.remarks,expected_revision:2,...extra});
  assert.ok((await f.handlers.POST(f.request)).status>=400);assert.equal(f.writes.length,0);
 }
});
test('separate tests retain identical note text as separate audit additions', async () => {
 const saved={...updatePool(closedAutomatic(),{retest:passingRetest,remarks:'Checked walkways'}),id:'saved',revision:3};
 const f=fixture({existing:saved,role:'Engineer'});
 f.request.json=async()=>({log_date:input.log_date,pool_facility_id:facilityId,retest:{...passingRetest,id:'00000000-0000-0000-0000-000000000099'},remarks:`${saved.remarks}\nChecked walkways`,expected_revision:3});
 const result=await f.handlers.POST(f.request);
 assert.equal(result.status,200);assert.equal(f.writes.length,1);assert.equal(f.writes[0].remarks,'Checked walkways\nChecked walkways');
});
test('close-save refuses stale web readings even when the operator may correct saved readings', async () => {
 const existing={...poolLogInput({...input,ph_am:7.8}),id:'saved',revision:3};
 for(const role of ['system_admin','manager','assistant_manager']) {
  const f=fixture({role,existing,body:{ph_am:7.4,expected_revision:2}});
  const result=await f.handlers.POST(f.request);
  assert.equal(result.status,409,role);assert.equal(f.writes.length,0,role);
 }
});
test('normal close-save lost acknowledgments are unchanged while unversioned callers retain their existing behavior', async () => {
 const existing={...poolLogInput(input),id:'saved',revision:3};
 const retry=fixture({existing,body:{expected_revision:2}});
 const result=await retry.handlers.POST(retry.request);
 assert.equal(result.status,200);assert.equal(result.body.unchanged,true);assert.equal(retry.writes.length,0);
 const unversioned=fixture({existing,body:{ph_am:7.8}});
 assert.equal((await unversioned.handlers.POST(unversioned.request)).status,200);assert.equal(unversioned.writes[0].ph_am,7.8);
});
