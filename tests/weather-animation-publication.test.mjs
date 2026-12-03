import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTs } from './helpers/load-ts.mjs';

const NOW = Date.parse('2026-12-02T18:00:00Z');
const ORIGIN = 'https://preview.example';
const HOTEL_ID = 'target-property';
const endpoint = `${ORIGIN}/api/weather-preview/animation-override`;
const realRoles = loadTs('src/lib/server/roles.ts');

function fixture() {
  const entries = new Map();
  const audit = [];
  let now = NOW;
  let failure = null;
  const globals = { Response, URL, TextDecoder, Date: class extends Date { static now() { return now; } },
    process: { env: { VERCEL_ENV: 'preview', VERCEL_URL: 'preview.example' } } };
  const schema = loadTs('src/lib/weather/weather-publication.ts', {}, globals);
  const server = loadTs('src/lib/server/weather-publication.ts', {
    'server-only': {}, '../weather/weather-publication': schema,
    '@vercel/functions': { getCache: ({namespace}) => ({
      get: async key => {
        audit.push(['read', namespace, key]);
        if (failure === 'read') throw Error('cache details');
        return entries.get(namespace)?.[key] ?? null;
      },
      set: async (key, snapshot, {ttl}) => {
        audit.push(['write', namespace, key, ttl]);
        if (failure === 'write') throw Error('cache details');
        entries.set(namespace, { [key]: snapshot });
      },
    }) },
  }, globals);
  const route = loadTs('src/app/api/weather-preview/animation-override/route.ts', {
    '@/lib/constants': { HOTEL_ID },
    '@/lib/server/roles': realRoles,
    '@/lib/weather/weather-publication': schema,
    '@/lib/server/weather-publication': server,
    '@/lib/server/auth': { requireUserAttempt: async request => {
      const token = request.headers.get('Authorization')?.replace('Bearer ', '');
      if (!token) return { ok: false };
      const role = ['mcp', 'wrong-property'].includes(token) ? 'chief_engineer' : token;
      return { ok: true, mcp: token === 'mcp', principal: {
        profile: { role }, hotelId: token === 'wrong-property' ? 'other-property' : HOTEL_ID,
      } };
    } },
  }, globals);
  const send = (method, token, body, headers = {}) => route[method](new Request(endpoint, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  }));
  return { send, entries, audit, read: server.readPublishedWeather, schema,
    advance: ms => { now += ms; }, env: globals.process.env, fail: part => { failure = part; } };
}

function editable(overrides = {}) {
  return {
    setAt: NOW - 5_000,
    expiresAt: NOW + 15 * 60_000,
    weather: { kind: 'mix', intensity: .2, mix: .4, snow: .7, fog: .3, lightning: .9, tornado: true, boards: true,
      clouds: .8, weights: { freezingRain: .3, snow: .1, secret: 'ignore' }, estimated: true, manual: true,
      draft: { wind: 999 }, moonPhase: 1, accessToken: 'secret' },
    surfaceStart: { snow: .6, ice: .5, snowGoal: .8, note: 'private' },
    testing: { moonPosition: 100 }, userId: 'user', alert: 'official', ...overrides,
  };
}

test('publication exposes only visual fields and uses the server clock', async () => {
  const f = fixture();
  assert.equal(await f.read(), null);
  const response = await f.send('POST', 'chief_engineer', editable());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  const {publishedWeather} = await response.json();
  assert.deepEqual(Object.keys(publishedWeather).sort(), ['record', 'revision', 'updatedAt']);
  assert.equal(publishedWeather.updatedAt, NOW);
  assert.equal(publishedWeather.record.setAt, NOW);
  assert.equal(publishedWeather.record.expiresAt, NOW + 15 * 60_000);
  assert.deepEqual(publishedWeather.record.weather.weights, { freezingRain: .3, snow: .1 });
  assert.equal(publishedWeather.record.weather.tornado, true);
  assert.equal(publishedWeather.record.weather.boards, true);
  assert.deepEqual(publishedWeather.record.surfaceStart, { snow: .6, ice: .5, snowGoal: .8 });
  assert.doesNotMatch(JSON.stringify(publishedWeather), /draft|accessToken|moonPhase|testing|userId|alert|estimated|note|secret/);
  assert.equal(JSON.stringify(await f.read()), JSON.stringify(publishedWeather));
});

test('both write commands require a recognized signed-in Chief Engineer of this property', async () => {
  const f = fixture();
  for (const method of ['POST', 'DELETE']) {
    assert.equal((await f.send(method, null, editable())).status, 401);
    assert.equal((await f.send(method, 'engineer', editable())).status, 403);
    assert.equal((await f.send(method, 'system_admin', editable())).status, 403);
    assert.equal((await f.send(method, 'wrong-property', editable())).status, 403);
    assert.equal((await f.send(method, 'mcp', editable())).status, 401);
    assert.equal((await f.send(method, 'chief_engineer', editable(), { Origin: 'https://other.site' })).status, 403);
  }
  assert.deepEqual(f.audit, []);
});

test('remove and expiry produce public tombstones and scoped cache archives do not cross environments', async () => {
  const f = fixture();
  const original = (await (await f.send('POST', 'chief_engineer', editable())).json()).publishedWeather;
  f.env.VERCEL_URL = 'new-preview.example';
  assert.equal(await f.read(), null);
  f.env.VERCEL_ENV = 'production';
  assert.equal(await f.read(), null);
  f.env.VERCEL_ENV = 'preview';
  f.env.VERCEL_URL = 'preview.example';
  f.advance(15 * 60_000);
  const expired = await f.read();
  assert.equal(expired.revision, original.revision);
  assert.equal(expired.record, null);
  const cleared = (await (await f.send('DELETE', 'chief_engineer')).json()).publishedWeather;
  assert.equal(cleared.record, null);
  assert.ok(cleared.updatedAt > original.updatedAt);
  assert.notEqual(cleared.revision, original.revision);
  assert.equal(JSON.stringify(await f.read()), JSON.stringify(cleared));
});

test('rejects invalid visual values and expiry or reports shared cache failure without pretending that a write succeeded', async () => {
  const f = fixture();
  const invalid = [editable({ expiresAt: 0 }), editable({ expiresAt: NOW + 49_000 }),
    editable({ expiresAt: NOW + 25 * 3600_000 }), editable({ weather: { ...editable().weather, intensity: -1 } }),
    editable({ weather: { ...editable().weather, kind: 'text' } }), editable({ surfaceStart: { snow: .6, ice: 'private' } }),
    editable({ unknown: 'x'.repeat(5000) })];
  for (const body of invalid) assert.equal((await f.send('POST', 'chief_engineer', body)).status, 400);
  assert.deepEqual(f.audit, []);
  f.fail('write');
  const denied = await f.send('POST', 'chief_engineer', editable());
  assert.equal(denied.status, 503);
  assert.doesNotMatch(await denied.text(), /cache details/);
  assert.equal((await f.send('DELETE', 'chief_engineer')).status, 503);
  f.fail('read');
  await assert.rejects(f.read, /cache details/);
});

test('same-instance concurrent commands receive distinct ordered revisions', async () => {
  const f = fixture();
  const write = f.send('POST', 'chief_engineer', editable());
  const remove = f.send('DELETE', 'chief_engineer');
  const [published, cleared] = await Promise.all([write, remove].map(async response => (await (await response).json()).publishedWeather));
  const [first, second] = [published, cleared].sort((a, b) => a.updatedAt - b.updatedAt);
  assert.ok(first.updatedAt < second.updatedAt);
  assert.equal(JSON.stringify(await f.read()), JSON.stringify(second));
});
