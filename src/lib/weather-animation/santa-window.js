// Glazing on the front-facing panel of the left tower in the 1920 × 1080 photograph.
const pane = {left:438, right:500, topLeft:337, topRight:347, bottomLeft:507, bottomRight:516};
const photoWidth = 1920;
const photoHeight = 1080;
const blocked = 'a, button, input, select, textarea, label, summary, [role="button"], [contenteditable], dialog, [role="dialog"], .cmpri-desktop-window, .cmpri-dashboard-titlebar, .cmpri-sign-in-card, #employment-weather ~ main form, #employment-weather ~ header';

export function mountSantaWindow(root, stage, signal) {
  const hit = root.querySelector('#seasonal-santa-window');
  const art = root.querySelector('#seasonal-santa-portrait');
  if (!hit || !art) return () => {};

  const paneWidth = pane.right-pane.left;
  const paneHeight = pane.bottomRight-pane.topLeft;
  Object.assign(hit.style,{
    left:pane.left/photoWidth*100+'%', top:pane.topLeft/photoHeight*100+'%',
    width:paneWidth/photoWidth*100+'%', height:paneHeight/photoHeight*100+'%',
  });
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  let phase = 'closed';
  let motion;
  let destination;

  function viewport() {
    return {width:document.documentElement.clientWidth,height:document.documentElement.clientHeight};
  }

  function visibleWindow(view) {
    const photo = stage.getBoundingClientRect();
    const origin = {left:photo.left+pane.left/photoWidth*photo.width,
      top:photo.top+pane.topLeft/photoHeight*photo.height,
      right:photo.left+pane.right/photoWidth*photo.width,
      bottom:photo.top+pane.bottomRight/photoHeight*photo.height};
    const left = Math.max(0,origin.left), top = Math.max(0,origin.top);
    const right = Math.min(view.width,origin.right), bottom = Math.min(view.height,origin.bottom);
    return right > left && bottom > top ? {left,top,width:right-left,height:bottom-top} : null;
  }

  function place(origin, view) {
    const size = Math.min(640,view.width,view.height);
    const x = origin.left+origin.width/2;
    const y = origin.top+origin.height/2;
    const left = Math.max(0,Math.min(view.width-size,x-size/2));
    const top = Math.max(0,Math.min(view.height-size,y-size/2));
    destination = {left,top,right:left+size,bottom:top+size};
    Object.assign(art.style,{left:left+'px',top:top+'px',width:size+'px',height:size+'px'});
    if (reducedMotion.matches) return 'none';
    const scale = Math.min(origin.width,origin.height)/size;
    return `translate(${x-left-size/2}px,${y-top-size/2}px) scale(${scale})`;
  }

  function play(frames, duration, easing, finish) {
    motion?.cancel();
    motion = art.animate?.(frames,{duration,easing,fill:'both'});
    if (!motion) { finish(); return; }
    const started = motion;
    void started.finished.then(() => {
      if (motion === started) finish();
    },() => {});
  }

  function hide() {
    motion?.cancel();
    motion = undefined;
    phase = 'closed';
    destination = undefined;
    if (art.matches(':popover-open')) art.hidePopover();
    art.hidden = true;
    hit.setAttribute('aria-expanded','false');
  }

  function open() {
    const view = viewport();
    const origin = visibleWindow(view);
    if (phase !== 'closed' || !origin) return;
    const tucked = place(origin,view);
    if (!art.complete) {
      phase = 'loading';
      return;
    }
    if (!art.naturalWidth) return;
    phase = 'opening';
    art.hidden = false;
    art.showPopover?.();
    hit.setAttribute('aria-expanded','true');
    play([{transform:tucked,opacity:0},{transform:'none',opacity:1}],
      reducedMotion.matches ? 120 : 430,'cubic-bezier(.25,.6,.45,.93)',() => { phase = 'open'; });
  }

  function retract() {
    if (phase === 'loading') { hide(); return; }
    if (phase !== 'opening' && phase !== 'open') return;
    const view = viewport();
    const origin = visibleWindow(view);
    if (!origin) { hide(); return; }
    const {transform,opacity} = getComputedStyle(art);
    const tucked = place(origin,view);
    phase = 'closing';
    hit.setAttribute('aria-expanded','false');
    play([{transform,opacity},{transform:tucked,opacity:0}],
      reducedMotion.matches ? 110 : 290,'cubic-bezier(.55,.07,.75,.4)',hide);
  }

  function windowClicked(event) {
    if (event.target === hit) { open(); return; }
    if (phase !== 'closed' || !event.detail || event.defaultPrevented || event.target?.closest?.(blocked)) return;
    const photo = stage.getBoundingClientRect();
    const x = (event.clientX-photo.left)/photo.width*photoWidth;
    if (x < pane.left || x > pane.right) return;
    const along = (x-pane.left)/paneWidth;
    const y = (event.clientY-photo.top)/photo.height*photoHeight;
    const top = pane.topLeft+(pane.topRight-pane.topLeft)*along;
    const bottom = pane.bottomLeft+(pane.bottomRight-pane.bottomLeft)*along;
    if (y >= top && y <= bottom) open();
  }

  // A click on the background must never take priority over normal CMPRI controls.
  document.addEventListener('click',windowClicked,{signal});
  document.addEventListener('pointermove',event => {
    if ((phase !== 'loading' && phase !== 'opening') || !destination || event.pointerType === 'touch') return;
    const {left,top,right,bottom} = destination;
    if (event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom) retract();
  },{signal});
  art.addEventListener('load',() => {
    if (phase !== 'loading') return;
    phase = 'closed';
    open();
  },{signal});
  art.addEventListener('error',hide,{signal});
  art.addEventListener('pointerleave',event => { if (event.pointerType !== 'touch') retract(); },{signal});
  art.addEventListener('click',event => { if (event.pointerType === 'touch') retract(); },{signal});
  document.addEventListener('keydown',event => {
    if (event.key !== 'Escape' || phase === 'closed' || phase === 'closing') return;
    event.preventDefault();
    retract();
  },{signal});
  window.addEventListener('pagehide',hide,{signal});
  signal.addEventListener('abort',hide,{once:true});

  return () => {
    const view = viewport();
    const origin = visibleWindow(view);
    hit.hidden = !origin;
    if (!origin) hide();
    else if (phase === 'loading' || phase === 'opening' || phase === 'open') place(origin,view);
  };
}
