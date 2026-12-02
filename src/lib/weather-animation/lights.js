export function mountRoofLights(scene, stage, signal, onFrame) {
  let source;
  const motionPreference = matchMedia('(prefers-reduced-motion: reduce)');
  const period = 3800;
  const paintInterval = 1000/30;
  const easingSamples = 512;
  const easing = Float32Array.from({length:easingSamples+1},(_,sample) => {
    const progress = sample/easingSamples;
    let low = 0, high = 1;
    for (let step=0; step<14; step++) {
      const t = (low+high)/2;
      const s = 1-t;
      const x = 3*s*s*t*.42+3*s*t*t*.58+t*t*t;
      if (x < progress) low = t;
      else high = t;
    }
    const t = (low+high)/2;
    return 3*t*t-2*t*t*t;
  });
  easing[0] = 0;
  easing[easingSamples] = 1;

  function easeInOut(progress) {
    const position = progress*easingSamples;
    const index = Math.min(easingSamples-1,Math.floor(position));
    return easing[index]+(easing[index+1]-easing[index])*(position-index);
  }

  function lampOpacity(elapsed, delay) {
    const phase = ((elapsed-delay)%period+period)%period/period;
    if (phase < .03) return .04+.08*(phase/.03);
    if (phase < .12) return .12+.88*easeInOut((phase-.03)/.09);
    if (phase <= .88) return 1;
    if (phase < .97) return 1-.88*easeInOut((phase-.88)/.09);
    return .12-.08*((phase-.97)/.03);
  }

  function sourceElements() {
    const art = source.querySelector('#roof-lights');
    if (!art) return [];
    return [...art.children].flatMap(group => [...group.children]);
  }

  function atlasFor(elements) {
    const view = source.viewBox.baseVal;
    const scale = 1920/view.width;
    const sheetWidth = 1024;
    let rowX = 0, rowY = 0, rowHeight = 0;
    const parts = [];
    const items = [];
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
    for (const element of elements) {
      const box = element.getBBox();
      const transforms = element.transform.baseVal;
      let matrix = new DOMMatrix();
      for (let i=0; i<transforms.numberOfItems; i++) {
        matrix = matrix.multiply(transforms.getItem(i).matrix);
      }
      const coordinates = [
        [box.x,box.y],[box.x+box.width,box.y],[box.x,box.y+box.height],[box.x+box.width,box.y+box.height],
      ].map(([x,y]) => new DOMPoint(x,y).matrixTransform(matrix));
      const xs = coordinates.map(point => (point.x-view.x)*scale);
      const ys = coordinates.map(point => (point.y-view.y)*scale);
      const x = Math.floor(Math.min(...xs))-2;
      const y = Math.floor(Math.min(...ys))-2;
      const width = Math.ceil(Math.max(...xs))+2-x;
      const height = Math.ceil(Math.max(...ys))+2-y;
      if (width > sheetWidth) throw new Error('Light artwork exceeds the atlas row.');
      if (rowX+width > sheetWidth) {
        rowY += rowHeight;
        rowHeight = 0;
        rowX = 0;
      }
      const delay = element.classList.contains('lamp') ? parseFloat(element.style.getPropertyValue('--phase'))*1000 : null;
      items.push({sourceX:rowX,sourceY:rowY,x,y,width,height,delay});
      parts.push(`<g transform="translate(${rowX-x} ${rowY-y}) scale(${scale}) translate(${-view.x} ${-view.y})">${element.outerHTML}</g>`);
      rowX += width;
      rowHeight = Math.max(rowHeight,height);
      left = Math.min(left,x);
      top = Math.min(top,y);
      right = Math.max(right,x+width);
      bottom = Math.max(bottom,y+height);
    }
    const sheetHeight = rowY+rowHeight;
    const defs = source.querySelector('defs').outerHTML;
    const markup = `<svg xmlns="http://www.w3.org/2000/svg" width="${sheetWidth}" height="${sheetHeight}">${defs}${parts.join('')}</svg>`;
    return {items,markup,left,top,width:right-left,height:bottom-top};
  }

  let frame = null;
  let nextPaint = null;
  let accumulated = 0;
  let started = null;
  let lastPainted = 0;
  let reduced = false;
  let layer;
  let paint;
  let atlas;
  let image;
  let preparing = false;
  let useSvg = false;
  let active = true;
  let pendingMarkup = null;
  let decoded;

  function updatePlayback() {
    scene.classList.toggle('stopped',document.hidden);
    syncPlayback();
  }

  function canPaintLights() {
    return active && !document.hidden && !scene.classList.contains('weather-paused');
  }

  function canAnimate() {
    return canPaintLights() && !motionPreference.matches;
  }

  function paintLights(elapsed, allOn = false) {
    paint.clearRect(0,0,atlas.width,atlas.height);
    let previousAlpha = 1;
    for (const item of atlas.items) {
      const {sourceX,sourceY,x,y,width,height,delay} = item;
      const alpha = allOn || delay === null ? 1 : lampOpacity(elapsed,delay);
      if (alpha !== previousAlpha) {
        paint.globalAlpha = alpha;
        previousAlpha = alpha;
      }
      paint.drawImage(image,sourceX,sourceY,width,height,x-atlas.left,y-atlas.top,width,height);
    }
    paint.globalAlpha = 1;
    lastPainted = elapsed;
  }

  function animate(timestamp) {
    frame = null;
    if (!canAnimate() || !source.isConnected) return;
    started ??= timestamp;
    if (nextPaint === null || timestamp >= nextPaint-.8) {
      paintLights(accumulated+timestamp-started);
      onFrame?.(timestamp);
      nextPaint = (nextPaint ?? timestamp)+paintInterval;
      if (nextPaint <= timestamp) nextPaint = timestamp+paintInterval;
    }
    frame = requestAnimationFrame(animate);
  }

  function stop() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    nextPaint = null;
    accumulated = lastPainted;
    started = null;
  }

  function syncPlayback() {
    if (canPaintLights()) {
      scene.classList.toggle('all-on',motionPreference.matches);
      if (!source && pendingMarkup) {
        insertSvg(pendingMarkup);
        pendingMarkup = null;
      }
    }
    if (!source) return;
    if (useSvg) {
      if (canPaintLights()) scene.setAttribute('data-lights-ready','');
      return;
    }
    if (!layer) {
      if (canPaintLights() && !preparing) void prepare();
      return;
    }
    if (motionPreference.matches) {
      stop();
      if (!reduced && canPaintLights()) {
        paintLights(accumulated,true);
        reduced = true;
        onFrame?.(performance.now());
      }
    } else if (canAnimate()) {
      reduced = false;
      if (frame === null) frame = requestAnimationFrame(animate);
    } else stop();
  }

  async function prepare() {
    const elements = sourceElements();
    if (!elements.length) return;
    preparing = true;
    let url;
    try {
      if (!decoded) {
        atlas = atlasFor(elements);
        const vector = new Image();
        url = URL.createObjectURL(new Blob([atlas.markup],{type:'image/svg+xml'}));
        vector.src = url;
        await vector.decode();
        decoded = vector;
      }
      if (signal.aborted || !source.isConnected) return;
      if (!canPaintLights()) {
        // Keep the decoded atlas ready without replacing the frozen SVG.
        preparing = false;
        return;
      }
      image = document.createElement('canvas');
      image.width = decoded.width;
      image.height = decoded.height;
      image.getContext('2d').drawImage(decoded,0,0);
      decoded = undefined;
      const bulb = elements.find(element => element.classList.contains('lamp'));
      accumulated = bulb?.getAnimations()[0]?.currentTime ?? 0;
      reduced = motionPreference.matches;
      layer = document.createElement('canvas');
      layer.id = 'seasonal-light-render';
      layer.setAttribute('aria-hidden','true');
      layer.width = atlas.width;
      layer.height = atlas.height;
      Object.assign(layer.style,{left:atlas.left+'px',top:atlas.top+'px',width:atlas.width+'px',height:atlas.height+'px'});
      paint = layer.getContext('2d');
      if (!paint) throw new Error('No canvas for the light artwork.');
      paintLights(accumulated,reduced);
      source.after(layer);
      source.style.display = 'none';
      scene.setAttribute('data-lights-ready','');
      onFrame?.(performance.now());
      syncPlayback();
    } catch {
      // The SVG remains the working fallback if the art cannot be cached.
      layer?.remove();
      layer = undefined;
      source.style.display = '';
      useSvg = true;
      syncPlayback();
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  }

  motionPreference.addEventListener('change',updatePlayback,{signal});
  document.addEventListener('visibilitychange',updatePlayback,{signal});
  window.addEventListener('pagehide',() => {active=false; stop();},{signal});
  window.addEventListener('pageshow',() => {active=true; syncPlayback();},{signal});

  function insertSvg(markup) {
    if (signal.aborted) return;
    const svg = new DOMParser().parseFromString(markup,'image/svg+xml').documentElement;
    if (svg.localName !== 'svg') return;
    source = document.importNode(svg,true);
    stage.querySelector('#seasonal-front').before(source);
  }

  const playbackWatch = new MutationObserver(syncPlayback);
  playbackWatch.observe(scene,{attributes:true,attributeFilter:['class']});
  updatePlayback();

  // Independent asset and renderer. Loading it never blocks the weather layers.
  fetch('/backgrounds/desktop-weather/roof-lights.svg',{signal})
    .then(response => response.ok ? response.text() : null)
    .then(markup => {
      if (!markup || signal.aborted) return;
      // A load that completes while paused must leave the frozen layer alone.
      pendingMarkup = markup;
      syncPlayback();
    })
    .catch(() => { /* The wallpaper remains available if the light asset fails. */ });

  return () => {
    active = false;
    stop();
    playbackWatch.disconnect();
    scene.removeAttribute('data-lights-ready');
    layer?.remove();
    source?.remove();
  };
}
