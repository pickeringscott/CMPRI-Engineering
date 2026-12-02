import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './helpers/load-ts.mjs';

const NOW = Date.parse('2026-11-26T18:00:00Z');
const PREVIEW_ENV = {VERCEL: '1', VERCEL_ENV: 'preview', VERCEL_URL: 'cmpri-preview.vercel.app', VERCEL_GIT_COMMIT_REF: 'feature-branch'};
const PRODUCTION_ENV = {VERCEL: '1', VERCEL_ENV: 'production', VERCEL_URL: 'cmpri-production.vercel.app', VERCEL_GIT_COMMIT_REF: 'main'};
const FIXTURE_ROLES = ['chief_engineer', 'system_admin', 'engineer', 'tech', 'front_desk', 'manager', 'housekeeping'];
const roles = loadTs('src/lib/server/roles.ts');
const issuer = (end = 120_000, modifications = {}) => ({id: 'urn:nws:test', properties: {
  status: 'Actual', messageType: 'Alert', event: 'Winter Storm Warning',
  effective: new Date(NOW).toISOString(), expires: new Date(NOW + end).toISOString(), ...modifications,
}});
const advisory = (text = 'Icy sidewalks') => ({severity: 'watch', custom: true, text, override: true, attention: true,
  color: '#f4c54e', textColor: '#000000', expires: NOW + 3_000_000});
const valid = (start, end, value) => ({validTime: `${new Date(start).toISOString()}/${end}`, value});
const forecast = ({issued = NOW, snow = [], ice = [], unit = 'wmoUnit:mm'} = {}) => ({properties: {
  updateTime: new Date(issued).toISOString(), snowfallAmount: {uom: unit, values: snow}, iceAccumulation: {uom: unit, values: ice},
}});

function fixture(options = {}) {
  const current = options.current ?? {time: NOW, features: [], outage: false, pauses: []};
  const shared = options.shared ?? new Map();
  const env = options.env ?? PREVIEW_ENV;
  const Clock = class extends Date { static now() { return current.time; } };
  const requests = [];
  const authReads = [];
  const cacheReads = [];
  const getCache = ({namespace}) => ({
    async get(key) {
      cacheReads.push({namespace, key});
      const entry = shared.get(`${namespace}:${key}`);
      return entry && entry.until > current.time ? entry.value : null;
    },
    async set(key, value, {ttl}) {
      if (options.pauseTombstone && key.startsWith('removed:')) await options.pauseTombstone();
      shared.set(`${namespace}:${key}`, {value, until: current.time + ttl * 1000});
    },
    async delete(key) { shared.delete(`${namespace}:${key}`); },
  });
  const globals = {Response, Request, URL, URLSearchParams, TextDecoder, Date: Clock, AbortController, AbortSignal,
    fetch: async (source, init) => {
      requests.push({source, init});
      const path = new URL(source).pathname;
      await options.onWeatherRequest?.(path);
      if (path === '/points/40.1381,-88.2514') return Response.json({properties: {
        forecastGridData: current.gridSource ?? 'https://api.weather.gov/gridpoints/ILX/95,71',
      }});
      if (path === '/gridpoints/ILX/95,71') return Response.json(current.grid ?? {});
      const archive = path === '/alerts';
      return current.outage ? Response.json({}, {status: 503}) : Response.json({features: archive ? current.archive ?? [] : current.features});
    }, process: {env}};
  const propertyAlerts = loadTs('src/lib/weather/property-alerts.ts', { '@vercel/functions': { getCache } }, globals);
  const forecastRoute = loadTs('src/app/api/weather-preview/route.ts', {
    '../../../lib/weather/property-alerts': propertyAlerts,
    '../../../lib/server/weather-publication': { readPublishedWeather: async () => null },
  }, globals);
  const snowIceForecast = loadTs('src/lib/weather/property-snow-ice.ts', {'./property-alerts': propertyAlerts}, globals);
  const route = loadTs('src/app/api/weather-preview/manual-alert/route.ts', {
    '@vercel/functions': {getCache},
    '@/lib/server/auth': {requireUser: async request => {
      authReads.push(request.method);
      const role = request.headers.get('authorization')?.replace('Bearer ', '');
      return FIXTURE_ROLES.includes(role) || role?.startsWith('cmpri_mcp_') ? {principal: {hotelId: options.hotelId ?? 'fixture-hotel', profile: {role}}} : null;
    }},
    '@/lib/server/roles': roles,
    '@/lib/server/weather-snow-ice-advisory': loadTs('src/lib/server/weather-snow-ice-advisory.ts', {
      '@/lib/weather/property-snow-ice': snowIceForecast,
    }, globals),
    '@/lib/weather/manual-alert': loadTs('src/lib/weather/manual-alert.ts', {}, globals),
    '@/lib/weather/manual-alert-environment': loadTs('src/lib/weather/manual-alert-environment.ts', {}, globals),
    '@/lib/weather/property-alerts': propertyAlerts,
    'node:timers/promises': {setTimeout: async ms => {
      current.time += ms;
      await current.pauses.shift()?.();
    }},
  }, globals);
  const send = (method, role, body, query = '') => route[method](new Request(`https://branch.example/api/weather-preview/manual-alert${query}`, {
    method, headers: role ? {authorization: `Bearer ${role}`} : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  }));
  const publicAlerts = () => forecastRoute.GET(new Request('https://branch.example/api/weather-preview?part=alerts'));
  return { send, current, shared, requests, authReads, cacheReads, publicAlerts };
}

test('delivery in production and preview authenticates browser sessions before cache or feed reads', async () => {
  for (const env of [{}, {VERCEL_ENV: 'development'}, {VERCEL_ENV: 'preview', VERCEL: '1'}]) {
    const f = fixture({env});
    assert.equal((await f.send('GET', 'chief_engineer')).status, 404);
    assert.equal((await f.send('POST', 'system_admin', advisory())).status, 404);
    assert.equal((await f.send('DELETE', 'chief_engineer')).status, 404);
    assert.equal(f.authReads.length + f.cacheReads.length + f.requests.length, 0);
  }
  for (const env of [PREVIEW_ENV, PRODUCTION_ENV, {VERCEL_ENV: 'preview'}]) {
    const f = fixture({env});
    assert.equal((await f.send('GET')).status, 401);
    assert.equal((await f.send('POST', 'cmpri_mcp_fixture', advisory())).status, 401);
    assert.equal((await f.send('POST', 'engineer', advisory())).status, 403);
    assert.equal((await f.send('DELETE', 'manager')).status, 403);
    assert.equal(f.cacheReads.length + f.requests.length, 0);
  }
});

test('production and independent previews keep advisories separate', async () => {
  const preview = fixture();
  const production = fixture({env: PRODUCTION_ENV, shared: preview.shared});
  const anotherPreview = fixture({env: {...PREVIEW_ENV, VERCEL_URL: 'cmpri-other-preview.vercel.app'}, shared: preview.shared});
  const nextProduction = fixture({env: {...PRODUCTION_ENV, VERCEL_URL: 'cmpri-next-production.vercel.app'}, shared: preview.shared});

  assert.equal((await preview.send('POST', 'chief_engineer', advisory('Preview advisory'))).status, 200);
  assert.equal((await (await production.send('GET', 'front_desk')).json()).alert, null);
  assert.equal((await (await anotherPreview.send('GET', 'front_desk')).json()).alert, null);
  assert.equal((await production.send('POST', 'system_admin', advisory('Production advisory'))).status, 200);
  assert.equal((await (await nextProduction.send('GET', 'front_desk')).json()).alert.text, 'Production advisory');
  assert.equal((await (await preview.send('GET', 'front_desk')).json()).alert.text, 'Preview advisory');
  assert.equal((await (await anotherPreview.send('GET', 'front_desk')).json()).alert, null);
});

test('a phone-style publisher and waiting app sessions on other preview instances share state', async () => {
  const publisher = fixture(), viewer = fixture({current: publisher.current, shared: publisher.shared});
  const first = await (await viewer.send('GET', 'front_desk')).json();
  assert.deepEqual(first, {alert: null, official: null, publicationId: null, revision: 'none:clear', nwsActive: false, nwsStatus: 'clear'});
  publisher.current.pauses.push(async () => {
    assert.equal((await publisher.send('POST', 'system_admin', advisory())).status, 200);
  });
  const response = await viewer.send('GET', 'tech', undefined, `?revision=${first.revision}`);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const delivered = await response.json();
  assert.equal(delivered.alert.text, 'Icy sidewalks');
  assert.equal(delivered.alert.override, true);
  assert.equal(delivered.alert.attention, true);
  assert.notEqual(delivered.revision, first.revision);
  assert.equal(delivered.revision, `${delivered.publicationId}:clear`);
  assert.equal(publisher.current.time, NOW + 1250);
  for (const role of FIXTURE_ROLES) assert.deepEqual(await (await viewer.send('GET', role)).json(), delivered);
  assert.equal((await (await viewer.send('DELETE', 'chief_engineer')).json()).alert, null);
  assert.equal((await (await publisher.send('GET', 'system_admin')).json()).alert, null);
});

test('public Weather and the advisory route reuse the active-point reading across preview functions', async () => {
  const reader = fixture(), advisoryReader = fixture({current: reader.current, shared: reader.shared});
  const weather = await (await reader.publicAlerts()).json();
  assert.equal(weather.resources.alerts.status, 'live');
  assert.equal(reader.requests.filter(call => call.source.includes('/alerts/active')).length, 1);
  const status = await (await advisoryReader.send('GET', 'front_desk')).json();
  assert.equal(status.nwsStatus, 'clear');
  assert.equal(advisoryReader.requests.filter(call => call.source.includes('/alerts/active')).length, 0);

  reader.current.time += 5001;
  reader.current.features = [issuer()];
  const chosen = await advisoryReader.send('POST', 'chief_engineer', advisory());
  assert.equal(chosen.status, 409, 'publishing checks again once a shared reading is older than five seconds');
  assert.equal(advisoryReader.requests.filter(call => call.source.includes('/alerts/active')).length, 1);
});

test('a verified active NWS alert deletes the custom revision permanently even if its publisher is absent', async () => {
  const f = fixture();
  assert.equal((await f.send('POST', 'chief_engineer', advisory())).status, 200);
  f.current.features = [issuer()];
  f.current.time += 28_000;
  const superseded = (await (await f.send('GET', 'front_desk')).json());
  assert.equal(superseded.alert, null);
  assert.equal(superseded.publicationId, null);
  assert.equal(superseded.nwsStatus, 'active');
  assert.equal(superseded.nwsActive, true);
  assert.equal(superseded.official.text, 'Winter Storm Warning');
  assert.equal((await f.send('POST', 'system_admin', advisory('New message'))).status, 409);
  f.current.features = [];
  f.current.time += 130_000;
  assert.equal((await (await f.send('GET', 'manager')).json()).alert, null);
  assert.equal((await f.send('POST', 'system_admin', advisory('Later message'))).status, 200);
});

test('a concurrent deletion cannot clear a replacement publication', async () => {
  const f = fixture();
  let entered, proceed;
  const enteredDelete = new Promise(resolve => { entered = resolve; });
  const continueDelete = new Promise(resolve => { proceed = resolve; });
  const deleter = fixture({ current: f.current, shared: f.shared, pauseTombstone: async () => { entered(); await continueDelete; } });
  await f.send('POST', 'chief_engineer', advisory('Original'));
  const pendingDelete = deleter.send('DELETE', 'system_admin');
  await enteredDelete;
  await f.send('POST', 'chief_engineer', advisory('Replacement'));
  proceed();
  assert.equal((await (await pendingDelete).json()).alert.text, 'Replacement');
  assert.equal((await (await f.send('GET', 'tech')).json()).alert.text, 'Replacement');
});

test('an alert entirely between two viewing sessions is recovered from the fixed NWS point archive', async () => {
  const f = fixture();
  await f.send('POST', 'system_admin', advisory());
  const started = new Date(NOW + 10_000).toISOString();
  f.current.archive = [issuer(90_000, {effective: started})];
  f.current.time += 118_000;
  const after = await (await f.send('GET', 'housekeeping')).json();
  assert.equal(after.nwsActive, false);
  assert.equal(after.alert, null);
  const archive = new URL(f.requests.find(request => new URL(request.source).pathname === '/alerts').source);
  assert.equal(archive.origin + archive.pathname, 'https://api.weather.gov/alerts');
  assert.equal(archive.searchParams.get('point'), '40.138080,-88.251416');
  assert.equal(archive.searchParams.get('start'), new Date(NOW).toISOString());
  assert.equal(archive.searchParams.get('end'), new Date(f.current.time).toISOString());
  assert.equal(archive.searchParams.get('status'), 'actual');
  assert.equal((await (await f.send('GET', 'system_admin')).json()).alert, null);
});

test('NWS outages preserve the accepted banner and block unverified publication', async () => {
  const f = fixture();
  await f.send('POST', 'chief_engineer', advisory());
  f.current.time += 30_000;
  f.current.outage = true;
  const status = await (await f.send('GET', 'front_desk')).json();
  assert.equal(status.alert.text, 'Icy sidewalks');
  assert.equal(status.nwsActive, false);
  assert.equal(status.nwsStatus, 'unavailable');
  assert.equal((await f.send('POST', 'system_admin', advisory('Unverified'))).status, 503);
  f.current.time = advisory().expires + 1;
  assert.equal((await (await f.send('GET', 'front_desk')).json()).alert, null);
});

test('only actual, effective, uncanceled and unexpired point bulletins affect precedence', async () => {
  const f = fixture();
  f.current.features = [issuer(60_000, {status: 'Test'}), issuer(-60_000),
    issuer(60_000, {effective: new Date(NOW + 50_000).toISOString()}),
    {...issuer(), id: 'urn:nws:canceled'}, issuer(0, {messageType: 'Cancel', references: [{identifier: 'urn:nws:canceled'}]})];
  const response = await f.send('POST', 'chief_engineer', advisory());
  assert.equal(response.status, 200);
  assert.deepEqual(f.requests.map(call => call.source), ['https://api.weather.gov/alerts/active?point=40.138080,-88.251416']);
  assert.equal(f.requests[0].init.redirect, 'manual');
  assert.equal(f.requests[0].init.credentials, 'omit');
  assert.equal((await f.send('POST', 'chief_engineer', {...advisory(), text: 'x'.repeat(2001)})).status, 400);
  assert.equal((await f.send('POST', 'chief_engineer', {...advisory(), expires: NOW})).status, 400);
  assert.equal((await f.send('POST', 'chief_engineer', {...advisory(), severity: 'notice', custom: false})).status, 400);
});

test('official bulletins preserve original text and add only authorized, current property text', async () => {
  const f = fixture();
  await f.send('POST', 'chief_engineer', advisory('Separate custom banner'));
  const warning = issuer(180_000, {description: 'Keep  spacing\nBulletin body.\n', instruction: 'First instructions.\n  Second line.'});
  const watch = {...issuer(95_000, {event: 'Winter Storm Watch', description: 'Earlier watch body.'}), id: 'urn:nws:watch'};
  f.current.features = [watch, warning];
  f.current.time += 26_000;
  const first = await (await f.send('GET', 'front_desk')).json();
  const original = 'Keep  spacing\nBulletin body.\n\n\nFirst instructions.\n  Second line.\n\nEarlier watch body.';
  assert.equal(first.official.text, original);
  assert.equal(first.official.severity, 'warning');
  assert.equal(first.official.expires, NOW + 180_000);
  assert.equal(first.alert, null);

  const addition = {kind: 'nws-addition', key: first.official.key, addition: 'Use the east entrance.\nStay off the ramp.'};
  assert.equal((await f.send('POST', 'manager', addition)).status, 403);
  assert.equal((await f.send('POST', 'chief_engineer', {...addition, addition: 'x'.repeat(2001)})).status, 400);
  const amended = await (await f.send('POST', 'system_admin', {...addition, text: 'Must never replace NWS text'})).json();
  assert.equal(amended.official.addition, addition.addition);
  assert.equal(amended.official.text, original);
  assert.notEqual(amended.revision, first.revision);
  assert.deepEqual((await (await f.send('GET', 'housekeeping')).json()).official, amended.official);
  const otherHotel = fixture({ current: f.current, shared: f.shared, hotelId: 'other-fixture-hotel' });
  const other = await (await otherHotel.send('GET', 'chief_engineer')).json();
  assert.equal(other.official.text, original);
  assert.equal(other.official.addition, '');

  f.current.features.reverse();
  f.current.time += 26_000;
  assert.deepEqual((await (await f.send('GET', 'engineer')).json()).official, amended.official);
  const deleted = await (await f.send('DELETE', 'chief_engineer')).json();
  assert.deepEqual(deleted.official, first.official);
  assert.equal((await f.send('POST', 'chief_engineer', {...addition, addition: ''})).status, 200);

  f.current.features = [{...warning, properties: {...warning.properties, sent: new Date(NOW + 54_000).toISOString()}}, watch];
  f.current.time += 27_000;
  const revisedIssue = await (await f.send('GET', 'tech')).json();
  assert.notEqual(revisedIssue.official.key, first.official.key);
  assert.equal(revisedIssue.official.text, original);
  assert.equal((await f.send('POST', 'chief_engineer', addition)).status, 409);
  f.current.features = [];
  f.current.time += 30_000;
  const clear = await (await f.send('GET', 'tech')).json();
  assert.equal(clear.official, null);
  assert.equal(clear.alert, null);
});

test('Snow & Ice requires a current fixed-point grid and positive valid amounts inside the next 24 hours', async () => {
  const hour = 3_600_000;
  for (const [grid, gridSource] of [
    [forecast({snow: [valid(NOW, 'PT6H', 0), valid(NOW, 'PT6H', null), valid(NOW, 'bad', 4), valid(NOW + 25 * hour, 'PT6H', 4)]})],
    [forecast({issued: NOW - 7 * hour, snow: [valid(NOW, 'PT6H', 4)]})],
    [forecast({unit: 'wmoUnit:degC', snow: [valid(NOW, 'PT6H', 4)]})],
    [forecast({snow: [valid(NOW, 'PT6H', 4)]}), 'https://example.com/gridpoints/ILX/95,71'],
  ]) {
    const f = fixture();
    f.current.grid = grid;
    f.current.gridSource = gridSource;
    assert.equal((await (await f.send('GET', 'front_desk')).json()).alert, null);
    assert.ok(f.requests.every(call => new URL(call.source).origin === 'https://api.weather.gov'));
  }
  const f = fixture();
  f.current.grid = forecast({snow: [valid(NOW, 'PT3H', 2)], ice: [valid(NOW + hour, 'PT3H', .5)]});
  const state = await (await f.send('GET', 'front_desk')).json();
  assert.equal(state.alert.source, 'snow-ice');
  assert.equal(state.alert.expires, NOW + 4 * hour);
  assert.match(state.alert.text, /^Snow and ice are forecast/);
  assert.equal(state.publicationId, state.alert.sourceKey);
  assert.deepEqual(f.requests.filter(call => new URL(call.source).pathname !== '/alerts/active').map(call => call.source),
    ['https://api.weather.gov/points/40.1381,-88.2514', 'https://api.weather.gov/gridpoints/ILX/95,71']);
});

test('cold shared snapshots begin independent fixed-property alert and grid reads in parallel', {timeout: 2000}, async () => {
  let releaseAlert, gridStarted;
  const holdAlert = new Promise(resolve => { releaseAlert = resolve; });
  const gridRequest = new Promise(resolve => { gridStarted = resolve; });
  const f = fixture({onWeatherRequest: async path => {
    if (path === '/alerts/active') await holdAlert;
    if (path.startsWith('/gridpoints/')) gridStarted();
  }});
  const opened = f.send('GET', 'tech');
  await gridRequest;
  releaseAlert();
  assert.equal((await opened).status, 200);
});

test('Snow & Ice edits keep source and expiration, wallpaper can be removed, and dismissal survives forecasts shifting', async () => {
  const f = fixture(), hour = 3_600_000;
  f.current.grid = forecast({snow: [valid(NOW, 'PT6H', 3)]});
  const initial = await (await f.send('GET', 'tech')).json();
  const edit = {...initial.alert, text: 'Use the gritted entrance.', override: true, expires: NOW + 12 * hour};
  assert.equal((await f.send('POST', 'chief_engineer', {...edit, sourceKey: 'stale-source'})).status, 409);
  const edited = await (await f.send('POST', 'chief_engineer', edit)).json();
  assert.equal(edited.alert.text, edit.text);
  assert.equal(edited.alert.source, 'snow-ice');
  assert.equal(edited.alert.sourceKey, initial.alert.sourceKey);
  assert.equal(edited.alert.expires, initial.alert.expires);
  assert.equal(edited.alert.override, true);
  assert.notEqual(edited.revision, initial.revision);
  const detached = await (await f.send('POST', 'system_admin', {kind: 'remove-wallpaper'})).json();
  assert.equal(detached.alert.override, false);
  assert.equal(detached.alert.text, edit.text);
  assert.equal(detached.publicationId, initial.publicationId);

  assert.equal((await (await f.send('DELETE', 'chief_engineer')).json()).alert, null);
  f.current.time += 6 * 60_000;
  f.current.grid = forecast({issued: f.current.time, snow: [valid(NOW + 15 * 60_000, 'PT7H', 6)]});
  assert.equal((await (await f.send('GET', 'tech')).json()).alert, null);
  f.current.time += 6 * 60_000;
  f.current.grid = forecast({issued: f.current.time, snow: [valid(NOW + 10 * hour, 'PT2H', 3)]});
  const next = await (await f.send('GET', 'tech')).json();
  assert.notEqual(next.alert.sourceKey, initial.alert.sourceKey);
});

test('a long forecast interval keeps one 24-hour deadline and does not regenerate after it', async () => {
  const f = fixture(), day = 24 * 3_600_000;
  const snow = [valid(NOW, 'P2D', 1)];
  f.current.grid = forecast({snow});
  const initial = await (await f.send('GET', 'tech')).json();
  assert.equal(initial.alert.expires, NOW + day);
  f.current.time += 6 * 60_000;
  f.current.grid = forecast({snow, issued: f.current.time});
  const updated = await (await f.send('GET', 'tech')).json();
  assert.equal(updated.alert.sourceKey, initial.alert.sourceKey);
  assert.equal(updated.alert.expires, initial.alert.expires);
  f.current.time = NOW + day + 1000;
  f.current.grid = forecast({snow, issued: f.current.time});
  assert.equal((await (await f.send('GET', 'tech')).json()).alert, null);
});

test('official NWS takes over an edited Snow & Ice advisory without reading the forecast again or restoring it afterward', async () => {
  const f = fixture();
  f.current.grid = forecast({snow: [valid(NOW, 'PT6H', 3)]});
  const first = await (await f.send('GET', 'tech')).json();
  await f.send('POST', 'chief_engineer', {...first.alert, text: 'Edited snow message'});
  const reads = f.requests.filter(call => call.source.includes('/gridpoints/')).length;
  f.current.time += 6 * 60_000;
  f.current.features = [issuer(9 * 60_000)];
  const takeover = await (await f.send('GET', 'front_desk')).json();
  assert.equal(takeover.nwsActive, true);
  assert.equal(takeover.alert, null);
  assert.equal(f.requests.filter(call => call.source.includes('/gridpoints/')).length, reads);
  f.current.time += 4 * 60_000;
  f.current.features = [];
  const clear = await (await f.send('GET', 'tech')).json();
  assert.equal(clear.official, null);
  assert.equal(clear.alert, null);
});
