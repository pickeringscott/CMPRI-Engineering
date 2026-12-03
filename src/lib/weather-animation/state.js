// Weather state shares one precipitation blend across falling particles and surfaces.
const types = ['rain', 'snow', 'freezingRain', 'sleet', 'hail', 'thunderstorm'];
const guideposts = {rain:0, snow:1, freezingRain:.5, sleet:.65, hail:.5, thunderstorm:0};
const allKinds = new Set(['clear', 'fog', 'mix', ...types]);
const clear = Object.freeze({
  kind:'clear', intensity:0, mix:0, snow:0, fog:0, lightning:0,
  tornado:false, boards:false, clouds:0, estimated:false, manual:false,
});
const clamp = value => Number.isFinite(Number(value)) ? Math.min(1, Math.max(0, Number(value))) : 0;
const ease = (from, to, seconds, halfLife) => to + (from-to) * Math.pow(.5, seconds/halfLife);
const smooth = value => { const x = clamp(value); return x*x*(3-2*x); };

function normalize(input = {}, manual = false) {
  if (!input || typeof input !== 'object') input = clear;
  const kind = input.kind === 'ice' ? 'freezingRain' : allKinds.has(input.kind) ? input.kind : 'clear';
  const weights = Object.fromEntries(types.map(type => [type, clamp(input.weights?.[type])]));
  const hasWeights = Object.values(weights).some(Boolean);
  const intensity = kind === 'fog' && !hasWeights ? 0 : clamp(input.intensity);
  const fog = clamp(input.fog);
  const lightning = clamp(input.lightning);
  const lightningAlert = manual ? 0 : clamp(input.lightningAlert);
  const tornado = input.tornado === true;
  const clouds = input.clouds == null ? (kind === 'clear' || kind === 'fog' ? 0 : .57) : clamp(input.clouds);
  const result = {
    kind, intensity, mix: kind === 'mix' ? clamp(input.mix) : guideposts[kind] ?? clamp(input.mix),
    snow:clamp(input.snow), fog, lightning, tornado, boards:manual && tornado && input.boards === true,
    clouds,
    estimated:!manual && input.estimated === true && intensity > 0, manual,
  };
  if (hasWeights && intensity > 0) result.weights = weights;
  if (!manual && input.snowReported === true) result.snowReported = true;
  if (lightningAlert > 0) result.lightningAlert = lightningAlert;
  return result;
}

function phaseWeights(weather) {
  const weights = Object.fromEntries(types.map(type => [type, 0]));
  if (weather.weights) {
    for (const type of types) weights[type] = weather.weights[type] || 0;
  } else if (weather.kind === 'mix') {
    const rain = 1-smooth(weather.mix*2);
    // Start mixing in flakes immediately above pure ice.
    const snow = clamp((weather.mix-.5)*2);
    weights.rain = weather.intensity*rain;
    weights.snow = weather.intensity*snow;
    weights.freezingRain = weather.intensity*Math.max(0, 1-rain-snow);
  } else if (types.includes(weather.kind)) weights[weather.kind] = weather.intensity;
  return weights;
}

function editWeather(base, changes) {
  const input = {...base, ...changes, estimated:false};
  if ('mix' in changes || ('intensity' in changes && base.intensity <= 0)) {
    input.kind = 'mix';
    delete input.weights;
  } else if ('intensity' in changes && base.weights) {
    if (input.intensity === 0) delete input.weights;
    else {
      const ratio = input.intensity / base.intensity;
      input.weights = Object.fromEntries(Object.entries(base.weights).map(([kind, amount]) => [kind, clamp(amount * ratio)]));
    }
  }
  if (input.intensity <= 0) {
    input.kind = input.fog > .02 ? 'fog' : input.lightning > .02 ? 'thunderstorm' : 'clear';
    delete input.weights;
  } else if (input.kind === 'clear' || input.kind === 'fog') {
    input.kind = 'mix';
  }
  return normalize(input, true);
}

function createTrack(snow = 0, ice = 0, snowGoal = null) {
  return {snow:clamp(snow), ice:clamp(ice), snowGoal:snowGoal == null ? null : clamp(snowGoal)};
}

function liquidMeltsSnow(weather) {
  const p = phaseWeights(weather);
  const rain = p.rain+p.thunderstorm;
  return rain > .012 && rain >= p.snow;
}

function releaseSnow(track, weather, visibleSnow) {
  const cover = clamp(visibleSnow);
  if (cover <= track.snow) return false;
  const liveCover = track.snowGoal ?? track.snow;
  track.snow = cover;
  track.snowGoal = phaseWeights(weather).snow > .009 || liquidMeltsSnow(weather) ? null : liveCover;
  return true;
}

function growCover(value, seconds, rate, runoff) {
  return clamp(value - (1/runoff - value) * Math.expm1(-rate*runoff*seconds));
}

function updateTrack(track, weather, seconds) {
  if (seconds <= 0) return;
  const p = phaseWeights(weather);
  const rain = p.rain+p.thunderstorm;
  const {snow, freezingRain:freeze} = p;
  if (liquidMeltsSnow(weather)) {
    track.snowGoal = null;
    track.snow = Math.max(0, track.snow - seconds*(.000095+rain*.00122));
  } else {
    let remaining = seconds;
    if (!weather.manual && snow > .009) track.snowGoal = null;
    if (track.snowGoal !== null) {
      const halfLife = track.snowGoal < track.snow ? 25 : .62;
      const difference = Math.abs(track.snow-track.snowGoal);
      const completion = Math.max(0,halfLife*Math.log2(difference/.001));
      const used = Math.min(seconds,completion);
      track.snow = ease(track.snow,track.snowGoal,used,halfLife);
      remaining -= used;
      if (completion <= seconds) {
        track.snow = track.snowGoal;
        if (weather.manual) remaining = 0;
        else track.snowGoal = null;
      }
    }
    if (snow > .009 && !weather.manual) {
      const rate = Math.max(0, Math.pow(snow,1.28)*.00058 - rain*.0003);
      track.snow = growCover(track.snow, remaining, rate, .53);
    } else if (snow <= .009) {
      track.snow = Math.max(0, track.snow - remaining*.000052);
    }
  }

  if (freeze > .012) {
    track.ice = growCover(track.ice, seconds, .0013*freeze+.000034, .58);
  } else if (track.ice > 0) {
    track.ice = Math.max(0, track.ice - seconds*(.000060+rain*.00032));
  }
}

function sanitizeRecord(record, now = Date.now()) {
  if (!record || typeof record !== 'object' || !record.weather ||
      !Number.isFinite(record.setAt) || !Number.isFinite(record.expiresAt) ||
      record.setAt > now+60_000 || record.expiresAt <= now ||
      record.expiresAt > now+7*24*60*60*1000 || record.expiresAt <= record.setAt) return null;
  const weather = normalize(record.weather, true);
  const start = record.surfaceStart;
  return {
    weather, setAt:record.setAt, expiresAt:record.expiresAt,
    surfaceStart:createTrack(start?.snow ?? weather.snow, start?.ice, liquidMeltsSnow(weather) ? null : start?.snowGoal),
  };
}

function trackForRecord(record, now = Date.now()) {
  if (!record) return null;
  const start = record.surfaceStart;
  const track = createTrack(start.snow, start.ice, start.snowGoal);
  updateTrack(track, record.weather, Math.min(7*86400,Math.max(0, (now-record.setAt)/1000)));
  return track;
}

export {
  clear, clamp, ease, normalize, editWeather, phaseWeights, createTrack,
  liquidMeltsSnow, releaseSnow, updateTrack, sanitizeRecord, trackForRecord,
};
