import {
  normalizeAlerts,
  observationLifetime,
  validObservationTime,
  validateWeatherResource,
} from '../weather/animation-observation.js';
import { clear } from './state.js';

/** Project shared, verified CMPRI snapshots onto the wallpaper's current scene. */
export function receiveWeatherResources(subscribeWeather, onWeather, onStatus) {
  const latest = {observation:null, alerts:null};
  const state = {observation:'waiting', alerts:'waiting'};
  let changeTimer;
  let lastWeather;
  let closed = false;

  function publish() {
    clearTimeout(changeTimer);
    if (closed) return;
    const now = Date.now();
    const {observation, alerts} = latest;
    const current = observation && validObservationTime(observation.stamp,now);
    const active = normalizeAlerts(alerts?.data,alerts?.source,now);
    const next = {
      ...(current ? observation.data : clear),
      observationStamp:current ? observation.stamp : null,
      tornado:active.tornado,
      lightningAlert:active.lightning,
      warning:active.warning,
      boards:false,
      observationAvailable:Boolean(current),
    };
    const signature = JSON.stringify(next);
    if (signature !== lastWeather) {
      lastWeather = signature;
      onWeather(next);
    }
    onStatus({
      observation:{
        state:!current && observation ? 'stale' : state.observation,
        sourceTimestamp:observation?.stamp,
      },
      alerts:{state:state.alerts},
    });
    const nextChange = Math.min(active.nextChange,current ? observation.stamp+observationLifetime : Infinity);
    if (Number.isFinite(nextChange)) {
      changeTimer = window.setTimeout(publish,Math.max(25,nextChange-now+5));
    }
  }

  const unsubscribe = subscribeWeather((part,payload) => {
    if (closed) return;
    try {
      latest[part] = validateWeatherResource(part,payload);
      state[part] = 'live';
    } catch {
      // A failed read does not revoke a still-current observation or warning.
      state[part] = 'unavailable';
    }
    publish();
  });
  if (lastWeather === undefined) publish();
  return () => {
    closed = true;
    clearTimeout(changeTimer);
    unsubscribe();
  };
}
