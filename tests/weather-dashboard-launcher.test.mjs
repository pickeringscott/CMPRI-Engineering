import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {loadTs} from './helpers/load-ts.mjs';
import React, {act} from 'react';
import * as jsx from 'react/jsx-runtime';
import {JSDOM} from 'jsdom';
import * as animationObservation from '../src/lib/weather/animation-observation.js';

const source=readFileSync(new URL('../src/app/engineering/page.tsx',import.meta.url),'utf8');
const file=ts.createSourceFile('page.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
function declaration(name) {
  let found;
  function visit(node) {
    if(ts.isVariableDeclaration(node)&&node.name.getText(file)===name)found=node.initializer;
    if(!found)ts.forEachChild(node,visit);
  }
  visit(file);
  assert.ok(found,`Missing dashboard declaration: ${name}`);
  return found;
}
const roles=loadTs('src/lib/server/roles.ts');
const menu=loadTs('src/lib/dashboard/menu-groups.ts',{'../server/roles':roles});
const {canOpenWeather}=loadTs('src/lib/dashboard/menu-access.ts');
const path=vm.runInNewContext(declaration('WEATHER_PREVIEW_PATH').getText(file),{WEATHER_MENU_PATH:menu.WEATHER_MENU_PATH});
const weather=declaration('launchers').elements.find(item=>item.getText(file).includes('label: "Weather"'));
assert.ok(weather,'Missing native Weather launcher');
function launcher(flag,role) {
  return vm.runInNewContext('('+weather.getText(file)+')',{
    WEATHER_PREVIEW_PATH:path,
    process:{env:{NEXT_PUBLIC_CMPRI_WEATHER_PREVIEW:flag}},
    session:{user:{role}},
    canOpenWeather,
  });
}

test('the compiled Weather launcher is enabled in production, previews and local builds',()=>{
  for(const [VERCEL_ENV,NODE_ENV,expected] of [
    ['preview','production','1'],['production','production','1'],
    ['development','development','1'],[undefined,'development','1'],
    [undefined,'production','1'],['development','production','1'],
  ]) {
    const config=loadTs('next.config.ts',{}, {process:{env:{VERCEL_ENV,NODE_ENV}}}).default;
    assert.equal(config.env.NEXT_PUBLIC_CMPRI_WEATHER_PREVIEW,expected,`${VERCEL_ENV}/${NODE_ENV}`);
    assert.equal(config.env.NEXT_PUBLIC_CMPRI_PREVIEW,VERCEL_ENV==='preview'?'1':'0');
  }
});

test('the Weather document advertises the same release as the dashboard build',async()=>{
  for (const [env, release] of [
    [{VERCEL_DEPLOYMENT_ID:'dpl_A',VERCEL_GIT_COMMIT_SHA:'commit-a'},'dpl_A'],
    [{VERCEL_GIT_COMMIT_SHA:'commit-a'},'commit-a'],
    [{},''],
  ]) {
    const config=loadTs('next.config.ts',{}, {process:{env}}).default;
    assert.equal(config.env.NEXT_PUBLIC_CMPRI_WEATHER_RELEASE,release);
    const headers=(await config.headers()).find(rule=>rule.source===path)?.headers;
    assert.equal(headers?.find(header=>header.key==='X-CMPRI-Weather-Release')?.value,release||undefined);
  }
});

test('all signed-in staff roles get the same Weather launcher in Safety & Logs',()=>{
  for(const flag of ['0',undefined])assert.equal(launcher(flag,'chief_engineer'),false);
  assert.equal(launcher('1','unknown'),false);
  for(const role of ['chief_engineer','engineer','senior_management','system_admin','manager',
    'assistant_manager','front_desk_manager','technician','front_desk','housekeeping']) {
    const action=launcher('1',role);
    assert.equal(action.key,path,role);
    const safety=menu.dashboardMenuGroups(role,[action]).find(group=>group.label==='Safety & Logs');
    assert.equal(safety.items[0].key,path,role);
  }
  const action=launcher('1','chief_engineer');
  assert.equal(action.label,'Weather');
  assert.equal(action.key,path);
  assert.equal(action.href,path+'?weather=open');
  assert.equal(action.accent,'bg-amber-400');
  assert.equal(action.preferred.width,1280);
  assert.equal(action.preferred.height,800);
  for(const role of ['front_desk','housekeeping']) {
    const groups=menu.dashboardMenuGroups(role,[launcher('1',role),{key:'sign-out',label:'Sign Out'},{key:'/engineering/pool-log',label:'Pool Log'}]);
    assert.deepEqual(Array.from(groups,group=>group.label),['Rooms & Reports','Safety & Logs','Account']);
    assert.deepEqual(Array.from(groups[1].items,item=>item.label),['Weather']);
    assert.equal(groups[2].centered,true);
  }
});

test('Weather uses the existing same-origin desktop frame route and host window sizing',()=>{
  const windows=loadTs('src/lib/ui/desktop-windows.ts',{}, {URL});
  const action=launcher('1','chief_engineer'), origin='https://branch.example';
  assert.equal(windows.isDesktopRoute(action.href,origin),true);
  assert.equal(windows.desktopWindowKeyForHref(action.href,origin),path);
  const frame=new URL(windows.desktopFrameHref(action.href,'weather-review-token',origin),origin);
  assert.equal(frame.pathname,path);
  assert.equal(frame.searchParams.get('weather'),'open');
  assert.equal(frame.searchParams.get('embedded'),'1');
  assert.equal(frame.searchParams.get('modalToken'),'weather-review-token');
  const routes=vm.runInNewContext('('+declaration('ROUTE_WINDOWS').getText(file)+')',{WEATHER_PREVIEW_PATH:path});
  assert.equal(routes[path].title,'Weather');
  assert.equal(routes[path].preferred.width,action.preferred.width);
  assert.equal(routes[path].preferred.height,action.preferred.height);
});

test('the weather dial and feed only run at desktop widths without removing the other controls',async()=>{
  const dom=new JSDOM('<!doctype html><div id="root"></div>',{url:'https://fixture.invalid/engineering',pretendToBeVisual:true});
  const prior=Object.fromEntries(['window','document','HTMLElement','IS_REACT_ACT_ENVIRONMENT'].map(key=>[key,globalThis[key]]));
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,HTMLElement:dom.window.HTMLElement,IS_REACT_ACT_ENVIRONMENT:true});
  let opened=0;
  const reads=[];
  let width=390;
  const viewport=new dom.window.EventTarget();
  Object.defineProperty(viewport,'matches',{get:()=>width>=701});
  dom.window.matchMedia=query=>{assert.equal(query,'(min-width: 701px)');return viewport;};
  const resize=async nextWidth=>{
    width=nextWidth;
    await act(async()=>{viewport.dispatchEvent(new dom.window.Event('change'));await new Promise(resolve=>setImmediate(resolve));});
  };
  const liveWeather=loadTs('src/lib/weather/live-weather-store.ts',{'./animation-observation':animationObservation}, {
    window:dom.window, document:dom.window.document, AbortSignal, setTimeout, clearTimeout,
    fetch:async url=>{
      reads.push(url);
      const checkedAt=new Date().toISOString();
      if(url.endsWith('part=alerts')) return Response.json({checkedAt,resources:{alerts:{status:'live',
        source:'https://api.weather.gov/alerts/active?point=40.138080,-88.251416',data:{features:[]}}}});
      return Response.json({checkedAt,resources:{observation:{status:'live',source:'https://api.weather.gov/stations/KCMI/observations/latest',
        data:{properties:{timestamp:checkedAt,textDescription:'Cloudy'}}}},
        dashboard:{current:46,high:59,low:38,precipitation:10,wind:13,bearing:300,condition:'Cloudy',icon:null,isDaytime:false,moonAngle:42}});
    },
  });
  const styles={default:new Proxy({},{get:(_target,key)=>String(key)})};
  const scene=loadTs('src/components/desktop/WeatherDialScene.tsx',{
    react:React,'react/jsx-runtime':jsx,
    '@/lib/weather/dial-scene-renderer':{mountDialScene:()=>()=>{}},
    './weather-utilities.module.css':styles,
  },{window:dom.window,document:dom.window.document,performance}).default;
  const viewportHook=loadTs('src/lib/ui/use-desktop-weather-viewport.ts',{react:React},{window:dom.window});
  const Component=loadTs('src/components/desktop/WeatherUtilities.tsx',{
    react:React,'react/jsx-runtime':jsx,'next/script':{default:()=>null},
    '@/components/UiLanguageProvider':{useUiLanguage:()=>({t:value=>value})},
    '@/lib/ui/use-desktop-weather-viewport':viewportHook,
    '@/lib/weather/live-weather-store':liveWeather,
    './WeatherDialScene':{default:scene},
    './WeatherWidgetRadar':{default:({children})=>children},
    './weather-utilities.module.css':styles,
  },{window:dom.window,document:dom.window.document}).default;
  const {createRoot}=await import('react-dom/client');
  const root=createRoot(dom.window.document.getElementById('root'));
  const dial=()=>dom.window.document.querySelector('[data-cmpri-weather-dial]');
  try {
    await act(async()=>{root.render(React.createElement(Component,{onOpen:()=>opened++},'Utilities'));await new Promise(resolve=>setImmediate(resolve));});
    assert.equal(dial(),null,'The initially narrow dashboard must omit the entire weather dial');
    assert.deepEqual(reads,[]);
    assert.equal(dom.window.document.getElementById('root').textContent,'Utilities');
    await resize(701);
    assert.ok(dial(),'The desktop weather dial appears at the dashboard breakpoint');
    assert.ok(dial().querySelector('canvas[data-cmpri-weather-scene]'),'The dial retains its artwork canvas');
    assert.ok(dial().querySelector('canvas[data-cmpri-weather-effects]'),'The dial has a separate shared-effects canvas');
    assert.match(dial().getAttribute('aria-label'),/46° · Cloudy/);
    const initial=['/api/weather-preview?part=dashboard','/api/weather-preview?part=alerts'];
    assert.deepEqual(reads,initial);
    await act(async()=>dial().click());assert.equal(opened,1);
    for (const desktopWidth of [1024,1920]) {
      await resize(desktopWidth);
      assert.ok(dial());
    }
    assert.deepEqual(reads,initial);
    for (const mobileWidth of [700,390]) {
      await resize(mobileWidth);
      assert.equal(dial(),null);
    }
    assert.deepEqual(reads,initial,'Removing the widget never starts a mobile feed');
    await resize(1440);
    assert.ok(dial());
    assert.deepEqual(reads,initial,'Remounting the widget reuses the warm shared weather and alert resources');
    await act(async()=>root.render(React.createElement(Component,null,'Utilities')));assert.equal(dial(),null,'Native role/launcher denial still omits the tile');
  } finally {
    await act(async()=>root.unmount());dom.window.close();
    for(const [key,value] of Object.entries(prior))if(value===undefined)delete globalThis[key];else globalThis[key]=value;
  }
});

test('a Weather reopen replaces the iframe only when the deployment changes',async()=>{
  const dom=new JSDOM('<!doctype html><div id="root"></div>',{url:'https://fixture.invalid/engineering'});
  const prior=Object.fromEntries(['window','document','IS_REACT_ACT_ENVIRONMENT'].map(key=>[key,globalThis[key]]));
  Object.assign(globalThis,{window:dom.window,document:dom.window.document,IS_REACT_ACT_ENVIRONMENT:true});
  const checks=[];
  const nothing=()=>{};
  const Component=loadTs('src/components/desktop/WeatherPreviewWindow.tsx',{
    react:React,
    'react/jsx-runtime':jsx,
    'react-dom':{createPortal:()=>null},
    '@/components/desktop/DesktopWindow':{default:({children})=>children},
    '@/components/desktop/DesktopFrame':{default:({src})=>React.createElement('iframe',{src})},
    '@/components/UiLanguageProvider':{useUiLanguage:()=>({t:value=>value})},
    '@/components/WeatherManualAlertProvider':{useWeatherManualAlert:()=>({enabled:false})},
    '@/lib/weather/manual-alert':{parseWeatherManualAlert:()=>null},
    '@/lib/weather/live-weather-store':{refreshLiveWeather:nothing,replayLiveWeather:nothing,subscribeLiveWeather:()=>nothing},
    '@/lib/weather-warning-sound':{stopWeatherWarningSound:nothing},
    './weather-preview-window.module.css':{default:{}},
  },{window:dom.window,document:dom.window.document,URL,AbortController,
    process:{env:{NEXT_PUBLIC_CMPRI_WEATHER_RELEASE:'dpl_A'}},
    fetch:(url, options)=>new Promise(resolve=>checks.push({url,...options,resolve})),
  }).default;
  const {createRoot}=await import('react-dom/client');
  const root=createRoot(dom.window.document.getElementById('root'));
  const props={src:path+'?embedded=1&modalToken=fixture-token',title:'Weather',registerFrame:nothing,onReturnToDesktop:nothing};
  const render=visible=>act(async()=>root.render(React.createElement(Component,{...props,visible})));
  const respond=(request,release,status=200)=>act(async()=>{
    request.resolve(new Response(null,{status,headers:{'X-CMPRI-Weather-Release':release}}));
  });
  const iframe=()=>dom.window.document.querySelector('iframe');
  try {
    await render(true);
    const original=iframe();
    assert.equal(new URL(original.src).searchParams.get('weatherRelease'),'dpl_A');
    assert.equal(checks[0].url,path);
    assert.equal(checks[0].method,'HEAD');
    assert.equal(checks[0].cache,'no-store');
    await respond(checks[0],'dpl_A');
    await render(false);
    assert.equal(checks.length,1);
    await render(true);
    await respond(checks[1],'dpl_A');
    assert.equal(iframe(),original);
    await render(false);
    await render(true);
    await render(false);
    assert.equal(checks[2].signal.aborted,true);
    await respond(checks[2],'dpl_B');
    assert.equal(iframe(),original);
    await render(true);
    await respond(checks[3],'dpl_B',503);
    assert.equal(iframe(),original);
    await render(false);
    await render(true);
    await respond(checks[4],'dpl_B');
    assert.notEqual(iframe(),original);
    const url=new URL(iframe().src);
    assert.equal(url.searchParams.get('weatherRelease'),'dpl_B');
    assert.equal(url.searchParams.get('modalToken'),'fixture-token');
    assert.equal(checks.length,5);
  } finally {
    await act(async()=>root.unmount());
    dom.window.close();
    for(const [key,value] of Object.entries(prior))if(value===undefined)delete globalThis[key];else globalThis[key]=value;
  }
});
