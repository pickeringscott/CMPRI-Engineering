import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import * as observationParser from '../src/lib/weather/animation-observation.js';
import { loadTs } from './helpers/load-ts.mjs';

const { createLiveWeatherStore, liveWeatherCadence } = loadTs('src/lib/weather/live-weather-store.ts', {
  './animation-observation': observationParser,
}, { AbortSignal, clearTimeout, setTimeout, Error });
const minute = 60_000;
const baseline = Date.parse('2026-12-02T12:00:00Z');
const observationSource = 'https://api.weather.gov/stations/KCMI/observations/latest';
const alertSource = 'https://api.weather.gov/alerts/active?point=40.138080,-88.251416';

test('reported cloud percentage and rate take priority over broader descriptions and forecast amounts', () => {
  const base={textDescription:'Heavy Rain',cloudCoverPercent:37,cloudLayers:[{amount:'OVC'}]};
  const forecast={precipitation:{value:9,unitCode:'wmoUnit:mm'}};
  const measured=observationParser.normalizeObservation({...base,precipitationRate:{value:1.2,unitCode:'wmoUnit:mm_h-1'},
    precipitationLastHour:{value:13,unitCode:'wmoUnit:mm'}},forecast);
  assert.equal(measured.clouds,.37);
  assert.equal(measured.rateMmHour,1.2);
  assert.equal(measured.estimated,false);
  const radar=observationParser.normalizeObservation({...base,radarPrecipitationRate:{value:2.2,unitCode:'wmoUnit:mm_h-1'}},forecast);
  assert.equal(radar.rateBasis,'radar-derived rate');
  assert.equal(radar.estimated,false);
  const hourly=observationParser.normalizeObservation({...base,precipitationLastHour:{value:3,unitCode:'wmoUnit:mm'}},forecast);
  assert.equal(hourly.rateBasis,'measured one-hour amount');
  assert.equal(hourly.estimated,false);
  const estimate=observationParser.normalizeObservation(base,forecast);
  assert.equal(estimate.rateBasis,'hourly forecast amount');
  assert.equal(estimate.estimated,true);
  assert.equal(observationParser.normalizeObservation({textDescription:'Light Snow'}).estimated,true);
  assert.equal(observationParser.normalizeObservation({textDescription:'Clear'},forecast).intensity,0);
});

test('surface visibility only adds fog when reported and boosts visibility-limiting rain and snow', () => {
  const visibility = miles => ({value:miles,unitCode:'wmoUnit:mi'});
  const reported = miles => observationParser.normalizeObservation({textDescription:'Fog',surfaceVisibility:visibility(miles)});
  assert.equal(reported(1.5).fog,0);
  assert.equal(reported(1).fog,0);
  assert.equal(reported(.5).fog,.5);
  assert.equal(reported(0).fog,1);
  assert.equal(observationParser.normalizeObservation({textDescription:'Fog'}).fog,0);
  assert.equal(observationParser.normalizeObservation({textDescription:'Mist',visibility:visibility(.5)}).fog,0);
  for (const type of ['Rain','Snow']) {
    const fair = observationParser.normalizeObservation({textDescription:'Light '+type,visibility:visibility(10)});
    const wet = observationParser.normalizeObservation({textDescription:'Light '+type,visibility:visibility(.5)});
    const fog = observationParser.normalizeObservation({textDescription:'Light '+type+' and Fog',visibility:visibility(.5)});
    assert.equal(wet.fog,0);
    assert.ok(wet.intensity>fair.intensity);
    assert.equal(fog.intensity,fair.intensity);
    assert.equal(fog.fog,.5);
  }
});

test('observed lightning is occasional and only verified effective local alert text promotes its frequency', () => {
  assert.equal(observationParser.normalizeObservation({textDescription:'Thunderstorm'}).lightning,.32);
  assert.equal(observationParser.normalizeObservation({textDescription:'Some lightning'}).lightning,.32);
  const start = baseline + minute;
  const event = alert('Special Weather Statement', start+minute);
  event.properties.description = 'Storms are producing frequent lightning locally.';
  assert.equal(observationParser.normalizeAlerts([event],alertSource,start).lightning,.8);
  assert.equal(observationParser.normalizeAlerts([event],alertSource,start+minute).lightning,0);
  assert.equal(observationParser.normalizeAlerts([{...event,properties:{...event.properties,status:'Test'}}],alertSource,start).lightning,0);
  const outside = { type:'Polygon',coordinates:[[[-91,40],[-90,40],[-90,41],[-91,41],[-91,40]]] };
  assert.equal(observationParser.normalizeAlerts([{...event,geometry:outside}],alertSource,start).lightning,0);
  assert.equal(observationParser.normalizeAlerts([event],alertSource.replace('40.138080','42'),start).lightning,0);
  assert.equal(observationParser.normalizeAlerts([{...event,properties:{...event.properties,description:'No frequent lightning is expected.'}}],alertSource,start).lightning,0);
  assert.equal(observationParser.normalizeAlerts([{...event,properties:{...event.properties,description:'Thunderstorms are possible.'}}],alertSource,start).lightning,0);
});

function observation(now, weather = {}) {
  const stamp = new Date(now).toISOString();
  return { checkedAt: stamp, resources: { observation: { status: 'live', source: observationSource, sourceTimestamp: stamp,
    data: { properties: { timestamp: stamp, textDescription: 'Clear', ...weather } } } }, dashboard: { current: 32 } };
}

function alerts(now, ...features) {
  return { checkedAt: new Date(now).toISOString(), resources: { alerts: { status: 'live', source: alertSource, data: { features } } } };
}

function alert(event, expires, geometry = null) {
  return { id: 'fixture:' + event, geometry, properties: { status: 'Actual', messageType: 'Alert', event,
    effective: new Date(baseline).toISOString(), expires: new Date(expires).toISOString() } };
}

function clockedStore(request, peers) {
  let now = baseline;
  let watch;
  let id = 0;
  const timers = new Map();
  const calls = [];
  const store = createLiveWeatherStore({
    now: () => now,
    request: (url, init) => {
      calls.push([url.endsWith('part=alerts') ? 'alerts' : 'observation', now]);
      return request(url, now, init);
    },
    schedule: (task, delay) => { timers.set(++id, { task, at: now + delay }); return id; },
    cancel: key => timers.delete(key),
    watch: listener => { watch = listener; return () => { watch = null; }; },
    peers,
  });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function advance(milliseconds) {
    const end = now + milliseconds;
    for (;;) {
      const entry = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!entry || entry[1].at > end) break;
      now = entry[1].at;
      timers.delete(entry[0]);
      entry[1].task();
      await flush();
    }
    now = end;
    await flush();
  }
  return { store, timers, calls, flush, advance, foreground: () => watch?.() };
}

function linkedPeers() {
  const nodes = new Map();
  let leader;
  return id => {
    const send = message => { for (const [other, node] of nodes) if (other !== id) node.receive(message); };
    return {
      send,
      connect(handlers) {
        nodes.set(id, handlers);
        if (!leader) { leader = id; handlers.lead(true); }
        send({ type: 'replay' });
        return () => {
          nodes.delete(id);
          handlers.lead(false);
          if (leader === id) {
            leader = nodes.keys().next().value;
            nodes.get(leader)?.lead(true);
          }
        };
      },
    };
  };
}

function publication(updatedAt, record) {
  return { updatedAt, revision: 'revision-' + updatedAt, record };
}

function publishedScene(now, fog = .5) {
  return { setAt: now, expiresAt: now + minute, surfaceStart: { snow: 0, ice: 0, snowGoal: null },
    weather: { kind: 'fog', intensity: 0, mix: 0, snow: 0, fog, lightning: 0,
      tornado: false, boards: false, clouds: .6 } };
}

test('desktop and Employment share the elected timer and an in-flight publication refresh', async () => {
  const join = linkedPeers();
  let displayed = null;
  let allowInitialAlerts;
  const held = new Promise(resolve => { allowInitialAlerts = resolve; });
  let first = true;
  const request = async (url, now) => {
    if (!url.endsWith('part=alerts')) return Response.json(observation(now));
    const received = displayed;
    if (first) { first = false; await held; }
    return Response.json({ ...alerts(now), publishedWeather: received });
  };
  const desktop = clockedStore(request, join('desktop'));
  const employment = clockedStore(request, join('employment'));
  const desktopOverride = [], employmentOverride = [];
  const stopDesktop = desktop.store.subscribePublication(value => desktopOverride.push(value?.weather.fog ?? null));
  const stopEmployment = employment.store.subscribePublication(value => employmentOverride.push(value?.weather.fog ?? null));
  assert.equal(desktop.calls.length, 2);
  assert.equal(employment.calls.length, 0);
  displayed = publication(baseline + 1, publishedScene(baseline));
  employment.store.updatePublication(displayed);
  assert.equal(desktop.calls.length, 2, 'publication joins the held alert read and queues one follow-up');
  allowInitialAlerts();
  await desktop.flush();
  assert.deepEqual(desktopOverride, [null, .5]);
  assert.deepEqual(employmentOverride, [null, .5]);
  assert.equal(desktop.calls.length, 3);
  assert.equal(employment.calls.length, 0);

  await desktop.advance(1);
  displayed = publication(baseline + 2, null);
  desktop.store.updatePublication(displayed);
  await desktop.flush();
  assert.deepEqual(desktopOverride, [null, .5, null]);
  assert.deepEqual(employmentOverride, [null, .5, null]);
  assert.equal(desktop.calls.length, 4);
  assert.equal(employment.calls.length, 0);
  stopDesktop();
  await employment.advance(2 * minute + 1);
  assert.equal(employment.calls.filter(([part]) => part === 'alerts').length, 1);
  stopEmployment();
});

test('an old response and an alert outage cannot roll back a publication, and expiry needs no network read', async () => {
  const older = publication(baseline, publishedScene(baseline, .25));
  const f = clockedStore(async (url, now) => {
    if (!url.endsWith('part=alerts')) return Response.json(observation(now));
    return Response.json({ checkedAt: new Date(now).toISOString(), publishedWeather: older,
      resources: { alerts: { status: 'unavailable', source: alertSource, data: null } } });
  });
  const values = [];
  const unsubscribe = f.store.subscribePublication(value => values.push(value?.weather.fog ?? null));
  f.store.updatePublication(publication(baseline + 1, publishedScene(baseline, .8)));
  await f.flush();
  assert.deepEqual(values, [null, .8]);
  await f.advance(minute + 20);
  assert.deepEqual(values, [null, .8, null]);
  assert.equal(f.calls.length, 2);
  unsubscribe();
});

test('Weather, desktop and widget consume one in-flight read, with an immediate replay on reopen', async () => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const f = clockedStore(async (url, now) => url.endsWith('part=alerts')
    ? Response.json(alerts(now)) : (await held, Response.json(observation(now, { textDescription: 'Light Snow and Fog',
      visibility: { value: 600, unitCode: 'wmoUnit:m' }, snowDepth: { value: 9, unitCode: 'wmoUnit:cm' } }))));
  const results = [[], [], []];
  const stop = results.map(items => f.store.subscribe((part, envelope) => items.push([part, envelope])));
  assert.equal(f.calls.length, 2);
  f.foreground();
  f.store.refresh();
  assert.equal(f.calls.length, 2, 'visibility/foreground refresh joins existing requests');
  release();
  await f.flush();
  assert.deepEqual(results[0], results[1]);
  assert.deepEqual(results[1], results[2]);
  assert.equal(f.store.getWidget().dashboard.current, 32);
  assert.equal(f.store.getWidget().conditions.weights.snow, .26);
  assert.ok(f.store.getWidget().conditions.fog > 0);
  assert.equal(f.store.getWidget().conditions.snow, .5);
  stop.forEach(unsubscribe => unsubscribe());
  assert.equal(f.timers.size, 0);
  const replay = [];
  const unsubscribe = f.store.subscribe(part => replay.push(part));
  assert.deepEqual(replay, ['observation', 'alerts']);
  assert.equal(f.calls.length, 2, 'warm reopen issues no additional network reads');
  unsubscribe();
});

test('cadence distinguishes stable, adverse and active covering official warnings', () => {
  const until = baseline + 10 * minute;
  const clear = observation(baseline);
  const wet = observation(baseline, { textDescription: 'Light Rain' });
  const level = (observed, active, now = baseline + 1) => Object.values(liveWeatherCadence(observed, active, now)).slice(0, 3);
  assert.deepEqual(level(clear, alerts(baseline)), [10 * minute, 2 * minute, 'stable']);
  assert.deepEqual(level(wet, alerts(baseline)), [5 * minute, 90_000, 'adverse']);
  assert.deepEqual(level(clear, alerts(baseline, alert('Tornado Watch', until))), [5 * minute, 90_000, 'adverse']);
  const remote = { type: 'Polygon', coordinates: [[[-91, 40], [-90, 40], [-90, 41], [-91, 41], [-91, 40]]] };
  assert.deepEqual(level(clear, alerts(baseline, alert('Tornado Warning', until, remote))), [10 * minute, 2 * minute, 'stable']);
  const warning = alerts(baseline, alert('Severe Thunderstorm Warning', until));
  assert.deepEqual(level(clear, warning), [3 * minute, minute, 'warning']);
  assert.deepEqual(level(clear, warning, until), [10 * minute, 2 * minute, 'stable']);
});

test('the single browser timer speeds up on a warning and backs down when it clears', async () => {
  let warning = false;
  const f = clockedStore(async (url, now) => url.endsWith('part=alerts')
    ? Response.json(alerts(now, ...(warning ? [alert('Tornado Warning', baseline + 5 * minute)] : [])))
    : Response.json(observation(now)));
  const unsubscribe = f.store.subscribe(() => {});
  await f.flush();
  assert.equal(f.timers.size, 1);
  warning = true;
  await f.advance(2 * minute);
  assert.equal(f.timers.size, 1);
  await f.advance(minute);
  assert.deepEqual(f.calls.slice(-2).map(([part, at]) => [part, at - baseline]).sort(), [['alerts', 180_000], ['observation', 180_000]]);
  warning = false;
  await f.advance(minute);
  assert.deepEqual(f.calls.at(-1), ['alerts', baseline + 4 * minute]);
  await f.advance(minute);
  assert.deepEqual(f.calls.at(-1), ['alerts', baseline + 4 * minute]);
  await f.advance(minute);
  assert.deepEqual(f.calls.at(-1), ['alerts', baseline + 6 * minute]);
  unsubscribe();
});

test('an upstream retry deadline holds across visibility changes, forced refresh and multiple subscribers', async () => {
  const f = clockedStore(async (url, now) => url.endsWith('part=alerts')
    ? new Response(null, { status: 429, headers: { 'Retry-After': '300' } })
    : Response.json(observation(now)));
  const stop1 = f.store.subscribe(() => {});
  await f.flush();
  const stop2 = f.store.subscribe(() => {});
  f.foreground();
  f.store.refresh();
  await f.advance(4 * minute);
  assert.equal(f.calls.filter(([part]) => part === 'alerts').length, 1);
  await f.advance(minute);
  assert.deepEqual(f.calls.filter(([part]) => part === 'alerts').map(([, time]) => time - baseline), [0, 5 * minute]);
  stop1();
  stop2();
});

test('lazy client module runtimes reuse the same browser Window scheduler', async () => {
  const calls = [];
  const eventTarget = { addEventListener() {}, removeEventListener() {} };
  const dependencies = { './animation-observation': observationParser };
  const globals = { window: { ...eventTarget }, document: { ...eventTarget }, AbortSignal, clearTimeout, setTimeout,
    fetch: async url => {
      calls.push(url);
      return Response.json(url.endsWith('part=alerts') ? alerts(Date.now()) : observation(Date.now()));
    },
  };
  const dashboard = loadTs('src/lib/weather/live-weather-store.ts', dependencies, globals);
  const lazyModal = loadTs('src/lib/weather/live-weather-store.ts', dependencies, globals);
  const stopDashboard = dashboard.subscribeLiveWeather(() => {});
  await new Promise(resolve => setImmediate(resolve));
  const replay = [];
  const stopModal = lazyModal.subscribeLiveWeather(part => replay.push(part));
  assert.deepEqual(replay, ['observation', 'alerts']);
  assert.deepEqual(calls, ['/api/weather-preview?part=dashboard', '/api/weather-preview?part=alerts']);
  stopModal();
  stopDashboard();
});

test('an embedded Weather open and reopen keep the warm snapshot and never force a live read', async () => {
  const frameUrl = '/previews/cmpri-weather-preview.html?embedded=1&weatherViewState=parent&modalToken=fixture';
  const dom = new JSDOM(`<iframe src="${frameUrl}"></iframe>`, { url: 'https://cmpri.example/engineering', runScripts: 'outside-only' });
  const parent = dom.window;
  const child = parent.document.querySelector('iframe').contentWindow;
  const calls = [], messages = [];
  parent.postMessage = (data, origin) => messages.push([data.type, origin]);
  child.fetch = async url => {
    calls.push(new URL(url, child.location.href).searchParams.get('part'));
    return Response.json({ resources: {} });
  };
  try {
    child.eval(readFileSync(new URL('../public/previews/weather/nws-live-view.js', import.meta.url), 'utf8'));
    await child.nwsLiveView.open();
    const send = (part, payload, modalToken = 'fixture') => child.dispatchEvent(new child.MessageEvent('message', {
      source: parent, origin: parent.location.origin, data: { type: 'cmpri-weather-live-resource', part, payload, modalToken },
    }));
    const now = Date.now();
    send('observation', observation(now), 'unrelated');
    assert.equal(child.nwsLiveView.getState().observationTimestamp, null);
    send('observation', observation(now));
    send('alerts', alerts(now));
    assert.equal(child.nwsLiveView.getState().observationTimestamp, new Date(now).toISOString());
    child.nwsLiveView.close();
    await child.nwsLiveView.open();
    assert.deepEqual(messages, []);
    assert.ok(calls.every(part => part === 'forecast' || part === 'history'));
    await child.nwsLiveView.refresh();
    assert.deepEqual(messages, [['cmpri-weather-live-refresh', parent.location.origin]]);
  } finally { parent.close(); }
});
