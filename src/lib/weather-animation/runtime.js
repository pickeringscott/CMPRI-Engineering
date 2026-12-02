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
 * @typedef {{
 *   userId?: string,
 *   hotelId?: string,
 *   canEdit?: boolean,
 *   enableTesting?: boolean,
 *   createControls?: typeof import('./controls.js').createWeatherControls,
 *   getWidgetCanvas?: () => HTMLCanvasElement | null,
 *   publishWeather?: typeof import('../weather/weather-publication-client').publishWeatherOverride,
 *   removeWeather?: typeof import('../weather/weather-publication-client').removeWeatherOverride,
 * }} DesktopOptions
 */

/**
 * @param {HTMLElement} root
 * @param {DesktopOptions & {
 *   subscribeWeather: typeof import('../weather/live-weather-store').subscribeLiveWeather,
 *   subscribePublishedWeather?: typeof import('../weather/live-weather-store').subscribePublishedWeather,
 *   subscribeWeatherPause?: (listener: (paused: boolean) => void) => () => void,
 *   onOfficialAlert?: (event: string) => void,
 * }} options
 */
export function mountDesktopWeather(root, {
  subscribeWeather, subscribePublishedWeather, subscribeWeatherPause, onOfficialAlert, ...initialDesktopOptions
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
  const publicEstimate = element('cmpri-public-weather-estimate');
  scene.removeAttribute('data-weather-ready');
  scene.removeAttribute('data-lights-ready');
  scene.classList.remove('stopped','weather-paused');
  scene.classList.add('all-on');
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
  let desktop = null;
  let detachDesktop = null;
  let controls = null;
  let draft = null;
  let expiresTimer = 0;
  let published = null;
  let publishedTrack = null;
  let removingTrack = null;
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
  let weatherOnlyPaused = false;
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
    const {hotelId} = initialDesktopOptions;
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
    if (removingTrack) updateTrack(removingTrack,live,seconds);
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
    return removingTrack || draft?.track || publishedTrack || liveTrack;
  }

  function activeWeather() {
    const selected = removingTrack ? live : draft?.weather || published?.weather || live;
    const lightningAlert = live.lightningAlert || 0;
    if (!live.tornado && !lightningAlert) return selected;
    return {
      ...selected,
      tornado:selected.tornado || live.tornado,
      clouds:live.tornado ? Math.max(selected.clouds,.94) : selected.clouds,
      lightning:Math.max(selected.lightning,lightningAlert),
      lightningAlert,
    };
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
    const snow = removingTrack?.snow ?? visual.snow;
    if ((draft || published) && !initialFrame && releaseSnow(liveTrack,live,snow)) {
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
    const estimated = desktop?.estimated || publicEstimate;
    if (publicEstimate && publicEstimate !== estimated) publicEstimate.hidden = true;
    if (!estimated) return;
    const base = activeWeather();
    estimated.hidden = !(base.estimated && base.intensity > .006);
  }

  function updateStatus() {
    const status = desktop?.status;
    const sourceState = statusState?.observation?.state;
    let message = 'Following live Champaign conditions.';
    if (sourceState === 'stale' || sourceState === 'unavailable') {
      message = 'The latest Champaign observation is unavailable or stale.';
    } else if (!haveObservation) {
      message = 'Waiting for live Champaign conditions.';
    }
    if (!removingTrack) {
      if (draft) message = 'Showing a desktop weather draft.';
      else if (published) message = 'Showing the published desktop weather override.';
    }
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
    if (!desktop?.canEdit) return;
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
    const editor = desktop;
    if (!editor?.canEdit || !editor.publishWeather || !Number.isFinite(expiresAt) || expiresAt-setAt < 60_000 || expiresAt-setAt > 24*60*60_000) return false;
    advanceTracks(setAt);
    let weather = draft?.weather || editWeather(baseWeather(),changes);
    if (!published && live.tornado && !('tornado' in changes)) {
      weather = {...weather,tornado:false,boards:false};
    }
    const record = sanitizeRecord({
      weather, setAt, expiresAt, surfaceStart:activeTrack(),
    }, setAt);
    if (!record) return false;
    const confirmed = await editor.publishWeather(record);
    if (!disposed && desktop === editor && !subscribePublishedWeather) applyPublication(confirmed);
    return true;
  }

  async function onRemove() {
    const editor = desktop;
    if (!editor?.canEdit || !editor.removeWeather || removingTrack) return false;
    advanceTracks();
    const preview = createTrack(liveTrack.snow,liveTrack.ice,liveTrack.snowGoal);
    removingTrack = preview;
    // Preview the current live conditions while the server confirms removal.
    // Retain the actual publication and draft so a failed request can restore both.
    if (!initialFrame && (published || draft)) releaseSnow(preview,live,visual.snow);
    updateStatus();
    try {
      await editor.removeWeather();
      if (!disposed && desktop === editor) {
        if (!subscribePublishedWeather) applyPublication(null);
        if (!published && draft) {
          releaseVisibleSnow();
          resetControls();
        }
      }
      return true;
    } finally {
      if (removingTrack === preview) {
        removingTrack = null;
        if (!disposed) updateStatus();
      }
    }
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
  function canPresent() {
    return active && !disposed && playing && photoDecoded && !document.hidden;
  }

  function canDraw() {
    return canPresent() && !weatherOnlyPaused;
  }

  function presentWidget(timestamp, delta, daylight, rearMoving, frontMoving) {
    if (timestamp === lastWidgetFrame) return;
    const target = desktop?.getWidgetCanvas?.();
    if (!target) return;
    const context = target.getContext('2d');
    if (!context) return;
    lastWidgetFrame = timestamp;
    const scale = Math.max(target.width/width,target.height/height);
    const left = (target.width-width*scale)/2;
    const top = (target.height-height*scale)/2;
    context.clearRect(0,0,target.width,target.height);
    if (visual.clouds > .003) {
      context.save();
      context.setTransform(scale,0,0,scale,left,top);
      effects.drawCloudCover(context,visual.clouds,elapsed,daylight);
      context.restore();
    }
    if (rearMoving) context.drawImage(rear.canvas,left,top,width*scale,skyHeight*scale);
    if (frontMoving) context.drawImage(front.canvas,left,top,width*scale,height*scale);
    target.setAttribute('data-weather-effects-ready','');
    target.dispatchEvent(new CustomEvent('cmpri-widget-frame',{detail:{timestamp,delta}}));
  }

  function scheduleFrame() {
    if (canPresent() && (canDraw() || !stopLights) && frame === null) frame = requestAnimationFrame(tick);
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
    } else {
      stopDrawing();
      clearInterval(coverTimer);
      coverTimer = 0;
    }
    scheduleFrame();
  }

  function tick(timestamp) {
    frame = null;
    if (!canPresent()) return;
    // Give the decoded still a paint opportunity before revealing any animation.
    if (!photoPresented) {
      photoPresented = true;
      scheduleFrame();
      return;
    }
    stopLights ??= mountRoofLights(scene,stage,listeners.signal);
    if (!canDraw()) return;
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
    const skyTests = removingTrack ? testDefaults : tests;
    const astro = astronomy.draw(sky,{
      now:new Date(), clouds:visual.clouds,
      sunPosition:skyTests.sunPosition, moonPosition:skyTests.moonPosition, moonPhase:skyTests.moonPhase,
    },elapsed);
    const daylight = astro?.daylight ?? 0;
    effects.drawCloudCover(sky,visual.clouds,elapsed,daylight);
    const photoLight = Math.round((1-visual.clouds*(.10+daylight*.18))*250)/250;
    if (photoLight !== lastPhotoLight) {
      stage.style.setProperty('--seasonal-light',String(photoLight));
      lastPhotoLight = photoLight;
    }
    const lightning = visual.lightning*(motion.matches ? .35 : 1);
    const rearMoving = base.tornado || lightning >= .004;
    const frontMoving = (base.tornado && base.boards) || visual.fog > .001 || base.intensity > .001 ||
      Object.values(effects.current).some(value => value > .001);
    if (rearMoving || rearWasDrawn) rear.clearRect(0,0,width,skyHeight);
    if (frontMoving || frontWasDrawn) front.clearRect(0,0,width,height);
    // The widget advances from this clock and consumes the transparent effect
    // layers. Roof planks belong only to the hotel scene.
    const paintWidget = () => presentWidget(timestamp,Math.min(.4,interval/1000),daylight,rearMoving,frontMoving);
    if (!effects.initialized || rearMoving || rearWasDrawn || frontMoving || frontWasDrawn) {
      effects.draw(rear,front,{
        ...base, fog:visual.fog, lightning, skyLight:daylight, reducedMotion:motion.matches,
      },dt,elapsed,qualitySteps[qualityIndex],base.tornado && (base.boards || effects.boards.length) ? paintWidget : undefined);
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
    if (firstFrame) scene.setAttribute('data-weather-ready','');
    paintWidget();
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

  function updatePlaybackButton() {
    const playback = desktop?.playback;
    if (!playback) return;
    const label = playing ? 'Pause weather' : 'Play weather';
    playback.classList.toggle('is-paused',!playing);
    playback.setAttribute('aria-label',label);
    playback.title = label;
  }

  function setPlaying(next) {
    if (playing === next) return;
    advanceTracks();
    playing = next;
    scene.classList.toggle('weather-paused',!playing);
    updatePlaybackButton();
    if (!playing) persistLiveCover();
    updateDrawing();
  }

  /** @param {HTMLElement} desktopRoot @param {DesktopOptions} options */
  function attachDesktop(desktopRoot, {canEdit = false, enableTesting = false, createControls,
    publishWeather, removeWeather, getWidgetCanvas}) {
    detachDesktop?.();
    if (disposed) return () => {};
    const find = id => desktopRoot.querySelector('#'+id);
    const attachment = {
      canEdit, publishWeather, removeWeather, getWidgetCanvas,
      playback:find('seasonal-weather-playback'),
      status:find('seasonal-status'), estimated:find('seasonal-estimated'),
    };
    desktop = attachment;
    const attachmentListeners = new AbortController();
    const detach = () => {
      if (desktop !== attachment) return;
      attachmentListeners.abort();
      if (attachment.estimated) attachment.estimated.hidden = true;
      desktop = null;
      controls?.destroy();
      controls = null;
      detachDesktop = null;
      removingTrack = null;
      resetControls();
      setPlaying(true);
    };
    detachDesktop = detach;
    attachment.playback?.addEventListener('click',() => setPlaying(!playing),{signal:attachmentListeners.signal});
    const icons = find('seasonal-weather-icons');
    if (canEdit && icons && createControls) {
      controls = createControls({
        mount:desktopRoot, iconMount:icons, enableTesting, getCurrent:currentControls,
        onDraftChange:changes => {
          if (desktop === attachment) onDraftChange(changes);
        },
        onPublish:(changes,expiresAt) => desktop === attachment && onPublish(changes,expiresAt),
        onRemove:() => desktop === attachment && onRemove(),
        onTestChange:next => {
          if (desktop !== attachment) return;
          tests = {
            sunPosition:next.sunPosition == null ? null : clamp(next.sunPosition),
            moonPosition:next.moonPosition == null ? null : clamp(next.moonPosition),
            moonPhase:next.moonPhase == null ? null : clamp(next.moonPhase),
          };
          wakeWeather();
        },
      });
    }
    updatePlaybackButton();
    updateStatus();
    return detach;
  }

  function expiryAfterHidden() {
    if (published?.expiresAt <= Date.now()) expire();
    else scheduleExpiry();
  }

  const stopFeed = receiveWeatherResources(subscribeWeather, onFeedWeather, onFeedStatus);
  const stopPublication = subscribePublishedWeather?.(applyPublication);
  const stopWeatherPause = subscribeWeatherPause?.(paused => {
    if (disposed || paused === weatherOnlyPaused) return;
    advanceTracks();
    weatherOnlyPaused = paused;
    updateDrawing();
  });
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

  if (root.querySelector('#seasonal-weather-icons, #seasonal-weather-playback') || initialDesktopOptions.getWidgetCanvas) {
    attachDesktop(root,initialDesktopOptions);
  }

  const dispose = () => {
    disposed = true;
    detachDesktop?.();
    advanceTracks();
    persistLiveCover();
    updateDrawing();
    clearTimeout(expiresTimer);
    listeners.abort();
    resize.disconnect();
    stopFeed();
    stopPublication?.();
    stopWeatherPause?.();
    stopLights?.();
  };
  return Object.assign(dispose,{attachDesktop});
}
