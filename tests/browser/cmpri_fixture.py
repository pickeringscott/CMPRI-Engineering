import asyncio,json,time,os
from pathlib import Path
from urllib.parse import urlparse,parse_qs
from playwright.async_api import async_playwright,expect
BASE=os.environ.get('CMPRI_UI_BASE','http://127.0.0.1:3116'); assert urlparse(BASE).hostname in ['127.0.0.1','localhost']; OUT=Path(os.environ.get('CMPRI_UI_OUTPUT','work/cmpri-ui')); OUT.mkdir(parents=True,exist_ok=True)
ROLES=['chief_engineer','system_admin','technician','manager','assistant_manager','front_desk_manager','front_desk','housekeeping','senior_management']
GUIDE_TAB='Front Desk Troubleshooting Guides'
GUIDE_ROLES={'front_desk','front_desk_manager','assistant_manager','technician'}
GUIDE_LAYOUT={'groups':[GUIDE_TAB],'active':GUIDE_TAB,'positions':{GUIDE_TAB:0,'Daily Work':250,'Rooms & Reports':365,'Safety & Logs':505,'Account':625,'Assets & Inventory':705,'Admin':865}}
UID='00000000-0000-4000-8000-000000000001';WID='00000000-0000-4000-8000-000000000003';HOTEL='00000000-0000-4000-8000-000000000002'
CAPS=json.loads(Path(__file__).with_name('role-capabilities.json').read_text())
orders=[{'id':WID,'display_id':'4218','revision':1,'room':'204','location_id':'loc-1','issue':'Fixture drain needs repair','status':'Open','priority':'High','technician_name':'Alex Morgan','created_at':'2026-11-06T12:00:00Z','guest_name':'Current Guest','loyalty_tier':'Silver','guest_group_badge':'big-ten','incoming_reserved':True,'incoming_loyalty_tier':'Ambassador','incoming_group_badge':'flyover-studios','room_status':'Occupied','notes':'','creator_name':'Reporter','created_by':UID}]

GIF=__import__('base64').b64decode('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7')
async def reveal_dashboard_launcher(launcher):
 await launcher.wait_for(state='attached',timeout=60000)
 group=launcher.locator('xpath=ancestor::fieldset[1]')
 title=group.locator('legend')
 if await title.get_attribute('aria-expanded')!='true':
  await title.click()
 await launcher.wait_for(state='visible',timeout=60000)
 return launcher

async def open_dashboard_troubleshooting_guide(page,slug):
 launcher=await reveal_dashboard_launcher(page.locator(f'.anchored-menu [data-key="/guides/{slug}.pdf"]'))
 await launcher.click()
 return launcher, page.locator('dialog[open]:has([data-guide-pdf])')

async def install(context,role,layouts=None,notes=None,counts=None,posts=None,connected=True,user_id=UID,hotel_id=HOTEL,revisions=None):
 layouts=layouts if layouts is not None else {}; notes=notes if notes is not None else []; counts=counts if counts is not None else {}; posts=posts if posts is not None else []
 display_names=[]
 revisions=revisions if revisions is not None else {key:1 for key in ['orders','inbox','pool','rooms','feedback','session','reference']}
 sess={'access_token':'fixture-token','refresh_token':'fixture-refresh','expires_at':int(time.time())+7200,'expires_in':7200,'token_type':'bearer','user':{'id':user_id,'email':'fixture@example.invalid'}}
 await context.add_init_script('try{sessionStorage.setItem("cmpri:auth:v1",'+json.dumps(json.dumps(sess))+');}catch{}')
 async def route(r):
  u=urlparse(r.request.url);q=parse_qs(u.query);counts[u.path]=counts.get(u.path,0)+1
  if u.hostname=='api.giphy.com':
   ids=q.get('ids',['gif-fixture-1,gif-fixture-2'])[0].split(',');items=[{'id':x,'title':'Fixture GIF '+x,'images':{'fixed_width':{'url':'https://media.giphy.com/'+x+'.gif','width':'160','height':'100'},'original':{'url':'https://media.giphy.com/'+x+'.gif','width':'160','height':'100'}}} for x in ids]
   return await r.fulfill(content_type='application/json',body=json.dumps({'data':items,'pagination':{'total_count':len(items)}}))
  if u.hostname and u.hostname.endswith('.giphy.com'):return await r.fulfill(content_type='image/gif',body=GIF)
  if u.hostname=='ci-placeholder.supabase.co' and '/storage/v1/object/upload/sign/' in u.path:return await r.fulfill(content_type='application/json',body=json.dumps({'Key':u.path.split('/sign/')[1]}))
  if u.hostname not in ['127.0.0.1','localhost']:return await r.abort()
  if not u.path.startswith('/api/'):return await r.continue_()
  data={}
  if u.path=='/api/session':data={'user':{'id':user_id,'name':'Alex Morgan','role':role,'email':'fixture@example.invalid'},'hotelId':hotel_id,'landing':'/front-desk' if role=='front_desk' else '/engineering','capabilities':CAPS[role]}
  elif u.path=='/api/resource-revisions':data={'userId':user_id,'hotelId':hotel_id,'versions':revisions}
  elif u.path=='/api/profile/header-layout':
   if r.request.method=='PUT':layouts[role]=r.request.post_data_json['layout'];posts.append({'path':u.path,'body':r.request.post_data_json})
   data={'layout':layouts.get(role,{})}
  elif u.path=='/api/profile':data={'preferences':{'appearance':'dark','language':'en'},'chatgpt_connection':{'connected':connected}}
  elif u.path=='/api/work-orders':data={'work_orders':orders,'total':1,'counts':{'pending':0,'open':1,'progress':0,'priority':1,'overdue':0,'completed':0,'closed':0,'all':1}}
  elif u.path=='/api/work-orders/'+WID:data={'workOrder':orders[0]}
  elif u.path=='/api/work-orders/drafts':data={'drafts':[]}
  elif u.path=='/api/work-orders/mentions':data={'mentions':[],'directory':[],'tickets':[]}
  elif u.path.endswith('/attachments'):data={'images':[{'id':'image1','name':'Original photo.gif','type':'image/gif','uploader_name':'Reporter','uploader_role':'Front Desk','uploaded_at':'2026-11-06T12:00:00Z','url':'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'}]}
  elif u.path.endswith('/activity'):data={'events':[],'activity':[]}
  elif u.path=='/api/maintenance-reference':data={'assets':[],'technicians':[{'id':user_id,'full_name':'Alex Morgan','active':True}]}
  elif u.path=='/api/rooms':data={'locations':[{'id':'loc-1','name':'204','room_number':'204','location_type':'Guest Room'}]}
  elif u.path=='/api/assets':data={'assets':[]}
  elif u.path=='/api/pool-status':data={'closed':True,'reason':'Fixture closure','revision':1,'manual_closed':True,'hours_closed':False,'notifications':[]}
  elif u.path in ['/api/dashboard/notifications','/api/work-orders/notifications']:data={'notifications':[]}
  elif u.path=='/api/staff-notes/names':
   value=r.request.post_data_json;target=next((n for n in display_names if n['name'].lower()==value['name'].lower()),None)
   if not target:target={'id':'00000000-0000-4000-8000-000000000041','name':value['name']};display_names.append(target)
   data=target
  elif u.path=='/api/staff-notes':
   if r.request.method=='POST':
    value=r.request.post_data_json;posts.append({'path':u.path,'body':value})
    if not any(n['id']==value['requestId'] for n in notes):notes.append({'id':value['requestId'],'author_user_id':user_id,'author_name_id':display_names[0]['id'] if value.get('staffName') and display_names else None,'mentions':value.get('mentions',[]),'author_name':value.get('staffName') or 'Alex','body':value['body'],'parent_id':value.get('parentId'),'created_at':'2026-11-06T12:00:00Z','attachments':[{'id':id,'name':'Photo.png','type':'image/png','size':100,'url':'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'} for id in value.get('uploadIds',[])],'gif_ids':value.get('gifIds',[])})
    data={'id':value['requestId']}
   else:data={'notes':notes,'parents':[],'mentions':[{'id':'engineer','kind':'role','label':'Chief Engineer','userIds':[]},{'id':user_id,'kind':'person','label':'Alex Morgan','userIds':[]}]+[{'id':n['id'],'kind':'front_desk_name','label':n['name'],'userIds':[]} for n in display_names],'tickets':{},'next':None,'management':role not in ['front_desk','housekeeping','senior_management'],'frontDesk':role=='front_desk','hotelId':hotel_id,'userId':user_id,'flagCount':0,'flagWindows':[],'nextFlagChangeAt':None,'unread':0,'unreadKeys':[],'alertNow':False,'tags':[]}
  elif u.path=='/api/staff-notes/uploads':
   value=r.request.post_data_json
   data={'id':value['id'],'path':hotel_id+'/'+user_id+'/'+value['id'],'token':'fixture-token','ready':r.request.method=='PUT'}
  elif u.path=='/api/engineering/supply-use':data={'items':[],'uses':[]}
  else:data={'assets':[],'rows':[],'mentions':[],'notifications':[]}
  return await r.fulfill(content_type='application/json',body=json.dumps(data))
 await context.route('**/*',route)
 return counts,posts
