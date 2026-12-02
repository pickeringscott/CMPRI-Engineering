// Observation and official alert parsing shared by the weather animation and its refresh scheduler.
const minute = 60_000;
const mile = 1609.344;
const occasionalLightning = .32;
const frequentLightning = .8;
export const observationLifetime = 90 * minute;
const station = 'KCMI';
const point = [-88.251416, 40.138080];
const official = {
  observation: 'https://api.weather.gov/stations/KCMI/observations/latest',
  alerts: 'https://api.weather.gov/alerts/active?point=40.138080,-88.251416',
};
const clear = Object.freeze({kind: 'clear', intensity: 0, mix: 0, fog: 0, lightning: 0,
  clouds: 0, estimated: false, rateMmHour: null, rateBasis: null, visibilityMeters: null});
const cloudCoverage = {CLR: 0, SKC: 0, FEW: .18, SCT: .44, BKN: .77, OVC: 1};
const tokens = {DZ: 'rain', RA: 'rain', SN: 'snow', SG: 'snow', IC: 'snow', PL: 'sleet',
  GR: 'hail', GS: 'sleet', FG: 'fog', BR: 'mist', UP: null, FC: null, FU: null, VA: null,
  DU: null, SA: null, HZ: null, PY: null, PO: null, SQ: null, SS: null, DS: null};
const types = {rain: 'rain', drizzle: 'rain', snow: 'snow', snow_grains: 'snow', ice_crystals: 'snow',
  ice_pellets: 'sleet', snow_pellets: 'sleet', hail: 'hail', fog: 'fog', fog_mist: 'fog',
  mist: 'mist', thunderstorms: 'thunderstorm', thunderstorm: 'thunderstorm', lightning:'thunderstorm'};
const strength = {trace:.10, light:.26, moderate:.49, heavy:.84, downpour:.92};
const guideposts = {rain:0, snow:1, freezingRain:.5, sleet:.65, hail:.5};
const rateNames = {rain:['rainfallRate','rainRate'], snow:['snowfallRate','snowRate'],
  freezingRain:['freezingRainRate'], sleet:['sleetRate','icePelletRate'], hail:['hailRate']};
const clamp = (value, low = 0, high = 1) => Math.min(high, Math.max(low, value));
const text = value => typeof value === 'string' ? value.trim() : '';
const lower = value => text(value).toLowerCase();
const time = value => typeof value === 'string' ? Date.parse(value) : NaN;
const record = value => value && typeof value === 'object' && !Array.isArray(value) ? value : null;

function lightningReport(value, localAlert = false) {
  const description = lower(value);
  if (localAlert) {
    return /\bfrequent\s+lightning\b/.test(description) && !/\b(?:no|not)\s+frequent\s+lightning\b/.test(description) ? frequentLightning : 0;
  }
  return /\b(?:thunderstorms?|some\s+lightning)\b/.test(description) ? occasionalLightning : 0;
}

function metarPhenomena(code, report, smallHail) {
  const raw = text(code).toUpperCase();
  const matched = /^([+-]|VC)?(MI|PR|BC|DR|BL|SH|TS|FZ)?((?:[A-Z]{2}){0,3})$/.exec(raw);
  if (!matched || !raw) return false;
  const [, sign, descriptor, body] = matched;
  const pairs = body.match(/.{2}/g) || [];
  if ((!pairs.length && descriptor !== 'TS') || pairs.some(pair => !Object.hasOwn(tokens, pair))) return false;
  const level = sign === '+' ? 'heavy' : sign === '-' ? 'light' : 'moderate';
  if (descriptor === 'TS') report('thunderstorm', level, sign === 'VC');
  for (const pair of pairs) {
    if ((descriptor === 'BL' || descriptor === 'DR') && pair === 'SN') continue;
    const kind = descriptor === 'FZ' && (pair === 'RA' || pair === 'DZ') ? 'freezingRain' :
      pair === 'GS' && smallHail ? 'hail' : tokens[pair];
    if (kind) report(kind, level, sign === 'VC');
  }
  return true;
}

function descriptionPhenomena(description, report) {
  const value = lower(description).replace(/[-/]/g, ' ');
  const phrases = /\b(freezing\s+(?:rain|drizzle)|(?:snow\s+)?flurr(?:y|ies)|sprinkles?|downpours?|small hail|hail|ice pellets|snow pellets|sleet|ice crystals|(?:blowing|drifting) snow|snow(?: showers)?|(?:rain\s+)?showers|rain|drizzle|thunderstorms?|t storms?|fog mist|fog|mist)\b/g;
  const matches = [...value.matchAll(phrases)];
  for (const [index, match] of matches.entries()) {
    const phrase = match[0];
    const previous = matches[index-1];
    const prefix = value.slice(previous ? previous.index+previous[0].length : 0,match.index);
    const after = value.slice(match.index+phrase.length,matches[index+1]?.index ?? value.length);
    const nearby = /\b(?:vicinity|nearby|in the distance)\b/.test(prefix) ||
      /^\s*(?:in (?:the )?vicinity|nearby|in the distance)\b/.test(after);
    if (/^(?:blowing|drifting) snow$/.test(phrase)) continue;
    const downpour = phrase.startsWith('downpour');
    const trace = phrase.includes('flurr') || phrase.startsWith('sprinkle');
    const level = downpour ? 'downpour' : trace ? 'trace' : /\bheavy\b/.test(prefix) ? 'heavy' :
      /\blight\b/.test(prefix) || phrase.includes('drizzle') ? 'light' : 'moderate';
    const kind = phrase.startsWith('freezing') ? 'freezingRain' :
      phrase.includes('hail') ? 'hail' :
      /^(?:ice pellets|snow pellets|sleet)$/.test(phrase) ? 'sleet' :
      /^(?:snow|flurr|ice crystals)/.test(phrase) ? 'snow' :
      /^(?:thunderstorm|t storm)/.test(phrase) ? 'thunderstorm' :
      phrase.startsWith('fog') ? 'fog' : phrase === 'mist' ? 'mist' : 'rain';
    report(kind, level, nearby);
  }
}

function visibilityMeters(measurement) {
  if (!validMeasurement(measurement)) return null;
  const unit = lower(measurement.unitCode || measurement.unit).split(':').at(-1);
  const multiplier = {m: 1, meter: 1, km: 1000, mi: mile, mile, 'mi_us': mile, 'mi_stat': mile, ft: .3048}[unit];
  return multiplier ? measurement.value * multiplier : null;
}

function validMeasurement(entry) {
  return record(entry) && Number.isFinite(entry.value) && entry.value >= 0 &&
    !['X', 'Q', 'B', 'T'].includes(text(entry.qualityControl).toUpperCase());
}

function amountInMm(entry, isRate) {
  if (!validMeasurement(entry)) return null;
  const unit = lower(entry.unitCode || entry.unit).split(':').at(-1).replace(/^\[in_i\]/, 'in').replace(/\s/g, '');
  if (isRate && unit === 'kg_m-2_s-1') return entry.value * 3600;
  if (isRate && unit === 'kg_m-2_h-1') return entry.value;
  const match = /^(mm|cm|m|in|inch)(?:(_h-1|h-1|\/h|\/hr|\/hour|perhour|_s-1|s-1|\/s))?$/.exec(unit);
  if (!match || Boolean(match[2]) !== isRate) return null;
  const factor = {mm: 1, cm: 10, m: 1000, in: 25.4, inch: 25.4}[match[1]];
  return entry.value * factor * (match[2]?.includes('s') ? 3600 : 1);
}

function firstRate(observation, names, basis) {
  for (const name of names) {
    const value = amountInMm(observation[name],true);
    if (value !== null) return {value, basis:basis ?? (name.startsWith('snow') ? 'snow depth rate' : 'reported rate')};
  }
  return null;
}

function hourlyRate(quantity, basis, estimated = false) {
  const value = amountInMm(quantity,false);
  // A zero hourly total is not an instantaneous report that falling weather stopped.
  return value > 0 ? {value,basis,estimated} : null;
}

function observedSnowDepth(observation) {
  for (const field of ['snowDepth','snowOnGround','snowDepthOnGround']) {
    const amount = amountInMm(observation[field],false);
    if (amount !== null) return {snow:clamp(amount/180), snowReported:true};
  }
  return {};
}

function rateStrength(value, kind, basis) {
  if (value === 0) return 0;
  const scale = basis.startsWith('snow depth') ? 12 : kind === 'snow' ? 2 : 5;
  return .12+.88*(1-Math.exp(-value/scale));
}

function cloudAmount(observation, wet, lightning) {
  const percent = observation.cloudCoverPercent ?? observation.cloudCoverPercentage;
  if (Number.isFinite(percent) && percent >= 0 && percent <= 100) return percent/100;
  const reported = observation.cloudCover ?? observation.cloudCoverage ?? percent;
  if (validMeasurement(reported)) {
    const unit = lower(reported.unitCode || reported.unit).split(':').at(-1);
    if (['percent','%'].includes(unit) && reported.value <= 100) return reported.value/100;
  }
  const layers = Array.isArray(observation.cloudLayers) ? observation.cloudLayers : [];
  const known = layers.map(layer => cloudCoverage[text(layer?.amount).toUpperCase()]).filter(Number.isFinite);
  if (known.length) return Math.max(...known);
  const description = lower(observation.textDescription);
  if (/overcast|cloudy/.test(description)) return /partly/.test(description) ? .45 : /mostly/.test(description) ? .77 : 1;
  if (/mostly clear|few clouds/.test(description)) return .18;
  if (/partly sunny|scattered clouds/.test(description)) return .44;
  if (lightning > 0) return .85;
  if (wet) return .68;
  return 0;
}

export function normalizeObservation(observation, hourlyForecast = null) {
  if (!record(observation)) return {...clear};
  const found = new Map();
  const smallHail = /\bsmall[ -]+hail\b/i.test(text(observation.textDescription));
  let lightning = lightningReport(observation.textDescription);
  const report = (kind, level, nearby) => {
    if (kind === 'thunderstorm') lightning = occasionalLightning;
    else if (!nearby) found.set(kind, Math.max(found.get(kind) || 0, strength[level] ?? strength.moderate));
  };
  const structured = Array.isArray(observation.presentWeather) ? observation.presentWeather : [];
  for (const entry of structured) {
    if (!record(entry)) continue;
    const raw = text(entry.rawString).toUpperCase();
    const decoded = metarPhenomena(raw, (kind, level, nearby) => report(kind, level, nearby || entry.inVicinity), smallHail);
    if (decoded) continue;
    const weather = lower(entry.weather), modifier = lower(entry.modifier);
    if (!Object.hasOwn(types, weather)) continue;
    if (weather === 'snow' && ['blowing', 'low_drifting'].includes(modifier)) continue;
    const kind = modifier === 'freezing' && types[weather] === 'rain' ? 'freezingRain' :
      weather === 'snow_pellets' && smallHail ? 'hail' : types[weather];
    report(kind, lower(entry.intensity), entry.inVicinity);
  }
  const metar = text(observation.rawMessage).split(/\bRMK\b/i)[0];
  for (const code of metar.split(/\s+/)) {
    metarPhenomena(code, report, smallHail);
  }
  descriptionPhenomena(observation.textDescription, (kind, level, nearby) => {
    if (kind === 'thunderstorm' && lightning) return;
    if (kind === 'mist' && found.has('fog')) return;
    if (!found.has(kind)) report(kind, level, nearby);
  });

  const visibility = visibilityMeters(observation.surfaceVisibility) ?? visibilityMeters(observation.visibility);
  const fogReported = found.has('fog');
  const fog = fogReported && visibility !== null ? clamp(1-visibility/mile) : 0;
  const otherObscuration = fogReported || found.has('mist') ||
    /\b(?:smoke|haze|dust|sand|(?:blowing|drifting) snow)\b/i.test(text(observation.textDescription)) ||
    /\b(?:FU|HZ|DU|SA|BLSN|DRSN)\b/i.test([metar,...structured.map(entry => text(entry?.rawString))].join(' '));
  const visibilityWeight = !otherObscuration && visibility !== null ? clamp(1-visibility/(3*mile)) : 0;
  const wetTypes = [...found.keys()].filter(kind => Object.hasOwn(guideposts,kind));
  const generic = wetTypes.length ? firstRate(observation,['precipitationRate','precipitationIntensity']) ??
    firstRate(observation,['radarPrecipitationRate','radarDerivedPrecipitationRate'],'radar-derived rate') : null;
  const measuredHourly = wetTypes.length ? hourlyRate(observation.precipitationLastHour,'measured one-hour amount') : null;
  const forecastGeneric = wetTypes.length ? hourlyRate(hourlyForecast?.precipitation,'hourly forecast amount',true) : null;
  const weights = {};
  const scaleTotal = wetTypes.reduce((sum,kind) => sum+found.get(kind),0);
  let estimated = false;
  let diagnosticRate = generic;
  for (const type of wetTypes) {
    const specific = firstRate(observation,rateNames[type]);
    const specificHourly = type === 'snow' ?
      hourlyRate(observation.snowfallLastHour,'snow depth measured one-hour amount') :
      type === 'rain' ? hourlyRate(observation.rainfallLastHour,'measured one-hour rain amount') : null;
    const forecastSpecific = type === 'snow' ? hourlyRate(hourlyForecast?.snow,'snow depth hourly forecast amount',true) :
      type === 'rain' ? hourlyRate(hourlyForecast?.rain,'hourly forecast rain amount',true) : null;
    const rate = specific ?? generic ?? specificHourly ?? measuredHourly ?? forecastSpecific ?? forecastGeneric;
    diagnosticRate ??= rate;
    const shared = rate && (rate === generic || rate === measuredHourly || rate === forecastGeneric);
    const fraction = shared ? found.get(type)/scaleTotal : 1;
    const base = rate ? rateStrength(rate.value*fraction,type,rate.basis) : found.get(type);
    weights[type] = base > 0 && (type === 'rain' || type === 'snow') ?
      base+(1-base)*visibilityWeight*.42 : base;
    if (!rate || rate.estimated) estimated = true;
  }
  const intensity = Math.max(0,...Object.values(weights));
  const weightSum = Object.values(weights).reduce((sum,amount) => sum+amount,0);
  const mix = weightSum > 0 ? wetTypes.reduce((sum,type) => sum+weights[type]*guideposts[type],0)/weightSum :
    guideposts[wetTypes[0]] ?? 0;
  const wet = wetTypes.length > 1 ? 'mix' : wetTypes[0];
  const kind = lightning && (!wet || wet === 'rain') ? 'thunderstorm' : wet || (fogReported ? 'fog' : 'clear');
  return {
    kind, intensity, mix, ...(wetTypes.length ? {weights} : {}), ...observedSnowDepth(observation),
    fog, lightning, clouds:cloudAmount(observation,wet,lightning), estimated,
    rateMmHour:diagnosticRate?.value ?? null, rateBasis:diagnosticRate?.basis ?? null,
    visibilityMeters:visibility,
  };
}

function ringPosition(location, ring) {
  if (!Array.isArray(ring) || ring.length < 4 || ring.some(coordinate => !Array.isArray(coordinate) ||
    !Number.isFinite(coordinate[0]) || !Number.isFinite(coordinate[1]))) return -1;
  const [x, y] = location;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [a, b] = ring[i], [c, d] = ring[j];
    const cross = (x - a) * (d - b) - (y - b) * (c - a);
    if (Math.abs(cross) < 1e-10 && x >= Math.min(a, c) - 1e-10 && x <= Math.max(a, c) + 1e-10 &&
      y >= Math.min(b, d) - 1e-10 && y <= Math.max(b, d) + 1e-10) return 2;
    if ((b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a) inside = !inside;
  }
  return inside ? 1 : 0;
}

function geometryCoversPoint(geometry, location = point) {
  const polygonCovers = polygon => {
    if (!Array.isArray(polygon) || !polygon.length) return false;
    const [outer, ...holes] = polygon.map(ring => ringPosition(location, ring));
    return outer > 0 && !holes.some(hole => hole < 0 || hole === 1);
  };
  if (geometry?.type === 'Polygon') return polygonCovers(geometry.coordinates);
  return geometry?.type === 'MultiPolygon' && Array.isArray(geometry.coordinates) && geometry.coordinates.some(polygonCovers);
}

export function officialPoint(source) {
  try {
    const url = new URL(source);
    const points = url.searchParams.getAll('point');
    const values = (points[0] || '').split(',').map(Number);
    return url.origin === 'https://api.weather.gov' && url.pathname === '/alerts/active' && !url.hash && !url.username &&
      !url.password && [...url.searchParams.keys()].length === 1 && points.length === 1 && values.length === 2 &&
      values[0] === point[1] && values[1] === point[0];
  } catch { return false; }
}

function identifier(value) {
  const fragment = text(value).split('/alerts/').at(-1);
  try { return decodeURIComponent(fragment); } catch { return fragment; }
}

function alertIds(feature) {
  return [feature.id, feature.properties.id, feature.properties['@id']].map(identifier).filter(Boolean);
}

function referenceIds(references) {
  const values = Array.isArray(references) ? references : text(references).split(/\s+/);
  return values.flatMap(value => typeof value === 'string' ? value.split(',') : [value?.identifier, value?.id, value?.['@id']])
    .map(identifier).filter(Boolean);
}

export function normalizeAlerts(features, source, now = Date.now()) {
  const pending = new Set(), superseded = new Set(), active = [];
  let lightning = 0;
  const valid = Array.isArray(features) ? features.filter(feature => record(feature?.properties) &&
    lower(feature.properties.status) === 'actual') : [];
  for (const feature of valid) {
    const {properties} = feature;
    const begins = time(properties.effective);
    const message = lower(properties.messageType);
    if (!['cancel', 'update'].includes(message) || (Number.isFinite(begins) && begins > now)) continue;
    const self = alertIds(feature);
    for (const id of referenceIds(properties.references)) if (message === 'cancel' || !self.includes(id)) superseded.add(id);
  }
  for (const feature of valid) {
    const {properties: p, geometry} = feature;
    if (lower(p.messageType) === 'cancel' || alertIds(feature).some(id => superseded.has(id))) continue;
    if (geometry == null ? !officialPoint(source) : !geometryCoversPoint(geometry)) continue;
    const event = text(p.event);
    if (!event) continue;
    const begins = time(p.effective), issued = time(p.sent);
    const expires = [time(p.expires), time(p.ends)].filter(Number.isFinite);
    if (!expires.length || Math.min(...expires) <= now) continue;
    const until = Math.min(...expires);
    const starts = Number.isFinite(begins) ? begins : Number.isFinite(issued) ? issued : 0;
    if (starts > now) { if (starts < until) pending.add(starts); continue; }
    pending.add(until);
    lightning = Math.max(lightning,...[event,p.headline,p.description].map(value => lightningReport(value,true)));
    active.push({event, until, id: alertIds(feature)[0] || `${event}-${until}`, issued: Number.isFinite(issued) ? issued : starts});
  }
  const severity = event => /^tornado warning$/i.test(event) ? 5 : /thunderstorm warning$/i.test(event) ? 4 :
    /warning$/i.test(event) ? 3 : /watch$/i.test(event) ? 2 : /advisory$/i.test(event) ? 1 : 0;
  const alerts = active.sort((a, b) => severity(b.event) - severity(a.event) || b.issued - a.issued);
  const tornado = alerts.some(alert => /^tornado warning$/i.test(alert.event));
  return {tornado, lightning, warning: alerts[0]?.event || '', alertList: alerts, nextChange: Math.min(...pending)};
}

export function validObservationTime(timestamp, now) {
  return Number.isFinite(timestamp) && timestamp <= now + 5 * minute && now - timestamp < observationLifetime;
}

export function validateWeatherResource(part, payload, now = Date.now()) {
  const wrapped = record(payload?.resources?.[part]);
  if (!wrapped) throw new Error('CMPRI did not return the weather resource.');
  const source = wrapped.source;
  if (wrapped.status !== 'live') throw new Error(wrapped.error || `CMPRI reported ${wrapped.status || 'unavailable'} weather.`);
  const data = wrapped.data;
  if (part === 'alerts') {
    if (!Array.isArray(data?.features) || !officialPoint(source)) throw new Error('No verified NWS point alert collection.');
    return {data: data.features, source, stamp: time(data.updated)};
  }
  const properties = record(data?.properties);
  if (source !== official.observation || !properties || (properties.stationId && properties.stationId !== station)) {
    throw new Error('No verified NWS KCMI observation.');
  }
  const stamp = time(properties.timestamp || wrapped?.sourceTimestamp);
  if (!validObservationTime(stamp, now)) throw new Error('The KCMI report is no longer current.');
  return {data: normalizeObservation(properties,payload.hourlyPrecipitation), source, stamp};
}
