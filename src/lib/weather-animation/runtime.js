import {
  clear, normalize, editWeather, clamp, ease, createTrack, liquidMeltsSnow,
  releaseSnow, updateTrack, sanitizeRecord, trackForRecord,
} from './state.js';
import { AstronomicalSky } from './sky.js';
import { WeatherEffects } from './effects.js';
import { drawSurfaces } from './surfaces.js';
import { mountRoofLights } from './lights.js';
import { receiveWeatherResources } from './live-resources.js';

/**
 * @param {HTMLElement} root
 * @param {{
 *   userId?: string,
 *   hotelId?: string,
 *   canEdit?: boolean,
 *   enableTesting?: boolean,
 *   createControls?: typeof import('./controls.js').createWeatherControls,
 *   getWidgetCanvas?: () => HTMLCanvasElement | null,
 *   subscribeWeather: typeof import('../weather/live-weather-store').subscribeLiveWeather,
 *   subscribePublishedWeather?: typeof import('../weather/live-weather-store').subscribePublishedWeather,
 *   onOfficialAlert?: (event: string) => void,
 *   publishWeather?: typeof import('../weather/weather-publication-client').publishWeatherOverride,
 *   removeWeather?: typeof import('../weather/weather-publication-client').removeWeatherOverride,
 * }} options
 * @returns {() => void}
 */
export function mountDesktopWeather(root, {
  hotelId, canEdit = false, enableTesting = false, getWidgetCanvas, subscribeWeather, createControls,
  subscribePublishedWeather, publishWeather, removeWeather, onOfficialAlert,
}) {
  const width = 1920;
  const height = 1080;
  const skyHeight = 628;
  const element = id => root.querySelector('#'+id);
  const canvas = id => element(id).getContext('2d');
  const sky = canvas('seasonal-sky');
  const rear = canvas('seasonal-rear');
  const surfaces = canvas('seasonal-surfaces');
  const front = canvas('seasonal-front');
  const weatherLayers = [[sky,skyHeight],[rear,skyHeight],[front,height]];
  if (!sky || !rear || !surfaces || !front) throw new Error('Desktop weather requires a Canvas 2D context.');
  const stage = element('seasonal-stage');
  const scene = element('seasonal-scene');
  const listeners = new AbortController();
  const photo = element('seasonal-photo');
  const estimated = element('seasonal-estimated');
  const status = element('seasonal-status');
  const icons = element('seasonal-weather-icons');
  const playback = element('seasonal-weather-playback');
  scene.removeAttribute('data-weather-ready');
  scene.removeAttribute('data-lights-ready');
  scene.classList.remove('stopped','weather-paused');
  scene.classList.add('all-on');
  if (playback) {
    playback.classList.remove('is-paused');
    playback.setAttribute('aria-label','Pause weather');
    playback.title = 'Pause weather';
  }
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const astronomy = new AstronomicalSky();
  const effects = new WeatherEffects();
  // Drafts stay in this mount. Only the confirmed server publication is shared.
  const surfaceKey = 'cmpri:desktop-weather:surface:v2:champaign';
  const testDefaults = {sunPosition:null, moonPosition:null, moonPhase:null};
  let tests = {...testDefaults};
  let live = clear;
  let lastReportedDepthAt = null;
  let haveObservation = false;
  let statusState;
  let controls = null;
  let draft = null;
  let expiresTimer = 0;
  let published = null;
  let publishedTrack = null;
  let liveTrack = loadLiveCover();
  let advancedAt = Date.now();
  let coverTimer = 0;
  let idleTimer = null;
  let previousDrawQuiet = false;
  const visual = {clouds:0, fog:0, lightning:0, snow:0, ice:0};
  let surfaceSignature = '0,0';
  let lastDraw = null;
  let nextDraw = null;
  let lastSurfacePaint = -Infinity;
  let rearWasDrawn = false;
  let frontWasDrawn = false;
  const frameInterval = 1000/30;
  const qualitySteps = [1,.82,.68,.55];
  let qualityIndex = 0;
  let renderTime = 0;
  let frameTime = frameInterval;
  let overloadedFrames = 0;
  let fastFrames = 0;
  let frame = null;
  let active = true;
  let disposed = false;
  let playing = true;
  let elapsed = 0;
  let initialFrame = true;
  let photoDecoded = false;
  let photoPresented = false;
  let stopLights;
  let lastWidgetFrame;
  let lastPhotoLight = 1;

  function readLocal(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); }
    catch { return null; }
  }

  function writeLocal(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch { return false; }
  }

  function loadLiveCover() {
    const saved = readLocal(surfaceKey) ?? (hotelId ? readLocal(`cmpri:desktop-weather:surface:v1:${hotelId}`) : null);
    const now = Date.now();
    if (!Number.isFinite(saved?.at) || saved.at > now || now - saved.at > 7*86400_000) return createTrack();
    const cover = createTrack(saved.snow,saved.ice,saved.snowGoal);
    const age = (now-saved.at)/1000;
    const trustedDuration = Math.min(age, Math.max(0, (Number(saved.validUntil)-saved.at)/1000 || 0));
    updateTrack(cover, normalize(saved.weather), trustedDuration);
    updateTrack(cover, clear, age-trustedDuration);
    return cover;
  }

  function persistLiveCover() {
    const stamp = statusState?.observation?.sourceTimestamp;
    const validUntil = haveObservation ? Math.min(Date.now()+90*60_000, (stamp ?? Date.now())+90*60_000) : 0;
    writeLocal(surfaceKey,{at:advancedAt,...liveTrack,weather:live,validUntil});
  }

  function advanceTracks(now = Date.now()) {
    const seconds = Math.max(0,(now-advancedAt)/1000);
    advancedAt = now;
    if (seconds === 0) return;
    updateTrack(liveTrack,live,seconds);
    if (publishedTrack && published) updateTrack(publishedTrack,published.weather,seconds);
    if (draft) updateTrack(draft.track,draft.weather,seconds);
  }

  function layout() {
    const magnification = Math.max(scene.clientWidth/width,scene.clientHeight/height) || 1;
    stage.style.setProperty('--stage-scale',String(magnification));
    stage.setAttribute('data-weather-layout','');
    const viewWidth = scene.clientWidth/magnification;
    const viewHeight = scene.clientHeight/magnification;
    astronomy.setViewport({
      left:(width-viewWidth)/2, top:(height-viewHeight)/2,
      right:(width+viewWidth)/2, bottom:(height+viewHeight)/2,
    });
    wakeWeather();
  }
  const resize = new ResizeObserver(layout);
  resize.observe(scene);
  layout();

  function photographReady() {
    if (disposed || !photo.naturalWidth) return;
    photoDecoded = true;
    updateDrawing();
  }

  function activeTrack() {
    return draft?.track || publishedTrack || liveTrack;
  }

  function activeWeather() {
    const selected = draft?.weather || published?.weather || live;
    if (!live.tornado || selected === live) return selected;
    return {...selected, tornado:true, clouds:Math.max(selected.clouds,.94)};
  }

  function baseWeather() {
    return published?.weather || live;
  }

  function currentControls() {
    return {...baseWeather(),snow:publishedTrack?.snow ?? liveTrack.snowGoal ?? liveTrack.snow};
  }

  function resetControls() {
    draft = null;
    tests = {...testDefaults};
    controls?.setCurrent(currentControls());
    updateStatus();
  }

  function scheduleExpiry() {
    clearTimeout(expiresTimer);
    if (published) expiresTimer = setTimeout(expire, Math.max(0,published.expiresAt-Date.now())+10);
  }

  function releaseVisibleSnow() {
    if ((draft || published) && !initialFrame && releaseSnow(liveTrack,live,visual.snow)) {
      persistLiveCover();
    }
  }

  function expire() {
    if (!published || published.expiresAt > Date.now()) {
      scheduleExpiry();
      return;
    }
    applyPublication(null);
  }

  function updateEstimate() {
    if (!estimated) return;
    const base = activeWeather();
    estimated.hidden = !(base.estimated && base.intensity > .006);
  }

  function updateStatus() {
    const sourceState = statusState?.observation?.state;
    let message = 'Following live Champaign conditions.';
    if (sourceState === 'stale' || sourceState === 'unavailable') {
      message = 'The latest Champaign observation is unavailable or stale.';
    } else if (!haveObservation) {
      message = 'Waiting for live Champaign conditions.';
    }
    if (draft) message = 'Showing a desktop weather draft.';
    else if (published) message = 'Showing the published desktop weather override.';
    if (status && status.textContent !== message) status.textContent = message;
    updateEstimate();
    wakeWeather();
  }

  function onFeedWeather(data) {
    if (!data || typeof data !== 'object') return;
    onOfficialAlert?.(typeof data.warning === 'string' ? data.warning : '');
    advanceTracks();
    const next = normalize(data);
    const depthAt = Number.isFinite(data.observationStamp) ? data.observationStamp : null;
    if (next.snowReported && (!haveObservation || !live.snowReported || next.snow !== live.snow ||
        (depthAt !== null && depthAt !== lastReportedDepthAt))) {
      if (liveTrack.snowGoal !== null && next.snow < liveTrack.snow) {
        liveTrack.snowGoal = next.snow;
      } else {
        liveTrack.snow = next.snow;
        liveTrack.snowGoal = null;
      }
      lastReportedDepthAt = depthAt;
    }
    haveObservation = data.observationAvailable !== false;
    live = next;
    if (draft && !published) onDraftChange(draft.changes);
    controls?.setCurrent(currentControls(), {preserveDraft:true});
    updateStatus();
  }

  function onFeedStatus(snapshot) {
    statusState = snapshot;
    updateStatus();
  }

  function onDraftChange(changes) {
    if (!canEdit) return;
    advanceTracks();
    if (!changes) {
      draft = null;
      updateStatus();
      return;
    }
    const weather = editWeather(baseWeather(), changes);
    if (!draft) {
      const initial = activeTrack();
      draft = {track:createTrack(initial.snow, initial.ice, initial.snowGoal), changes:{}};
    }
    const wasMelting = draft.weather && liquidMeltsSnow(draft.weather);
    const melting = liquidMeltsSnow(weather);
    if (melting) draft.track.snowGoal = null;
    else if ('snow' in changes && (changes.snow !== draft.changes.snow || wasMelting)) {
      draft.track.snowGoal = changes.snow;
    }
    draft.weather = weather;
    draft.changes = changes;
    updateStatus();
  }

  async function onPublish(changes, expiresAt) {
    const setAt = Date.now();
    if (!canEdit || !publishWeather || !Number.isFinite(expiresAt) || expiresAt-setAt < 60_000 || expiresAt-setAt > 24*60*60_000) return false;
    advanceTracks(setAt);
    let weather = draft?.weather || editWeather(baseWeather(),changes);
    if (!published && live.tornado && !('tornado' in changes)) {
      weather = {...weather,tornado:false,boards:false};
    }
    const record = sanitizeRecord({
      weather, setAt, expiresAt, surfaceStart:activeTrack(),
    }, setAt);
    if (!record) return false;
    const confirmed = await publishWeather(record);
    if (!disposed && !subscribePublishedWeather) applyPublication(confirmed);
    return true;
  }

  async function onRemove() {
    if (!canEdit || !removeWeather) return false;
    await removeWeather();
    if (!disposed) {
      if (!subscribePublishedWeather) applyPublication(null);
      resetControls();
    }
    return true;
  }

  if (canEdit && icons && createControls) {
    controls = createControls({
      mount:root, iconMount:icons, enableTesting, getCurrent:currentControls,
      onDraftChange, onPublish, onRemove,
      onTestChange:next => {
        if (!canEdit) return;
        tests = {
          sunPosition:next.sunPosition == null ? null : clamp(next.sunPosition),
          moonPosition:next.moonPosition == null ? null : clamp(next.moonPosition),
          moonPhase:next.moonPhase == null ? null : clamp(next.moonPhase),
        };
        updateEstimate();
        wakeWeather();
      },
    });
  }

  function applyPublication(record) {
    const current = sanitizeRecord(record);
    if (!current && !published) return;
    if (current && JSON.stringify(current) === JSON.stringify(published)) return;
    advanceTracks();
    if (!current && published) releaseVisibleSnow();
    published = current;
    publishedTrack = trackForRecord(published);
    scheduleExpiry();
    if (!published) resetControls();
    else {
      if (draft) onDraftChange(draft.changes);
      controls?.setCurrent(currentControls(),{preserveDraft:true});
      updateStatus();
    }
  }

  function resizeWeatherLayers() {
    const scale = qualitySteps[qualityIndex];
    for (const [context,logicalHeight] of weatherLayers) {
      const layer = context.canvas;
      const pixelWidth = Math.round(width*scale);
      const pixelHeight = Math.round(logicalHeight*scale);
      if (layer.width !== pixelWidth) layer.width = pixelWidth;
      if (layer.height !== pixelHeight) layer.height = pixelHeight;
      context.setTransform(pixelWidth/width,0,0,pixelHeight/logicalHeight,0,0);
    }
  }

  function adjustDrawingBudget(cost, interval) {
    renderTime += (cost-renderTime)*.17;
    if (interval <= 0) return;
    frameTime += (Math.min(interval,160)-frameTime)*.14;
    const overloaded = renderTime > 13 || frameTime > 43;
    const headroom = renderTime < 7 && frameTime < 36;
    overloadedFrames = overloaded ? overloadedFrames+1 : 0;
    fastFrames = headroom ? fastFrames+1 : 0;
    if (overloadedFrames >= 10 && qualityIndex < qualitySteps.length-1) {
      qualityIndex++;
    } else if (fastFrames >= 110 && qualityIndex > 0) {
      qualityIndex--;
    } else return;
    overloadedFrames = 0;
    fastFrames = 0;
    // Resize at the start of the next rendered frame so the previous
    // frame stays visible until each reallocated layer has fresh pixels.
  }

  let paintedQuality = -1;
  function canDraw() {
    return active && !disposed && playing && photoDecoded && !document.hidden;
  }

  function presentWidget(timestamp) {
    if (!canDraw() || !scene.hasAttribute('data-weather-ready') || timestamp === lastWidgetFrame) return;
    const target = getWidgetCanvas?.();
    if (!target) return;
    const context = target.getContext('2d');
    if (!context) return;
    lastWidgetFrame = timestamp;
    const scale = Math.max(target.width/width,target.height/height);
    const left = (target.width-width*scale)/2;
    const top = (target.height-height*scale)/2;
    context.save();
    context.fillStyle = '#080f20';
    context.fillRect(0,0,target.width,target.height);
    context.drawImage(sky.canvas,left,top,width*scale,skyHeight*scale);
    context.drawImage(rear.canvas,left,top,width*scale,skyHeight*scale);
    if (lastPhotoLight !== 1) context.filter = `brightness(${lastPhotoLight})`;
    context.drawImage(photo,left,top,width*scale,height*scale);
    context.drawImage(surfaces.canvas,left,top,width*scale,height*scale);
    context.filter = 'none';
    const lamps = element('seasonal-light-render');
    if (lamps && scene.hasAttribute('data-lights-ready')) {
      context.drawImage(lamps,left+parseFloat(lamps.style.left)*scale,top+parseFloat(lamps.style.top)*scale,
        lamps.width*scale,lamps.height*scale);
    }
    context.drawImage(front.canvas,left,top,width*scale,height*scale);
    context.restore();
    target.setAttribute('data-weather-mirror-ready','');
  }

  function scheduleFrame() {
    if (canDraw() && frame === null) frame = requestAnimationFrame(tick);
  }

  function wakeWeather() {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
      nextDraw = null;
    }
    scheduleFrame();
  }

  function updateDrawing() {
    if (canDraw()) {
      if (!coverTimer) coverTimer = setInterval(() => {
        advanceTracks();
        persistLiveCover();
      },15_000);
      scheduleFrame();
    } else {
      stopDrawing();
      clearInterval(coverTimer);
      coverTimer = 0;
    }
  }

  function tick(timestamp) {
    frame = null;
    if (!canDraw()) return;
    // Give the decoded still a paint opportunity before revealing any animation.
    if (!photoPresented) {
      photoPresented = true;
      scheduleFrame();
      return;
    }
    const firstFrame = initialFrame;
    if (firstFrame) {
      for (const context of [sky,rear,surfaces,front]) {
        const {canvas:layer} = context;
        context.setTransform(1,0,0,1,0,0);
        context.clearRect(0,0,layer.width,layer.height);
      }
      astronomy.setHorizon(photo);
    }
    if (nextDraw !== null && timestamp < nextDraw-1) {
      scheduleFrame();
      return;
    }
    nextDraw = Math.max((nextDraw ?? timestamp)+frameInterval,timestamp-frameInterval*.25);
    if (nextDraw < timestamp) nextDraw = timestamp+frameInterval;
    const interval = lastDraw === null ? 0 : timestamp-lastDraw;
    const dt = Math.min(.1,interval/1000);
    lastDraw = timestamp;
    const began = performance.now();
    if (paintedQuality !== qualityIndex) {
      resizeWeatherLayers();
      paintedQuality = qualityIndex;
    }
    advanceTracks();
    const base = activeWeather();
    const cover = activeTrack();
    const seconds = initialFrame ? 20 : dt;
    const surfaceSeconds = initialFrame ? 20 : Math.min(1,interval/1000);
    initialFrame = false;
    for (const [key,value,halfLife] of [
      ['clouds',Math.max(base.clouds,base.tornado ? .97 : 0),2.2], ['fog',base.fog,2.7], ['lightning',base.lightning,.66],
    ]) visual[key] = ease(visual[key],value,seconds,halfLife);
    visual.snow = ease(visual.snow,cover.snow,surfaceSeconds,.85);
    visual.ice = ease(visual.ice,cover.ice,surfaceSeconds,1.5);

    elapsed += dt*(motion.matches ? .48 : 1);
    const astro = astronomy.draw(sky,{
      now:new Date(), clouds:visual.clouds,
      sunPosition:tests.sunPosition, moonPosition:tests.moonPosition, moonPhase:tests.moonPhase,
    },elapsed);
    const daylight = astro?.daylight ?? 0;
    effects.drawCloudCover(sky,visual.clouds,elapsed,daylight);
    const photoLight = Math.round((1-visual.clouds*(.10+daylight*.18))*250)/250;
    if (photoLight !== lastPhotoLight) {
      stage.style.setProperty('--seasonal-light',String(photoLight));
      lastPhotoLight = photoLight;
    }
    const lightning = visual.lightning*(motion.matches ? .35 : 1);
    const rearMoving = base.tornado || base.kind === 'thunderstorm' || lightning >= .004;
    const frontMoving = (base.tornado && base.boards) || visual.fog > .001 || base.intensity > .001 ||
      Object.values(effects.current).some(value => value > .001);
    if (rearMoving || rearWasDrawn) rear.clearRect(0,0,width,skyHeight);
    if (frontMoving || frontWasDrawn) front.clearRect(0,0,width,height);
    if (!effects.initialized || rearMoving || rearWasDrawn || frontMoving || frontWasDrawn) {
      effects.draw(rear,front,{
        ...base, fog:visual.fog, lightning, skyLight:daylight, reducedMotion:motion.matches,
      },dt,elapsed,qualitySteps[qualityIndex]);
    }
    rearWasDrawn = rearMoving;
    frontWasDrawn = frontMoving;

    const signature = [visual.snow,visual.ice].map(number => Math.round(number*450)).join(',');
    if (signature !== surfaceSignature && timestamp-lastSurfacePaint >= 90) {
      lastSurfacePaint = timestamp;
      surfaces.clearRect(0,0,width,height);
      if (signature !== '0,0') drawSurfaces(surfaces,visual.snow,visual.ice);
      surfaceSignature = signature;
    }
    if (firstFrame) {
      scene.setAttribute('data-weather-ready','');
      stopLights = mountRoofLights(scene,stage,listeners.signal,presentWidget);
    }
    presentWidget(timestamp);
    const cloudsMoving = visual.clouds > .003 || base.clouds > .003;
    const settling = Math.abs(visual.snow-cover.snow) > .002 || Math.abs(visual.ice-cover.ice) > .002;
    const quiet = !rearMoving && !frontMoving && !cloudsMoving && !settling;
    if (!quiet) adjustDrawingBudget(performance.now()-began,previousDrawQuiet ? 0 : interval);
    previousDrawQuiet = quiet;
    if (quiet) {
      // Celestial motion is slow in clear weather; only stars need the
      // shorter hold. A feed, viewport, or control update wakes this early.
      idleTimer = setTimeout(() => {
        idleTimer = null;
        nextDraw = null;
        scheduleFrame();
      },astro?.starsVisible > .01 ? 75 : 320);
    } else scheduleFrame();
  }

  function stopDrawing() {
    if (frame !== null) cancelAnimationFrame(frame);
    if (idleTimer !== null) clearTimeout(idleTimer);
    frame = null;
    idleTimer = null;
    previousDrawQuiet = false;
    lastDraw = null;
    nextDraw = null;
    lastSurfacePaint = -Infinity;
    frameTime = frameInterval;
    renderTime = 0;
    overloadedFrames = 0;
    fastFrames = 0;
  }

  playback?.addEventListener('click', () => {
    advanceTracks();
    playing = !playing;
    playback.classList.toggle('is-paused',!playing);
    scene.classList.toggle('weather-paused',!playing);
    const label = playing ? 'Pause weather' : 'Play weather';
    playback.setAttribute('aria-label',label);
    playback.title = label;
    if (!playing) persistLiveCover();
    updateDrawing();
  }, {signal:listeners.signal});

  function expiryAfterHidden() {
    if (published?.expiresAt <= Date.now()) expire();
    else scheduleExpiry();
  }

  const stopFeed = receiveWeatherResources(subscribeWeather, onFeedWeather, onFeedStatus);
  const stopPublication = subscribePublishedWeather?.(applyPublication);
  expiryAfterHidden();
  updateStatus();
  updateDrawing();
  void photo.decode().then(photographReady,() => {
    if (disposed) return;
    if (photo.complete) photographReady();
    else photo.addEventListener('load',photographReady,{once:true,signal:listeners.signal});
  });

  window.addEventListener('pagehide', () => {
    advanceTracks();
    persistLiveCover();
    active = false;
    updateDrawing();
  }, {signal:listeners.signal});

  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    active = true;
    expiryAfterHidden();
    updateStatus();
    updateDrawing();
  }, {signal:listeners.signal});

  document.addEventListener('visibilitychange', () => {
    advanceTracks();
    if (document.hidden) persistLiveCover();
    else expiryAfterHidden();
    updateDrawing();
  }, {signal:listeners.signal});
  motion.addEventListener('change',wakeWeather,{signal:listeners.signal});

  return () => {
    disposed = true;
    advanceTracks();
    persistLiveCover();
    updateDrawing();
    clearTimeout(expiresTimer);
    listeners.abort();
    resize.disconnect();
    stopFeed();
    stopPublication?.();
    stopLights?.();
    controls?.destroy();
  };
}
