import { animateWindowTelescope, captureWindowLauncher, clearWindowTelescope } from '../ui/window-telescope';

const defaults = Object.freeze({
    kind: 'clear',
    intensity: 0,
    mix: 0,
    snow: 0,
    fog: 0,
    lightning: 0,
    clouds: 0,
    tornado: false,
    boards: false,
});
const liveTests = Object.freeze({
    sunPosition: null,
    moonPosition: null,
    moonPhase: null,
});
const weatherValues = ['intensity', 'mix', 'snow', 'clouds', 'fog', 'lightning'];
const kinds = new Set(['clear', 'mix', 'rain', 'snow', 'freezingRain', 'sleet', 'hail', 'thunderstorm', 'fog']);
const centralTime = new Intl.DateTimeFormat('en-US', {
    timeZone:'America/Chicago', hourCycle:'h23', year:'numeric', month:'2-digit',
    day:'2-digit', hour:'2-digit', minute:'2-digit',
});
const minute = 60_000;
const day = 24*60*minute;

function formatExpiration(timestamp) {
    const fields = Object.fromEntries(centralTime.formatToParts(timestamp).map(({type,value}) => [type,value]));
    return `${fields.year}-${fields.month}-${fields.day} ${fields.hour}:${fields.minute}`;
}

function parseExpiration(value, now) {
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(value)) return null;
    const wallTime = Date.parse(value.replace(' ','T')+'Z');
    if (!Number.isFinite(wallTime)) return null;
    // Round trip both offsets near a DST transition. Nonexistent spring
    // times have no match; during fall the next matching instant wins.
    const offsets = new Set([wallTime-day,wallTime+day].map(timestamp =>
        Date.parse(formatExpiration(timestamp).replace(' ','T')+'Z')-timestamp));
    const matches = [...offsets].map(offset => wallTime-offset)
      .filter(timestamp => formatExpiration(timestamp) === value)
      .sort((first,second) => first-second);
    return matches.find(timestamp => timestamp-now >= minute) ?? matches[0] ?? null;
}
const pencilIcon = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true"><path d="m15.5 5.4 3.1 3.1M4.9 19.1l3.9-.7L19.5 7.7a1.8 1.8 0 0 0 0-2.5l-.7-.7a1.8 1.8 0 0 0-2.5 0L5.6 15.2l-.7 3.9Z" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const minimizeIcon = '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" aria-hidden="true"><path d="M4 11h12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
const closeIcon = '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" aria-hidden="true"><path d="m5 5 10 10M15 5 5 15" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';

function unit(value) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.min(1, Math.max(0, numeric)) : 0;
}

function weatherState(value) {
    const state = { ...defaults };
    if (!value) return state;
    for (const field of weatherValues) state[field] = unit(value[field]);
    if (kinds.has(value.kind)) state.kind = value.kind;
    state.tornado = value.tornado === true;
    state.boards = value.boards === true;
    return state;
}

function precipitationLabel(value) {
    if (value === 0) return 'Rain';
    if (value === 50) return 'Ice';
    if (value === 100) return 'Snow';
    if (value < 50) return Math.round(value * 2) + '% ice';
    return Math.round((value - 50) * 2) + '% snow';
}

function rangeMarkup(key, label, guideposts = []) {
    const spectrum = guideposts.length ? `<span class="cmpri-wx-spectrum" aria-hidden="true">${guideposts.map(post => `<span>${post}</span>`).join('')}</span>` : '';
    return `<label class="cmpri-wx-range">
      <span class="cmpri-wx-range-name">${label}<output data-value="${key}"></output></span>
      <input type="range" min="0" max="100" step="1" data-field="${key}" aria-label="${label}">
      ${spectrum}
    </label>`;
}

function toggleMarkup(key, label) {
    return `<label class="cmpri-wx-toggle">
      <span>${label}</span>
      <input type="checkbox" data-field="${key}">
    </label>`;
}

export function createWeatherControls(options) {
    let current = weatherState(options.getCurrent?.());
    let editing = false;
    let changes = {};
    let tests = { ...liveTests };
    let pending = false;
    let closing = false;

    const host = options.mount.closest('main')?.querySelector('.cmpri-dashboard-window-layer') ?? options.mount;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'seasonal-outline-icon cmpri-wx-pencil';
    button.title = 'Desktop Weather Animation Controls';
    button.setAttribute('aria-label', 'Open desktop weather animation controls');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', 'seasonal-weather-editor');
    button.setAttribute('aria-expanded','false');
    button.innerHTML = pencilIcon;

    const modal = document.createElement('dialog');
    modal.id = 'seasonal-weather-editor';
    modal.className = 'cmpri-wx-dialog';
    modal.setAttribute('aria-modal','false');
    if (options.enableTesting) modal.dataset.testing = 'true';
    modal.setAttribute('aria-labelledby', 'cmpri-wx-title');
    modal.innerHTML = `
      <header class="cmpri-wx-titlebar">
        <h2 class="cmpri-wx-selector" id="cmpri-wx-title" tabindex="-1">Desktop Weather Animation</h2>
        <div class="cmpri-wx-title-controls">
          <button type="button" class="cmpri-wx-icon cmpri-wx-minimize" data-action="minimize" aria-label="Minimize and keep draft" title="Minimize and keep draft">${minimizeIcon}</button>
          <button type="button" class="cmpri-wx-icon cmpri-wx-close" data-action="close" aria-label="Close and discard draft" title="Close and discard draft">${closeIcon}</button>
        </div>
      </header>
      <div class="cmpri-wx-scroll"><div class="cmpri-wx-body">
      <fieldset class="cmpri-wx-fields" aria-label="Weather settings">
        ${rangeMarkup('mix', 'Precipitation type', ['Rain','Ice','Snow'])}
        ${rangeMarkup('intensity', 'Precipitation intensity')}
        ${rangeMarkup('snow', 'Snow accumulation')}
        ${rangeMarkup('clouds', 'Cloud cover', ['Clear','Overcast'])}
        ${rangeMarkup('fog', 'Fog intensity')}
        ${rangeMarkup('lightning', 'Lightning intensity')}
        <div class="cmpri-wx-toggles">
          ${toggleMarkup('tornado', 'Tornado')}
          ${toggleMarkup('boards', 'Boards')}
        </div>
      </fieldset>
      <div class="cmpri-wx-actions">
        <button type="button" class="cmpri-wx-publish" data-action="publish">Publish</button>
        <label class="cmpri-wx-expiration">Expires
          <input type="text" maxlength="16" autocomplete="off" spellcheck="false"
            placeholder="YYYY-MM-DD HH:MM" required data-field="expiration"
            aria-label="Expiration (Central Time)" aria-description="Type year, month, day, hour and minute as YYYY-MM-DD HH:MM.">
        </label>
        <button type="button" class="cmpri-wx-remove" data-action="remove">Remove</button>
      </div>
      <p class="cmpri-wx-notice" role="status"></p>
      ${options.enableTesting ? `<fieldset class="cmpri-wx-test" aria-label="Testing only">
        <h3>Testing only</h3>
        ${rangeMarkup('sunPosition', 'Sun position')}
        ${rangeMarkup('moonPosition', 'Moon position')}
        ${rangeMarkup('moonPhase', 'Moon phase')}
      </fieldset>` : ''}
      </div></div>
      ${['n','s','w','e','nw','ne','sw','se'].map(edge =>
        `<div class="cmpri-wx-resize" data-resize="${edge}" aria-hidden="true"></div>`).join('')}`;
    options.iconMount.prepend(button);
    host.append(modal);

    const fields = new Map([...modal.querySelectorAll('[data-field]')].map(input => [input.dataset.field, input]));
    const outputs = new Map([...modal.querySelectorAll('[data-value]')].map(output => [output.dataset.value, output]));
    const notice = modal.querySelector('.cmpri-wx-notice');
    const title = modal.querySelector('h2');
    const scroll = modal.querySelector('.cmpri-wx-scroll');
    let scrollPosition = 0;
    const expiration = fields.get('expiration');
    let initialExpiration = '';
    let initialExpirationAt = null;
    let placement = null;
    let pointer = null;
    let launcher;

    function desktopBounds() {
        const x = Math.min(8,innerWidth*.06);
        const y = Math.min(8,innerHeight*.06);
        return {x,y,right:innerWidth-x,bottom:innerHeight-Math.min(61,innerHeight*.22)};
    }

    function fit(value,min,max) {
        return Math.max(min,Math.min(max,value));
    }

    function positionWindow(box) {
        const bounds = desktopBounds();
        const width = Math.min(box.width,bounds.right-bounds.x);
        const height = Math.min(box.height,bounds.bottom-bounds.y);
        const left = fit(box.left,bounds.x,bounds.right-width);
        const top = fit(box.top,bounds.y,bounds.bottom-height);
        placement = {left,top,width,height};
        Object.assign(modal.style,{transform:'none',left:left+'px',top:top+'px',width:width+'px',height:height+'px'});
    }

    function clampOnResize() {
        if (modal.open && placement) positionWindow(placement);
    }

    function startWindowGesture(event) {
        if (event.button !== 0 || pending || event.target.closest('button')) return;
        const edge = event.target.closest('[data-resize]')?.dataset.resize;
        if (!edge && !event.target.closest('.cmpri-wx-titlebar')) return;
        clearWindowTelescope(modal);
        event.preventDefault();
        const {left,top,width,height} = modal.getBoundingClientRect();
        pointer = {id:event.pointerId,x:event.clientX,y:event.clientY,edge,left,top,width,height};
        modal.setPointerCapture(event.pointerId);
    }

    function updateWindowGesture(event) {
        if (pointer?.id !== event.pointerId) return;
        const {edge,left,top,width,height} = pointer;
        const dx = event.clientX-pointer.x;
        const dy = event.clientY-pointer.y;
        if (!edge) {
            positionWindow({left:left+dx,top:top+dy,width,height});
            return;
        }
        const bounds = desktopBounds();
        const minWidth = Math.min(320,bounds.right-bounds.x);
        const minHeight = Math.min(200,bounds.bottom-bounds.y);
        let x = left, y = top, right = left+width, bottom = top+height;
        if (edge.includes('w')) x = fit(left+dx,bounds.x,right-minWidth);
        if (edge.includes('e')) right = fit(right+dx,x+minWidth,bounds.right);
        if (edge.includes('n')) y = fit(top+dy,bounds.y,bottom-minHeight);
        if (edge.includes('s')) bottom = fit(bottom+dy,y+minHeight,bounds.bottom);
        positionWindow({left:x,top:y,width:right-x,height:bottom-y});
    }

    function endWindowGesture(event) {
        if (pointer?.id === event.pointerId) pointer = null;
    }

    function resetExpiration() {
        initialExpirationAt = Date.now()+15*minute;
        initialExpiration = formatExpiration(initialExpirationAt);
        expiration.value = initialExpiration;
    }

    function describeControl(name, value) {
        const output = outputs.get(name);
        const slider = fields.get(name);
        if (!output || !slider) return;
        const percent = Math.round(value * 100);
        const actualType = name === 'mix' && !('mix' in changes) ? {
            freezingRain: 'Freezing rain', sleet: 'Sleet', hail: 'Hail',
            mix: 'Mixed precipitation',
        }[current.kind] : null;
        const text = value === null ? 'Live' : name === 'mix' ? actualType || precipitationLabel(percent) : percent + '%';
        output.textContent = text;
        slider.setAttribute('aria-valuetext', text);
    }

    function render() {
        const active = {...current, ...changes};
        for (const field of weatherValues) {
            fields.get(field).value = Math.round(active[field] * 100);
            describeControl(field, active[field]);
        }
        for (const field of ['tornado', 'boards']) fields.get(field).checked = active[field];
        for (const key of options.enableTesting ? Object.keys(liveTests) : []) {
            const value = tests[key];
            const slider = fields.get(key);
            slider.value = value === null ? (key === 'moonPhase' ? 50 : 25) : value * 100;
            describeControl(key, value);
        }
    }

    function resetTesting() {
        const active = Object.keys(liveTests).some(key => tests[key] !== liveTests[key]);
        tests = {...liveTests};
        if (active) options.onTestChange?.({...tests});
    }

    function discard() {
        if (Object.keys(changes).length) options.onDraftChange?.(null);
        editing = false;
        changes = {};
        resetTesting();
        expiration.value = '';
        initialExpiration = '';
        initialExpirationAt = null;
        scrollPosition = 0;
        notice.textContent = '';
    }

    function setActive(event) {
        if (!modal.open || closing) return;
        const active = modal.contains(event.target) || button.contains(event.target);
        modal.dataset.active = String(active);
    }

    function retract(preserveDraft) {
        if (!modal.open || closing) return;
        if (preserveDraft) scrollPosition = scroll.scrollTop;
        else discard();
        closing = true;
        const returnFocus = modal.contains(document.activeElement);
        modal.inert = true;
        button.setAttribute('aria-expanded','false');
        const finish = () => {
            if (!modal.isConnected) return;
            modal.close();
            clearWindowTelescope(modal);
            modal.inert = false;
            closing = false;
            if (returnFocus && document.activeElement === document.body) button.focus({preventScroll:true});
        };
        const motion = animateWindowTelescope(modal,launcher,'close');
        if (motion) void motion.finished.then(finish,finish);
        else finish();
    }

    function close() {
        if (!pending) retract(false);
    }

    function open() {
        if (modal.open || pending || closing) return;
        launcher = captureWindowLauncher(button);
        current = weatherState(options.getCurrent?.() || current);
        if (!editing) resetExpiration();
        editing = true;
        render();
        modal.dataset.active = 'true';
        modal.show();
        // The shared telescope computes displacement from an untransformed layout.
        const box = placement || modal.getBoundingClientRect();
        positionWindow(box);
        button.setAttribute('aria-expanded','true');
        scroll.scrollTop = scrollPosition;
        title.focus({ preventScroll: true });
        animateWindowTelescope(modal,launcher,'open');
    }

    function minimize() {
        if (!pending) retract(true);
    }

    function busy(state) {
        pending = state;
        modal.setAttribute('aria-busy', String(state));
        for (const control of modal.querySelectorAll('input, select, button')) control.disabled = state;
    }

    async function perform(action) {
        if (pending || !editing) return;
        notice.textContent = '';
        busy(true);
        try {
            if (action === 'publish') {
                const expirationChanged = expiration.value !== initialExpiration;
                const changed = Object.keys(changes).length > 0 || expirationChanged;
                if (changed) {
                    const now = Date.now();
                    const expiresAt = expirationChanged ? parseExpiration(expiration.value,now) : initialExpirationAt;
                    if (expiresAt === null) throw Error('Enter a valid Central Time expiration as YYYY-MM-DD HH:MM.');
                    if (expiresAt-now < minute || expiresAt-now > day) {
                        throw Error('Choose a Central Time expiration 1 minute to 24 hours from now.');
                    }
                    const result = await options.onPublish?.({...changes},expiresAt);
                    if (result === false) throw Error('Weather could not be published.');
                }
                retract(false);
            } else {
                const result = await options.onRemove?.();
                if (result === false) throw Error('Weather could not be removed.');
                discard();
                current = weatherState(options.getCurrent?.());
                editing = true;
                resetExpiration();
                render();
            }
        } catch (error) {
            notice.textContent = error?.message || 'Weather could not be updated.';
        } finally {
            busy(false);
        }
    }

    button.addEventListener('click',() => {
        if (modal.open) close();
        else open();
    });
    document.addEventListener('pointerdown',setActive,true);
    document.addEventListener('focusin',setActive);
    modal.addEventListener('pointerdown',startWindowGesture);
    modal.addEventListener('pointermove',updateWindowGesture);
    modal.addEventListener('pointerup',endWindowGesture);
    modal.addEventListener('pointercancel',endWindowGesture);
    modal.addEventListener('lostpointercapture',endWindowGesture);
    window.addEventListener('resize',clampOnResize);
    modal.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
    });
    modal.addEventListener('click', event => {
        const action = event.target.closest('button[data-action]')?.dataset.action;
        switch (action) {
            case 'close': close(); break;
            case 'minimize': minimize(); break;
            case 'publish':
            case 'remove': void perform(action); break;
        }
    });
    modal.addEventListener('input', event => {
        const input = event.target;
        const name = input.dataset.field;
        if (!editing || pending || !name || name === 'expiration') return;
        const value = input.type === 'checkbox' ? input.checked : Number(input.value) / 100;
        if (name in tests) {
            tests[name] = value;
            describeControl(name, value);
            options.onTestChange?.({...tests});
            return;
        }
        changes[name] = value;
        if (weatherValues.includes(name)) describeControl(name, value);
        options.onDraftChange?.({...changes});
    });

    return {
        setCurrent(value, { preserveDraft = false } = {}) {
            current = weatherState(value);
            if (!preserveDraft) {
                discard();
                if (modal.open && !closing) {
                    editing = true;
                    resetExpiration();
                }
            }
            if (modal.open) render();
        },
        open,
        close,
        destroy() {
            discard();
            button.remove();
            document.removeEventListener('pointerdown',setActive,true);
            document.removeEventListener('focusin',setActive);
            clearWindowTelescope(modal);
            window.removeEventListener('resize',clampOnResize);
            modal.remove();
        },
    };
}
