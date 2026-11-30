import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const source = name => readFileSync(new URL('../public/previews/weather/' + name, import.meta.url), 'utf8');
const viewSource = source('nws-live-view.js');
const HOUR = 3600000;
const DAY = Date.parse('2026-11-20T00:00:00-06:00');
const NOW = Date.parse('2026-11-20T12:00:00-06:00');
const iso = time => new Date(time).toISOString();
const plain = value => JSON.parse(JSON.stringify(value));
const hourly = (hour, temperature, chance, start = DAY) => ({
  startTime: iso(start + hour * HOUR), endTime: iso(start + (hour + 1) * HOUR),
  temperature, temperatureUnit: 'F', probabilityOfPrecipitation: { value: chance },
  shortForecast: 'Partly Cloudy', windSpeed: '5 mph', windDirection: 'W', isDaytime: true,
});
const gridSeries = (uom, values) => ({ uom, values });
const valid = (hour, value, duration = 'PT1H', start = DAY) => ({ validTime: iso(start + hour * HOUR) + '/' + duration, value });

function fixture(initialNow = NOW) {
  const dom = new JSDOM('<!doctype html><section id="currentConditionsSection"><span id="liveTemperature"></span></section>'
    + '<div id="currentConditionsGraphs"></div><div id="hourlyForecast"><div id="hourlyForecastCards" style="column-gap:12px"></div>'
    + '<div id="hourlyForecastGraphs"></div></div><div id="extendedForecast"></div>'
    + '<section id="weatherAccumulations"><button id="clearAccumulationForecast" hidden>Clear</button>'
    + '<p id="accumulationCountdown" hidden></p><div id="accumulationForecast"><p id="accumulationStatus"></p>'
    + '<strong id="liveSnow"></strong><p id="liveSnowCoverage"></p><ul id="liveSnowIntervals"></ul>'
    + '<strong id="liveIce"></strong><p id="liveIceCoverage"></p><ul id="liveIceIntervals"></ul></div></section>', {
    url: 'https://preview.example/previews/cmpri-weather-preview.html?clock=24', runScripts: 'outside-only',
  });
  const { window } = dom;
  let now = initialNow;
  const OriginalDate = window.Date;
  window.Date = class extends OriginalDate {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  const forbidden = [];
  const reject = name => () => { forbidden.push(name); throw new Error('Forecast rendering must not call ' + name); };
  window.fetch = reject('network');
  window.setInterval = reject('background scheduler');
  window.Notification = { requestPermission: reject('notification permission') };
  window.supabase = { from: reject('database'), rpc: reject('database') };
  const originalBounds = window.HTMLElement.prototype.getBoundingClientRect;
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.classList.contains('hourly-forecast-card')
      ? { width: 132, height: 180, x: 0, y: 0, top: 0, left: 0, right: 132, bottom: 180 }
      : originalBounds.call(this);
  };
  for (const name of ['weather-clock.js', 'weather-visuals.js', 'weather-graphs.js']) window.eval(source(name));
  const seam = '  window.nwsLiveView = {';
  assert.equal(viewSource.split(seam).length, 2, 'one integration export provides the bounded test seam');
  window.eval(viewSource.replace(seam, `  window.forecastHistoryProbe = {
    set(name, envelope) { resources[name] = envelope; },
    timeline: forecastTimelinePeriods,
    days: forecastDayModels,
    raw: providedHourlyPeriods,
    current: renderCurrentDial,
    cards() { renderForecast('hourly', 'hourlyForecastCards', true); },
    daily: renderDailyForecast,
    accumulations: renderAccumulations
  };
${seam}`));
  const probe = window.forecastHistoryProbe;
  const envelope = (data, extra = {}) => ({ status: 'live', sourceTimestamp: iso(now), data, ...extra });
  return {
    window, setNow(value) { now = value; },
    setHours(periods, extra) { probe.set('hourly', envelope({ properties: { periods } }, extra)); },
    setGrid(properties, extra) { probe.set('grid', envelope({ properties }, extra)); },
    set(name, data, extra) { probe.set(name, envelope(data, extra)); },
    timeline: () => plain(probe.timeline()), days: () => plain(probe.days()),
    current: () => probe.current(), cards: () => probe.cards(), daily: () => probe.daily(), accumulations: () => probe.accumulations(),
    raw: () => plain(probe.raw()), state: () => plain(window.nwsLiveView.getState()),
    close() {
      window.nwsLiveView.close();
      assert.equal(window.nwsLiveView.getState().requests, 0);
      assert.equal(window.nwsLiveView.getState().databaseCalls, 0);
      assert.equal(window.nwsLiveView.getState().pushes, 0);
      assert.equal(window.nwsLiveView.getState().scheduler, false);
      assert.deepEqual(forbidden, []);
      window.close();
    },
  };
}
const at = (periods, hour, start = DAY) => periods.find(period => Date.parse(period.startTime) <= start + hour * HOUR && Date.parse(period.endTime) > start + hour * HOUR);

test('snow and ice preserve published interval amounts and separate known hours from unknown hours', () => {
  const f = fixture();
  try {
    f.setGrid({
      snowfallAmount: gridSeries('wmoUnit:mm', [
        valid(11, 25.4, 'PT3H'), valid(13, 2.54, 'PT3H'), valid(16, 0, 'PT2H'), valid(20, null, 'PT2H'),
        valid(35.5, 12.7, 'PT3H'), valid(37, 25.4),
      ]),
      iceAccumulation: gridSeries('wmoUnit:mm', [valid(22, null, 'PT2H')]),
    });
    f.accumulations();
    const doc = f.window.document;
    const snow = Array.from(doc.querySelectorAll('#liveSnowIntervals li'));
    assert.deepEqual(snow.map(row => row.querySelector('strong').textContent), ['1 in', '0.1 in', '0 in', 'Unavailable', '0.5 in']);
    const times = row => Array.from(row.querySelectorAll('time')).map(time => time.dateTime);
    assert.deepEqual(times(snow[0]), [iso(DAY + 11 * HOUR), iso(DAY + 14 * HOUR)]);
    assert.deepEqual(times(snow[4]), [iso(DAY + 35.5 * HOUR), iso(DAY + 38.5 * HOUR)]);
    assert.match(snow[0].textContent, /Nov 20.*11:00.*14:00 CST/);
    assert.equal(doc.getElementById('liveSnowCoverage').textContent, 'Available for 6.5 hours · 17.5 hours unknown');
    assert.equal(doc.getElementById('liveSnow').hidden, true, 'overlapping and clipped amounts cannot establish a total');
    assert.equal(doc.getElementById('liveIce').textContent, 'Unavailable');
    assert.equal(doc.getElementById('liveIceCoverage').textContent, 'Available for 0 hours · 24 hours unknown');
    assert.equal(doc.getElementById('accumulationCountdown').hidden, true, 'the grid window alone starts no countdown');
  } finally { f.close(); }
});

test('Clear dismisses only the displayed forecast revision until new NWS data arrives', () => {
  const f = fixture();
  try {
    const snow = gridSeries('wmoUnit:mm', [valid(17, 25.4, 'PT2H')]);
    f.setGrid({ updateTime: iso(NOW), snowfallAmount: snow });
    f.window.nwsLiveView.init();
    const byId = (id) => f.window.document.getElementById(id);
    const signal = (detail) => f.window.dispatchEvent(new f.window.CustomEvent('cmpri-weather-snow-advisory', { detail }));
    signal({ expires: NOW + HOUR, sourceKey: 'advisory-a' });
    assert.equal(byId('accumulationCountdown').textContent, 'Advisory time remaining 01:00:00');
    byId('clearAccumulationForecast').click();
    assert.equal(byId('accumulationForecast').hidden, true);
    assert.equal(byId('weatherAccumulations').hidden, false, 'the authoritative advisory remains visible');
    f.setNow(NOW + HOUR);
    f.setGrid({ updateTime: iso(NOW), snowfallAmount: snow }, { receivedAt: iso(NOW + HOUR) });
    f.accumulations();
    assert.equal(byId('weatherAccumulations').hidden, true);
    assert.equal(byId('accumulationCountdown').textContent, '');
    f.setGrid({ updateTime: iso(NOW - HOUR), snowfallAmount: gridSeries('wmoUnit:mm', [valid(17, 50.8, 'PT2H')]) });
    f.accumulations();
    assert.equal(byId('weatherAccumulations').hidden, true, 'an older issue cannot replace a dismissed grid');
    f.setGrid({ updateTime: iso(NOW + HOUR), snowfallAmount: snow });
    f.accumulations();
    assert.equal(byId('weatherAccumulations').hidden, false);
    assert.equal(byId('liveSnow').textContent, '1 in reported');
    signal({ expires: NOW + 2 * HOUR, sourceKey: 'advisory-b' });
    signal(null);
    assert.equal(byId('accumulationCountdown').hidden, true, 'removal ends the countdown immediately');
  } finally { f.close(); }
});

test('Current preserves forecast intervals while past observed gap fill retains separate provenance', () => {
  const f = fixture();
  try {
    f.setHours([]);
    f.setGrid({
      temperature: gridSeries('wmoUnit:degC', [valid(-.5, -5, 'PT2H'), valid(2, 0), valid(3, null)]),
      probabilityOfPrecipitation: gridSeries('wmoUnit:percent', [valid(0, 0), valid(1, null), valid(2, 100), valid(3, null)]),
    });
    const reports = [
      { properties: { timestamp: iso(DAY + .9 * HOUR), temperature: { value: 70, unitCode: 'wmoUnit:degF' } } },
      { properties: { timestamp: iso(DAY + 11 * HOUR), temperature: { value: 80, unitCode: 'wmoUnit:degF' } } },
    ];
    f.set('history', { features: reports });
    f.set('observation', { properties: { timestamp: iso(NOW - 7 * 60000), temperature: { value: 99, unitCode: 'wmoUnit:degF' }, textDescription: 'Clear' } });
    const periods = f.timeline();
    assert.deepEqual(periods.map(period => [period.startTime, period.endTime, period.fahrenheit, period.probabilityOfPrecipitation.value]), [
      [iso(DAY), iso(DAY + HOUR), 23, 0],
      [iso(DAY + HOUR), iso(DAY + 1.5 * HOUR), 23, null],
      [iso(DAY + 2 * HOUR), iso(DAY + 3 * HOUR), 32, 100],
    ]);
    assert.ok(periods.every(period => /grid valid interval/.test(period.forecastTemperatureSource)));
    assert.equal(at(periods, 1.75), undefined, 'unprovided forecast time stays a gap');
    assert.equal(at(periods, 3), undefined, 'a null forecast is not replaced by a station reading');
    f.current();
    const dial = f.window.document.querySelector('#liveTemperature .wv-temperature-dial');
    assert.equal(dial.querySelector('.wv-temperature-value').textContent, '99°', 'center retains actual observation');
    assert.deepEqual(Array.from(dial.querySelectorAll('.wv-dial-segment:not(.wv-dial-historical-observed)'), segment => [segment.dataset.startTime, Number(segment.dataset.airTemperature)]), [
      [iso(DAY), 23], [iso(DAY + HOUR), 23], [iso(DAY + 2 * HOUR), 32],
    ]);
    assert.ok(dial.querySelector('.wv-dial-historical-observed'), 'available past reports fill only the outer track gaps with observed styling');
    assert.equal(f.state().observedReports, 3, 'forecast intervals do not manufacture observation reports');
    assert.equal(reports.length, 2);
    const graph = f.window.document.querySelector('#currentConditionsGraphs .wg-hourly-graph');
    assert.equal(graph.dataset.start, iso(DAY));
    assert.equal(graph.dataset.end, iso(DAY + 24 * HOUR));
    assert.match(graph.getAttribute('aria-label'), /published NWS forecast/);
    assert.equal(graph.querySelector('.wg-precipitation-point').dataset.value, '0');
  } finally { f.close(); }
});

test('each missing hourly metric independently falls back to valid grid guidance while finite hourly zero retains priority', () => {
  const f = fixture();
  try {
    f.setHours([hourly(0, 45, null), hourly(1, null, 0), hourly(2, null, 101), hourly(3, null, null)]);
    f.setGrid({ temperature: gridSeries('wmoUnit:degC', [valid(0, 20), valid(1, 0), valid(2, null), valid(3, null)]),
      probabilityOfPrecipitation: gridSeries('wmoUnit:percent', [valid(0, 0), valid(1, 70), valid(2, 25), valid(3, null)]) });
    const periods = f.timeline();
    assert.equal(at(periods, 0).fahrenheit, 45);
    assert.equal(at(periods, 0).probabilityOfPrecipitation.value, 0);
    assert.match(at(periods, 0).forecastTemperatureSource, /hourly/);
    assert.match(at(periods, 0).forecastPrecipitationSource, /grid/);
    assert.equal(at(periods, 1).fahrenheit, 32);
    assert.equal(at(periods, 1).probabilityOfPrecipitation.value, 0, 'valid zero must not be replaced by grid70%');
    assert.match(at(periods, 1).forecastTemperatureSource, /grid/);
    assert.match(at(periods, 1).forecastPrecipitationSource, /hourly/);
    assert.equal(at(periods, 2).fahrenheit, null);
    assert.equal(at(periods, 2).probabilityOfPrecipitation.value, 25, 'invalid101% is not considered published guidance');
    assert.equal(at(periods, 3), undefined, 'both metrics missing remains unknown');
  } finally { f.close(); }
});

test('grid precipitation preserves0% but null, out-of-range, and unknown-unit values stay unknown', () => {
  const f = fixture();
  try {
    f.setHours([]);
    f.setGrid({ temperature: gridSeries('wmoUnit:degF', [valid(0, 32, 'PT4H')]),
      probabilityOfPrecipitation: gridSeries('wmoUnit:percent', [valid(0, 0), valid(1, null), valid(2, -1), valid(3, 101)]) });
    assert.deepEqual(f.timeline().map(period => period.probabilityOfPrecipitation.value), [0, null, null, null]);
    f.setGrid({ temperature: gridSeries('wmoUnit:degF', [valid(0, 32)]),
      probabilityOfPrecipitation: gridSeries('wmoUnit:unrecognized', [valid(0, 0)]) });
    assert.equal(at(f.timeline(), 0).probabilityOfPrecipitation.value, null);
  } finally { f.close(); }
});

test('advancing forecasts retains earlier guidance for Current and today’s Extended ring while hourly cards stay raw', () => {
  const f = fixture();
  try {
    f.setHours([hourly(0, 10, 0), hourly(1, 20, 10), hourly(2, 30, 20)]);
    f.setGrid({});
    assert.equal(f.timeline().length, 3);
    const advanced = [hourly(2, 35, 25), hourly(3, 40, 30)];
    f.setHours(advanced);
    const periods = f.timeline();
    assert.deepEqual(periods.map(period => period.fahrenheit), [10, 20, 35, 40]);
    assert.equal(f.state().cachedForecastHours, 4);
    assert.match(at(periods, 0).forecastTemperatureSource, /hourly forecast retained in memory/);
    assert.deepEqual(f.raw().map(period => period.startTime), advanced.map(period => period.startTime));
    const [extended] = f.days();
    assert.deepEqual(extended.hourly.map(period => period.sampleTime), [DAY + 2 * HOUR, DAY + 3 * HOUR]);
    assert.equal(extended.coverageHours, 4);
    f.current(); f.daily(); f.cards();
    const document = f.window.document;
    assert.equal(document.querySelectorAll('#liveTemperature .wv-dial-segment').length, 4);
    assert.equal(document.querySelectorAll('#extendedForecast .wv-dial-segment').length, 4, 'today’s daily ring retains real earlier forecast hours');
    assert.equal(document.querySelectorAll('#hourlyForecastCards .hourly-forecast-card').length, 2);
    for (const selector of ['#hourlyForecastGraphs', '#extendedForecast .daily-forecast-graphs']) {
      assert.deepEqual(Array.from(document.querySelectorAll(selector + ' .wg-temperature-point'), point => point.dataset.time), advanced.map(period => period.startTime));
    }
  } finally { f.close(); }
});

test('RAM history prunes at Central midnight rather than UTC and does not fabricate the new day', () => {
  const f = fixture(Date.parse('2026-11-20T23:30:00Z'));
  try {
    f.setHours([hourly(0, 10, 0), hourly(23, 20, 30), hourly(24, 35, 40)]);
    f.setGrid({});
    f.timeline();
    assert.equal(f.state().cachedForecastHours, 3);
    f.setHours([]);
    f.setNow(Date.parse('2026-11-21T00:05:00Z'));
    assert.equal(f.timeline().length, 2, 'UTC date change is still the same Central day');
    assert.equal(f.state().cachedForecastHours, 3, 'valid next-day guidance can be retained before midnight');
    f.setNow(Date.parse('2026-11-21T00:05:00-06:00'));
    const tomorrow = f.timeline();
    assert.equal(f.state().cachedForecastHours, 1, 'previous-day intervals are cleared while a real future publication remains valid');
    assert.deepEqual(tomorrow.map(period => [period.startTime, period.fahrenheit]), [[iso(DAY + 24 * HOUR), 35]]);
    assert.equal(f.days().length, 0, 'Extended still has no raw hourly data after its source window clears');
    f.setNow(Date.parse('2026-11-22T00:05:00-06:00'));
    assert.deepEqual(f.timeline(), []);
    assert.equal(f.state().cachedForecastHours, 0);
  } finally { f.close(); }
});

test('hourly graph points share raw card slots and timestamps without pulling retained earlier hours into the strip', () => {
  const f = fixture();
  try {
    f.setHours([hourly(0, -10, 10)]); f.setGrid({}); f.timeline();
    const raw = [hourly(4, 10, 0), hourly(5, null, null), hourly(7, 30, 20)];
    f.setHours(raw); f.timeline(); f.cards();
    const document = f.window.document;
    const cards = document.querySelectorAll('#hourlyForecastCards .hourly-forecast-card');
    assert.equal(cards.length, 3);
    const graph = document.querySelector('#hourlyForecastGraphs .wg-hourly-graph');
    assert.equal(graph.style.width, '420px', '132px cards plus two12px gaps');
    assert.deepEqual(Array.from(graph.querySelectorAll('.wg-temperature-point'), point => [point.dataset.time, Number(point.getAttribute('cx'))]), [
      [raw[0].startTime, 66], [raw[2].startTime, 354],
    ]);
    assert.deepEqual(Array.from(graph.querySelectorAll('.wg-time'), label => label.textContent), ['04:00', '05:00', '07:00']);
    assert.match(cards[0].querySelector('h3').textContent, /04:00/);
    assert.match(cards[1].querySelector('h3').textContent, /05:00/);
    assert.match(cards[2].querySelector('h3').textContent, /07:00/);
    assert.equal(graph.querySelectorAll('.wg-temperature').length, 2, 'unknown and missing actual hours remain broken series');
  } finally { f.close(); }
});


test('today’s Extended ring fills only genuine past observation gaps and preserves forecast extrema', () => {
  const f = fixture();
  try {
    f.setHours([hourly(12, 60, 10), hourly(13, 55, 20)]);
    f.setGrid({});
    const reports = [[-.1166666667, 30], [.8833333333, 32], [1.8833333333, 34], [5.8833333333, 40], [6.8833333333, 41], [13, 120]];
    f.set('history', { features: reports.map(([hour, value]) => ({ properties: {
      timestamp: iso(DAY + hour * HOUR), temperature: { value, unitCode: 'wmoUnit:degF' },
    } })) });
    const [day] = f.days();
    assert.equal(day.historicalObserved, true);
    const observed = day.segments.filter(segment => segment.sourceKind === 'observed');
    assert.ok(observed.length > 0);
    assert.equal(observed[0].start, DAY, 'real pre/post-midnight pair supplies the midnight color');
    assert.ok(observed.every(segment => segment.end <= NOW && segment.source === 'KCMI observations'));
    assert.ok(observed.every(segment => segment.sampleEnd - segment.sampleStart <= 90 * 60000));
    assert.ok(!observed.some(segment => segment.start >= DAY + 2 * HOUR && segment.start < DAY + 5 * HOUR), 'missing reports are never interpolated across a long gap');
    assert.equal(day.high.fahrenheit, 60);
    assert.equal(day.low.fahrenheit, 55, 'observed extremes never overwrite forecast H/L');
    f.daily();
    const arcs = Array.from(f.window.document.querySelectorAll('#extendedForecast .wv-dial-historical-observed'));
    assert.ok(arcs.length > 0);
    assert.ok(arcs.every(arc => arc.dataset.kind === 'observed' && arc.dataset.source === 'KCMI observations'));
    assert.ok(arcs.every(arc => arc.dataset.sampleStart && arc.dataset.sampleEnd));
    assert.ok(arcs.every(arc => /observed/i.test(arc.querySelector('title').textContent)));
    const ring = f.window.document.querySelector('#extendedForecast .wv-temperature-dial');
    assert.match(ring.getAttribute('aria-label'), /observed/i);
    const futureObserved = observed.filter(segment => segment.start >= NOW);
    assert.equal(futureObserved.length, 0);
    f.setGrid({ temperature: gridSeries('wmoUnit:degF', [valid(0, 25, 'PT3H')]) });
    const [withGrid] = f.days();
    assert.ok(withGrid.segments.filter(segment => segment.start < DAY + 3 * HOUR).every(segment => segment.sourceKind === 'forecast'), 'provided forecast intervals take precedence over observation fallback');
  } finally { f.close(); }
});


test('cold Current opening fills midnight-to-now from supplied observations without changing forecast extrema', () => {
  const f = fixture();
  try {
    f.setHours([hourly(12, 60, 20), hourly(13, 55, 30)]);
    f.setGrid({});
    f.set('history', { features: Array.from({ length: 14 }, (_, index) => ({ properties: {
      timestamp: iso(DAY + (index - 1) * HOUR), temperature: { value: 80 - index, unitCode: 'wmoUnit:degF' },
    } })) });
    f.set('observation', { properties: { timestamp: iso(NOW), temperature: { value: 67, unitCode: 'wmoUnit:degF' }, textDescription: 'Clear' } });
    f.current();
    const dial = f.window.document.querySelector('#liveTemperature .wv-temperature-dial');
    const observed = Array.from(dial.querySelectorAll('.wv-dial-historical-observed'));
    assert.ok(observed.length);
    assert.equal(observed[0].dataset.startTime, iso(DAY));
    assert.ok(observed.every(segment => Date.parse(segment.dataset.sampleEnd) <= NOW));
    assert.match(dial.getAttribute('aria-label'), /observed and forecast/);
    assert.equal(f.timeline().filter(period => period.fahrenheit === 60).length, 1);
    assert.ok(!f.timeline().some(period => period.fahrenheit > 60), 'observations never become forecast periods');
    assert.match(dial.textContent, /F\s*H\s*60°/);
    assert.match(dial.textContent, /F\s*L\s*55°/);
  } finally { f.close(); }
});

test('Current can show available observed history without inventing forecast high or low', () => {
  const f = fixture();
  try {
    f.setHours([]); f.setGrid({});
    f.set('history', { features: [-.2, .2, 1].map(hour => ({ properties: {
      timestamp: iso(DAY + hour * HOUR), temperature: { value: 40, unitCode: 'wmoUnit:degF' },
    } })) });
    f.current();
    const dial = f.window.document.querySelector('#liveTemperature .wv-temperature-dial');
    assert.equal(dial.querySelector('.wv-dial-historical-observed').dataset.startTime, iso(DAY));
    assert.ok(!dial.querySelector('.wv-dial-high') && !dial.querySelector('.wv-dial-low'));
    assert.ok(!f.timeline().length);
  } finally { f.close(); }
});
