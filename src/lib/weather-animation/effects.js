import { phaseWeights } from './state.js';

const WIDTH = 1920;
const HEIGHT = 1080;
const TAU = Math.PI * 2;
const clamp = (value, min = 0, max = 1) => Math.max(min, Math.min(max, value));
const mix = (a, b, weight) => a + (b - a) * weight;
const smooth = (start, end, value) => {
  const x = clamp((value - start) / (end - start));
  return x * x * (3 - 2 * x);
};
const random = (min, max) => min + Math.random() * (max - min);
// Leading edges of the hotel and the visible right-side roof plane.
const roof = [[0,237],[322,303],[425,224],[658,282],[658.5,365],
  [705,374],[726,367],[911,406],[912,414],[953,425],[955,449],
  [1054,429],[1056,421],[1238,377],[1254,382],[1304,371],
  [1305,335],[1552,224],[1663,279],[1664,307],[1705,298],
  [1798,344],[1799,618],[1832,613],[1870,623],[1920,623]];
function roofAt(x) {
  const i = roof.findIndex(point => point[0] >= x);
  if (i < 1) return i === 0 ? roof[0][1] : roof.at(-1)[1];
  const [[x0,y0],[x1,y1]] = [roof[i-1],roof[i]];
  return mix(y0,y1,(x-x0)/(x1-x0));
}

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// Tileable value noise gives cloud textures soft detail at several scales.
function noiseGrid(size, seed) {
  let value = seed >>> 0;
  const grid = Float32Array.from({length: size * size}, () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 4294967296;
  });
  return (u, v) => {
    const ix = Math.floor(u);
    const iy = Math.floor(v);
    const fx = smooth(0, 1, u - ix);
    const fy = smooth(0, 1, v - iy);
    const x = ((ix % size) + size) % size;
    const y = ((iy % size) + size) % size;
    const nx = (x + 1) % size;
    const ny = (y + 1) % size;
    return mix(mix(grid[y * size + x], grid[y * size + nx], fx),
      mix(grid[ny * size + x], grid[ny * size + nx], fx), fy);
  };
}

function cloudSprite(seed, type) {
  const fog = type === true;
  const sky = type === 'sky';
  const width = 320;
  const height = 96;
  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(width, height);
  const noise = noiseGrid(64, seed);
  for (let y = 0; y < height; y += 1) {
    const v = y / (height - 1);
    for (let x = 0; x < width; x += 1) {
      const u = x / (width - 1);
      const broad = noise(u * 7 + 1.5, v * (fog ? 2.6 : 4.6) + 2);
      const medium = noise(u * 21 + 5, v * 8.3 + 16);
      const fine = noise(u * 48 + 12, v * 19 + 23);
      const density = broad * .55 + medium * .29 + fine * .16;
      const erosion = smooth(fog ? .15 : sky ? .31 : .26, fog ? .78 : sky ? .67 : .63, density);
      const envelopeX = smooth(0, .18, u) * (1 - smooth(.81, 1, u));
      const envelopeY = smooth(0, fog ? .35 : .24, v) *
        (1 - smooth(fog ? .48 : .59, 1, v));
      const brightness = fog ? 157+density*46 : sky ? 100+density*104 : 24+density*48;
      const i = (y * width + x) * 4;
      image.data[i] = brightness;
      image.data[i + 1] = brightness + (fog ? 7 : 5);
      image.data[i + 2] = brightness + (fog ? 18 : 12);
      image.data[i + 3] = 255 * envelopeX * envelopeY * erosion;
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function drawWrapped(ctx,image,x,y,width,height,track) {
  for (const position of [x-track,x,x+track]) {
    if (position < WIDTH && position+width > 0) ctx.drawImage(image,position,y,width,height);
  }
}

function plankSprite(seed) {
  const canvas = makeCanvas(124, 24);
  const ctx = canvas.getContext('2d');
  const noise = noiseGrid(64, seed);
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      const grain = noise(x * .055, y * 1.14);
      const worn = noise(x * .14 + 24, y * .65 + 9);
      const edge = y < 2 ? 18 : y > 21 ? -16 : 0;
      const streak = 56 + 48 * grain + 29 * worn + edge;
      const i = (y * canvas.width + x) * 4;
      image.data[i] = streak + 20;
      image.data[i + 1] = streak + 6;
      image.data[i + 2] = streak - 8;
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  ctx.globalCompositeOperation = 'destination-in';
  ctx.beginPath();
  ctx.moveTo(1, 2);
  ctx.lineTo(13, 3);
  ctx.lineTo(17, 1);
  ctx.lineTo(122, 0);
  ctx.lineTo(120, 7);
  ctx.lineTo(123, 11);
  ctx.lineTo(122, 23);
  ctx.lineTo(0, 22);
  ctx.closePath();
  ctx.fill();
  return canvas;
}

export class WeatherEffects {
  constructor() {
    this.pools = {rain: [], snow: [], freezingRain: [], sleet: [], hail: []};
    this.current = {rain: 0, snow: 0, freezingRain: 0, sleet: 0, hail: 0};
    this.fogSprites = null;
    this.snowVeilSprite = null;
    this.cloudSprites = null;
    this.cloudTone = null;
    this.stormSprites = null;
    this.funnel = null;
    this.funnelNoise = noiseGrid(64, 7937163);
    this.funnelUpdated = -Infinity;
    this.tornadoStart = null;
    this.boardSprites = null;
    this.nextBoard = null;
    this.boardBudget = 0;
    this.lastDip = false;
    this.boards = [];
    this.nextLightning = null;
    this.lightningAmount = 0;
    this.flash = null;
    this.initialized = false;
  }

  precipitation(weather) {
    const {thunderstorm, ...requested} = phaseWeights(weather);
    requested.rain = clamp(requested.rain+thunderstorm);
    return requested;
  }

  draw(rearCtx, frontCtx, weather, dt, t, quality = 1, onWeatherFrame) {
    const elapsed = Number.isFinite(t) ? t : 0;
    const delta = clamp(Number(dt) || 0, 0, .064);
    const flashPower = clamp(Number(weather.lightning) || 0);
    const fogPower = clamp(Number(weather.fog) || 0);
    const wind = weather.tornado ? 1.35 : 1;
    const precipitation = this.precipitation(weather);
    const adjustment = this.initialized ? 1 - Math.exp(-delta * 3.2) : 1;

    rearCtx.save();
    frontCtx.save();
    try {
      if (weather.tornado) {
        this.tornadoStart ??= elapsed;
        this.drawStorm(rearCtx, elapsed, 1);
      } else {
        this.tornadoStart = null;
        this.funnelUpdated = -Infinity;
      }
      this.drawLightning(rearCtx, flashPower, elapsed, weather.manual === true && !weather.lightningAlert);
      if (weather.tornado) this.drawTornado(rearCtx, elapsed);
      if (fogPower > .001) this.drawFog(frontCtx, fogPower, elapsed);

      for (const kind of Object.keys(precipitation)) {
        const current = this.current[kind];
        const target = precipitation[kind];
        const updated = mix(current,target,adjustment);
        // Only snap a disappearing effect to zero. A small incoming share
        // must be allowed to rise past zero on successive frames.
        this.current[kind] = target === 0 && updated < .0015 ? 0 : updated;
        const draining = kind === 'snow' && target === 0;
        if (kind === 'snow') this.drawSnowVeil(frontCtx,this.current.snow,elapsed);
        this.drawPrecipitation(frontCtx, kind, this.current[kind], delta, elapsed, wind, draining, quality);
      }
      onWeatherFrame?.();
      this.drawBoards(frontCtx, Boolean(weather.boards && weather.tornado), elapsed);
    } finally {
      rearCtx.restore();
      frontCtx.restore();
    }
    this.initialized = true;
  }

  spawn(kind, initial) {
    const depth = Math.random() ** 1.65;
    const flake = kind === 'snow';
    const pellet = kind === 'hail' || kind === 'sleet';
    const x = random(-110, WIDTH + 110);
    const y = initial ? random(-70, HEIGHT + 70) : random(-140, -30);
    return {
      x, y, depth,
      speed: flake ? random(30, 105) : pellet ? random(441, 820) : random(580, 1220),
      size: random(.72, 1.3),
      drift: random(-20, 38),
      phase: random(0, TAU),
      floor: random(830, 1155),
      bounce: 0,
      glint: Math.random(),
    };
  }

  drawPrecipitation(ctx, kind, strength, dt, t, wind, draining, quality = 1) {
    const pool = this.pools[kind];
    if (strength <= 0) {
      pool.length = 0;
      return;
    }
    const flake = kind === 'snow';
    const hail = kind === 'hail';
    const sleet = kind === 'sleet';
    const icy = kind === 'freezingRain';
    const rain = kind === 'rain';
    const limit = flake ? 2180 : rain ? 1550 : hail ? 335 : sleet ? 458 : 560;
    const response = strength**(flake ? 1.25 : rain ? 1.13 : .88);
    const count = draining ? pool.length : Math.ceil(response*limit*quality);
    if (pool.length > count) pool.length = count;
    while (pool.length < count) pool.push(this.spawn(kind, true));

    const paths = [new Path2D(), new Path2D(), new Path2D()];
    const nearFlakes = [];
    const sparkle = new Path2D();
    for (let i = 0; i < pool.length; i += 1) {
      let drop = pool[i];
      const drift = flake ? mix(15,90,strength)+mix(52,189,strength)*drop.depth : 117+drop.depth*123;
      const sway = flake ? Math.sin(t * (1.5 + drop.depth) + drop.phase) * 39 :
        Math.sin(t * 1.2 + drop.phase) * 10;
      const vx = (drift + drop.drift + sway) * wind;
      if (drop.bounce > 0) {
        drop.bounce = Math.max(0, drop.bounce - dt);
        drop.x += vx * dt * .55;
        if (!drop.bounce) drop = pool[i] = this.spawn(kind, false);
      } else {
        drop.x += vx * dt;
        const speed = flake || rain ? mix(.72,1.29,strength) : 1+.22*strength;
        drop.y += drop.speed*speed*dt;
        if (hail && drop.y > drop.floor && drop.floor < HEIGHT) {
          drop.y = drop.floor;
          drop.bounce = random(.14, .27);
        }
      }
      if (drop.x > WIDTH + 90) {
        if (draining) continue;
        drop.x -= WIDTH + 180;
      }
      if (drop.y > HEIGHT + 80) {
        if (draining) continue;
        drop = pool[i] = this.spawn(kind, false);
      }

      const step = Math.min(2, Math.floor(drop.depth * 3));
      const path = paths[step];
      const y = drop.y - (drop.bounce ? Math.sin(drop.bounce * 12.4) * 12 * drop.size : 0);
      const x = drop.x;
      if (flake || hail) {
        const size = (flake ? .65+mix(1.8,3.8,strength)*drop.depth : 1.1+2.9*drop.depth)*drop.size;
        path.moveTo(x + size, y);
        path.ellipse(x, y, size, size * (hail ? .77 : 1), 0, 0, TAU);
        if (flake && quality >= .82 && drop.depth > .82 && drop.glint > .91) nearFlakes.push({x,y,size});
        if (hail && drop.glint > .58) {
          sparkle.moveTo(x + size * .44, y - size * .28);
          sparkle.arc(x - size * .23, y - size * .28, size * .34, 0, TAU);
        }
        continue;
      }
      const scale = drop.size * (.64 + drop.depth * .66);
      const length = (sleet ? 8 : icy ? 18 : mix(9,44,strength**.76))*scale;
      const slant = (vx / drop.speed) * length * .86;
      path.moveTo(x, y);
      path.lineTo(x - slant, y - length);
      if ((icy || sleet) && drop.glint > (sleet ? .60 : .81)) {
        const size = (sleet ? 1.06 : .69) * scale;
        sparkle.moveTo(x + size, y);
        sparkle.ellipse(x, y, size, size * .75, 0, 0, TAU);
      }
    }

    const alpha = smooth(0, .30, strength);
    ctx.globalAlpha = draining ? smooth(0,.27,strength) : smooth(0,.004,strength);
    ctx.lineCap = 'round';
    for (let step = 0; step < paths.length; step += 1) {
      if (flake || hail) {
        ctx.fillStyle = flake ?
          `rgba(221,230,241,${(.24+step*.16)*mix(.47,1.17,strength**.72)})` :
          `rgba(197,214,226,${(.32 + step * .13) * (.58 + alpha * .42)})`;
        ctx.fill(paths[step]);
      } else {
        const palette = icy ? [185,213,235] : sleet ? [205,220,235] : [180,200,219];
        const opacity = (.16+step*.09)*(rain ? mix(.40,1.51,strength**.84) : .54+alpha*.46);
        ctx.strokeStyle = `rgba(${palette.join(',')},${opacity})`;
        ctx.lineWidth = (sleet ? 1.15 : icy ? .72 : mix(.61,1.26,strength))+step*.46;
        ctx.stroke(paths[step]);
      }
    }
    ctx.fillStyle = `rgba(228,240,253,${.24 + alpha * .29})`;
    ctx.fill(sparkle);
    for (const flake of nearFlakes) {
      const blur = ctx.createRadialGradient(flake.x, flake.y, 0, flake.x, flake.y, flake.size * 2.4);
      blur.addColorStop(0, 'rgba(216,228,243,.20)');
      blur.addColorStop(1, 'rgba(216,228,243,0)');
      ctx.fillStyle = blur;
      ctx.fillRect(flake.x - flake.size * 2.4, flake.y - flake.size * 2.4,
        flake.size * 4.8, flake.size * 4.8);
    }
    ctx.globalAlpha = 1;
  }

  drawSnowVeil(ctx,strength,t) {
    const density = strength**2.65;
    if (density < .003) return;
    const veil = ctx.createLinearGradient(0,0,0,HEIGHT);
    veil.addColorStop(0,`rgba(193,207,224,${density*.19})`);
    veil.addColorStop(.26,`rgba(188,204,222,${density*.46})`);
    veil.addColorStop(.61,`rgba(195,209,224,${density*.71})`);
    veil.addColorStop(1,`rgba(178,197,219,${density*.54})`);
    ctx.fillStyle = veil;
    ctx.fillRect(0,0,WIDTH,HEIGHT);

    this.snowVeilSprite ??= cloudSprite(5857,true);
    const width = 1580;
    const track = WIDTH+width;
    const x = (920+t*23)%track-width;
    ctx.globalAlpha = density*.33;
    drawWrapped(ctx,this.snowVeilSprite,x,240,width,630,track);
    ctx.globalAlpha = 1;
  }

  drawFog(ctx, strength, t) {
    this.fogSprites ??= [cloudSprite(1719,true),cloudSprite(43829,true),cloudSprite(76031,true)];
    const reach = Math.pow(strength,.92);
    const top = mix(790,178,reach);
    const density = Math.pow(strength,.94);
    const veil = ctx.createLinearGradient(0,top,0,HEIGHT);
    veil.addColorStop(0,'rgba(153,166,183,0)');
    veil.addColorStop(.25,`rgba(160,173,190,${density*.27})`);
    veil.addColorStop(.52,`rgba(174,184,199,${density*.61})`);
    veil.addColorStop(.78,`rgba(187,195,209,${density*.81})`);
    veil.addColorStop(1,`rgba(167,181,197,${density*.69})`);
    ctx.fillStyle = veil;
    ctx.fillRect(0,top,WIDTH,HEIGHT-top);

    const banks = [
      {x:-120,y:643,w:1770,h:271,a:.46,v:14,seed:0,lift:368},
      {x:790,y:737,w:1200,h:329,a:.62,v:21,seed:1,lift:264},
      {x:250,y:811,w:1510,h:345,a:.60,v:33,seed:2,lift:143},
      {x:1040,y:941,w:1750,h:284,a:.48,v:41,seed:1,lift:50},
    ];
    for (const bank of banks) {
      const track = WIDTH+bank.w;
      const x = ((bank.x+t*bank.v)%track+track)%track-bank.w;
      const y = bank.y-bank.lift*reach+Math.sin(t*.38+bank.seed)*16;
      const height = bank.h*mix(.72,1.38,reach);
      ctx.globalAlpha = density*bank.a;
      drawWrapped(ctx,this.fogSprites[bank.seed],x,y,bank.w,height,track);
    }
    ctx.globalAlpha = 1;
  }

  cloudImages(daylight) {
    const tone = Math.round(mix(.36,1.09,daylight)*64)/64;
    this.cloudSprites ??= [6481,17017,26991].map(seed => {
      const source = cloudSprite(seed,'sky');
      return {source,image:makeCanvas(source.width,source.height)};
    });
    if (tone !== this.cloudTone) {
      this.cloudTone = tone;
      for (const {source,image} of this.cloudSprites) {
        const paint = image.getContext('2d');
        paint.clearRect(0,0,image.width,image.height);
        paint.filter = `brightness(${tone})`;
        paint.drawImage(source,0,0);
      }
    }
    return this.cloudSprites;
  }

  drawCloudCover(ctx, cover, t, daylight) {
    if (cover <= .003) return;
    const sprites = this.cloudImages(daylight);
    const layers = [
      {offset:104,y:13,w:815,h:215,speed:10,image:0,threshold:0},
      {offset:1020,y:108,w:1007,h:280,speed:15,image:1,threshold:0},
      {offset:737,y:-127,w:1030,h:350,speed:8,image:2,threshold:.21},
      {offset:1735,y:10,w:1280,h:360,speed:12,image:0,threshold:.34},
      {offset:330,y:166,w:1240,h:321,speed:18,image:2,threshold:.45},
    ];
    ctx.save();
    const transparency = mix(.78,.59,smooth(.83,1,cover));
    for (const layer of layers) {
      const track = WIDTH+layer.w;
      const x = (layer.offset+t*layer.speed)%track-layer.w;
      const opacity = smooth(layer.threshold,Math.min(1,layer.threshold+.75),cover);
      if (opacity <= .002) continue;
      ctx.globalAlpha = opacity*transparency;
      drawWrapped(ctx,sprites[layer.image].image,x,layer.y,layer.w,layer.h,track);
    }
    ctx.restore();
  }

  drawStorm(ctx, t, strength) {
    this.stormSprites ??= [cloudSprite(62333, false), cloudSprite(733859, false),
      cloudSprite(9235, false)];
    const rim = ctx.createLinearGradient(0, 0, 0, 374);
    rim.addColorStop(0, `rgba(55,66,82,${strength * .26})`);
    rim.addColorStop(.46, `rgba(41,49,66,${strength * .14})`);
    rim.addColorStop(1, 'rgba(41,49,66,0)');
    ctx.fillStyle = rim;
    ctx.fillRect(0, 0, WIDTH, 376);
    const rolls = [
      [-410, -113, 1600, 380, 0, 14, .89],
      [560, -100, 1560, 385, 1, 12, .95],
      [80, 25, 1230, 240, 2, 25, .86],
      [1190, -4, 1010, 230, 0, 19, .84],
      [440, -150, 1520, 380, 2, 7, .58],
    ];
    for (const [left, y, width, height, sprite, speed, opacity] of rolls) {
      const track = WIDTH + width * .68;
      const x = ((left + t * speed + width * .55) % track + track) % track - width * .55;
      ctx.globalAlpha = strength * opacity;
      drawWrapped(ctx,this.stormSprites[sprite],x,y,width,height,track);
    }
    ctx.globalAlpha = 1;
  }

  lightningInterval(amount) {
    return mix(19.5,2.65,Math.pow(amount,1.13));
  }

  startLightning(t, amount, allowBolts) {
    const x = random(105, WIDTH - 90);
    const y = random(25, 100);
    const proximity = Math.sqrt(amount) * random(.78,1);
    const tip = mix(250,840,proximity)+random(-38,38);
    const hasBolt = allowBolts && Math.random() < mix(.10,.35,amount);
    const segments = [[x, y]];
    const forks = [];
    if (hasBolt) {
      let px = x;
      const drift = random(-135,135)*mix(.42,1.18,proximity);
      let py = y;
      let i = 0;
      while (py < tip) {
        const interval = random(12,37)*mix(.66,1.15,proximity);
        px += random(-22,25)*mix(.45,1.25,proximity) + drift*(interval/(tip-y));
        py += interval;
        i += 1;
        segments.push([px, py]);
        if (i > 3 && py < tip*.69 && Math.random() < mix(.06,.27,proximity)) {
          const direction = Math.random() < .5 ? -1 : 1;
          const branch = [[px, py]];
          let bx = px;
          let by = py;
          for (let part = 0; part < 6; part += 1) {
            bx += direction * random(9, 20) + random(-9, 9);
            by += random(9, 19);
            branch.push([bx, by]);
          }
          forks.push(branch);
        }
      }
    }
    this.flash = {x,y,segments,forks,hasBolt,proximity,start:t,volume:random(.83,1)*Math.pow(amount,.88),
      offset:random(.16,.25),repeat:Math.random() < mix(.33,.75,amount)};
    this.nextLightning = t+random(.75,1.3)*this.lightningInterval(amount);
    this.lightningAmount = amount;
  }

  drawLightning(ctx, amount, t, allowBolts) {
    if (amount < .004) {
      this.nextLightning = null;
      this.lightningAmount = 0;
      this.flash = null;
      return;
    }
    if (this.nextLightning === null) {
      this.nextLightning = t+random(.23,.45)*this.lightningInterval(amount);
    } else if (this.nextLightning > t && this.lightningAmount > 0) {
      const ratio = this.lightningInterval(amount)/this.lightningInterval(this.lightningAmount);
      this.nextLightning = t+(this.nextLightning-t)*ratio;
    }
    this.lightningAmount = amount;
    if (t >= this.nextLightning) this.startLightning(t, amount, allowBolts);
    if (!this.flash) return;
    const {x,y,segments,forks,hasBolt,proximity,start,volume,offset,repeat} = this.flash;
    const age = t - start;
    if (age < 0 || age > .78) {
      this.flash = null;
      return;
    }
    const rise = mix(.084,.051,proximity);
    const pulse = (seconds, attack, decay) =>
      smooth(0,attack,seconds) * Math.exp(-Math.max(0,seconds-attack)/decay);
    const first = pulse(age,rise,mix(.062,.129,proximity));
    const second = repeat ? pulse(age-offset,rise*.78,.059)*.83 : 0;
    const third = repeat ? pulse(age-offset-.115,rise*.69,.047)*.36 : 0;
    const emission = Math.max(first, second, third);
    if (emission < .013) return;
    const a = volume * emission;

    const sheet = ctx.createLinearGradient(0, 0, 0, 560);
    sheet.addColorStop(0,`rgba(219,228,255,${a*mix(.43,.78,proximity)})`);
    sheet.addColorStop(.55,`rgba(173,191,229,${a*mix(.21,.56,proximity)})`);
    sheet.addColorStop(1,'rgba(137,158,202,0)');
    ctx.fillStyle = sheet;
    ctx.fillRect(0, 0, WIDTH, 560);
    const radius = mix(386,1090,proximity);
    const bloom = ctx.createRadialGradient(x,y+80,4,x,y+80,radius);
    bloom.addColorStop(0,`rgba(248,250,255,${a*mix(.65,.99,proximity)})`);
    bloom.addColorStop(.28,`rgba(222,233,255,${a*mix(.29,.66,proximity)})`);
    bloom.addColorStop(.69,`rgba(174,195,239,${a*mix(.08,.27,proximity)})`);
    bloom.addColorStop(1, 'rgba(123,152,210,0)');
    ctx.fillStyle = bloom;
    const left = Math.max(0,x-radius);
    ctx.fillRect(left,0,Math.min(WIDTH,x+radius)-left,930);

    if (!hasBolt || !allowBolts) return;
    const strike = new Path2D();
    const branches = new Path2D();
    for (const [i, point] of segments.entries()) {
      if (i) strike.lineTo(...point);
      else strike.moveTo(...point);
    }
    for (const fork of forks) {
      for (const [i, point] of fork.entries()) {
        if (i) branches.lineTo(...point);
        else branches.moveTo(...point);
      }
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = `rgba(125,169,255,${a * .23})`;
    ctx.lineWidth = mix(4.5,18,proximity);
    ctx.stroke(strike);
    ctx.strokeStyle = `rgba(151,190,255,${a * .77})`;
    ctx.lineWidth = mix(1.7,5.8,proximity);
    ctx.stroke(strike);
    ctx.strokeStyle = `rgba(217,232,254,${a * .94})`;
    ctx.lineWidth = mix(.68,3.6,proximity);
    ctx.stroke(strike);
    ctx.strokeStyle = `rgba(191,214,253,${a * .73})`;
    ctx.lineWidth = mix(.45,1.5,proximity);
    ctx.stroke(branches);
  }

  tornadoLocation(t) {
    const age = Math.max(0,t-this.tornadoStart);
    const orbit = age % 44;
    const progress = orbit / 44;
    const path = Math.min(1, progress/.94);
    const x = 85 + path*1775 + 42*Math.sin(orbit*.39) + 23*Math.sin(orbit*.83);
    const y = 45 + 13*Math.sin(orbit*.48);
    const width = 345 + 42*Math.sin(orbit*.27);
    const tipX = x + width*.15;
    const ridge = roofAt(tipX);
    const dip = smooth(.12,.91,.50+.44*Math.sin(orbit*.62-1.2)+.06*Math.sin(orbit*1.35));
    const life = smooth(.005,.062,progress)*(1-smooth(.81,.945,progress));
    const droop = mix(ridge-119,ridge+115,dip);
    const length = Math.max(16,mix(22,droop-y,life));
    return {x,y,width,length,tipX,life,dipping:life>.80 && y+length*.88>ridge+6 && dip>.72};
  }

  drawTornado(ctx, t) {
    const shape = this.tornadoLocation(t);
    if (shape.life < .018) return;
    if (!this.funnel) {
      const canvas = makeCanvas(254, 278);
      const context = canvas.getContext('2d');
      this.funnel = {canvas, context, image: context.createImageData(canvas.width, canvas.height)};
    }
    const {canvas, context, image} = this.funnel;
    if (t - this.funnelUpdated > .039 || t < this.funnelUpdated) {
      this.funnelUpdated = t;
      const noise = this.funnelNoise;
      const {width, height} = canvas;
      for (let row = 0; row < height; row += 1) {
        const v = row / (height - 1);
        const squeeze = .10 + .89 * (1 - v) ** 2.65;
        const center = .48 + .17 * v + Math.sin(v * 5.4 + t * .77) * .105 * v;
        const widthAtV = squeeze * (.43 + .025 * Math.sin(v * 16 + t));
        const topFlow = smooth(0, .14, v);
        const bottomFlow = 1 - smooth(.76, 1, v);
        for (let col = 0; col < width; col += 1) {
          const i = (row * width + col) * 4;
          const u = (col / (width - 1) - center) / widthAtV;
          if (Math.abs(u) > 1.22) {
            image.data[i + 3] = 0;
            continue;
          }
          const angle = Math.asin(clamp(u, -1, 1));
          const churn = noise(angle * 3.1 + t * 3.6, v * 19.0 - t * 1.9);
          const ribbons = noise(angle * 4.7 + v * 8 + t * 4.2, v * 38 - t * 4.1);
          const wisps = noise(u * 7.3 + v * 3.5 + t * 5, v * 58 - t * 2.6);
          const roughness = .29 + churn * .71;
          const edge = 1 - smooth(.69, 1.06, Math.abs(u) + (wisps - .44) * .22);
          const facing = clamp(.78 - u * .29 + Math.sin(angle * 3.4 + t * 4 + v * 9) * .13);
          const density = (roughness * .58 + ribbons * .30 + wisps * .12);
          const roll = Math.sin(v * 88 + u * 2.6 + churn * 4.7 - t * 4.6);
          const brightness = 50 + (facing * 62 + (density - .5) * 86 + roll * 4) *
            (1 - .32 * v);
          const alpha = topFlow * bottomFlow * edge * (.55 + density * .45);
          image.data[i] = brightness;
          image.data[i + 1] = brightness + 7;
          image.data[i + 2] = brightness + 17;
          image.data[i + 3] = clamp(alpha) * 255;
        }
      }
      context.putImageData(image, 0, 0);
    }
    ctx.globalAlpha = .89 * shape.life;
    ctx.drawImage(this.stormSprites[1], shape.x - 455, shape.y - 104, 910, 267);
    ctx.globalAlpha = shape.life;
    ctx.drawImage(canvas, shape.x - shape.width * .48, shape.y, shape.width, shape.length);
    ctx.globalAlpha = .80 * shape.life;
    ctx.drawImage(this.stormSprites[2], shape.x - 280, shape.y - 64, 570, 168);
    ctx.globalAlpha = 1;
  }

  drawBoards(ctx, enabled, t) {
    if (!enabled || this.tornadoStart === null) {
      this.boards.length = 0;
      this.nextBoard = null;
      this.boardBudget = 0;
      this.lastDip = false;
      return;
    }
    const shape = this.tornadoLocation(t);
    const before = this.tornadoLocation(Math.max(this.tornadoStart,t-.025));
    const after = this.tornadoLocation(t+.025);
    const descending = after.y+after.length > before.y+before.length;
    if (shape.dipping && !this.lastDip && descending) {
      this.boardBudget = Math.floor(random(8,13));
      this.nextBoard = t+random(.03,.09);
    } else if (!shape.dipping || !descending) {
      this.boardBudget = 0;
      this.nextBoard = null;
    }
    this.lastDip = shape.dipping;
    if (shape.dipping && descending && this.boardBudget > 0 && this.nextBoard !== null && t >= this.nextBoard) {
      this.boardSprites ??= [plankSprite(57), plankSprite(271), plankSprite(599)];
      const burst = Math.min(this.boardBudget,Math.floor(random(2,4.5)));
      for (let member=0; member<burst; member++) {
        const source = clamp(shape.tipX+random(-127,113),14,1789);
        this.boards.push({
          x:source, y:roofAt(source)+random(1,5), start:t,
          lifetime:random(2.1,4.3), width:random(13,33),
          drift:random(46,221), rise:random(103,263),
          angle:random(-Math.PI,Math.PI), rotation:random(2.1,5.8)*(Math.random()<.5?-1:1),
          wobble:random(0,TAU), sprite:Math.floor(random(0,3)),
        });
      }
      this.boardBudget -= burst;
      this.nextBoard = t+random(.13,.26);
    }
    this.boards = this.boards.filter(board => t - board.start < board.lifetime);
    for (const board of this.boards) {
      const age = (t - board.start) / board.lifetime;
      const x = board.x + age * board.drift +
        Math.sin(age * TAU * 2 + board.wobble) * age * 46;
      const y = board.y - age ** .81 * board.rise +
        Math.sin(age * TAU * 1.8 + board.wobble) * age * 21;
      const twist = (t - board.start) * board.rotation + board.wobble;
      const tilt = board.angle + twist * .47;
      const width = board.width * (.77 + age * .54);
      const height = Math.max(2.1, width * (.07 + .115 * Math.abs(Math.cos(twist))));
      const opacity = smooth(0, .14, age) * (1 - smooth(.78, 1, age));
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(tilt);
      ctx.globalAlpha = opacity * .9;
      ctx.fillStyle = '#30271d';
      ctx.fillRect(-width * .485, -height * .5 + 1.2, width * .97, height);
      ctx.drawImage(this.boardSprites[board.sprite], -width / 2, -height / 2, width, height);
      ctx.restore();
    }
  }
}
