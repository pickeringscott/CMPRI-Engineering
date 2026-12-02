import * as astro from 'astronomy-engine';

// Civil times and lunar positions for the Champaign photo projection.
const degree = Math.PI / 180;
const latitude = 40.1164;
const longitude = -88.2434;
const zone = 'America/Chicago';
const observer = new astro.Observer(latitude, longitude, 225);
const dayMs = 86400000;
const chicagoClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: zone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const skyStops = [0, .14, .33, .62, 1];
// The lower colors represent the horizon beyond the building's silhouette.
const skyPalettes = [
  {altitude: -20, colors: [[1,4,12],[2,6,16],[4,9,22],[7,14,31],[10,19,39]]},
  {altitude: -13, colors: [[2,7,20],[4,11,29],[9,18,45],[20,30,58],[43,37,58]]},
  {altitude: -8, colors: [[5,16,43],[10,23,58],[24,37,82],[54,58,105],[119,74,96]]},
  {altitude: -4.5, colors: [[18,42,79],[26,54,97],[42,73,120],[77,95,138],[178,104,101]]},
  {altitude: -.83, colors: [[29,75,129],[40,91,150],[63,115,173],[110,141,182],[222,151,109]]},
  {altitude: 5, colors: [[42,96,151],[55,109,166],[80,132,184],[126,165,198],[223,193,149]]},
  {altitude: 14, colors: [[43,104,165],[56,119,177],[77,139,190],[112,164,202],[177,202,217]]},
  {altitude: 47, colors: [[34,93,158],[49,114,175],[71,140,193],[108,166,205],[175,204,220]]},
];

function clamp(value, lower = 0, upper = 1) {
  return Math.min(upper, Math.max(lower, value));
}

function smooth(lower, upper, value) {
  const fraction = clamp((value - lower) / (upper - lower));
  return fraction * fraction * (3 - 2 * fraction);
}

function mix(from, to, fraction) {
  return from.map((component, index) => component + (to[index] - component) * fraction);
}

function rgb(color) {
  return 'rgb(' + color.map(Math.round).join(',') + ')';
}

function getDate(value) {
  const candidate = value == null ? new Date() : new Date(value);
  return Number.isFinite(candidate.valueOf()) ? candidate : new Date();
}

function clockParts(date) {
  const components = Object.fromEntries(chicagoClock.formatToParts(date).map(part => [part.type, Number(part.value)]));
  return [components.year, components.month, components.day, components.hour, components.minute, components.second];
}

function chicagoTime(date, hour = 0) {
  const [year, month, day] = clockParts(date);
  const expected = Date.UTC(year, month - 1, day, hour);
  let estimate = expected + 6 * 3600000;
  for (let attempt = 0; attempt < 3; attempt++) {
    const [y, m, d, h, min, sec] = clockParts(new Date(estimate));
    estimate += expected - Date.UTC(y, m - 1, d, h, min, sec);
  }
  return estimate;
}

function celestialPosition(body, now, siderealHours) {
  const equatorial = astro.Equator(body, now, observer, true, true);
  const horizontal = astro.Horizon(now, observer, equatorial.ra, equatorial.dec);
  const radiusKm = body === astro.Body.Sun ? 695700 : 1737.4;
  const radiusDegrees = Math.asin(radiusKm / (149597870.7 * equatorial.dist)) / degree;
  const apparentRise = -(.5667 + radiusDegrees);
  const localSiderealHours = siderealHours + longitude / 15;
  const hourAngle = ((localSiderealHours - equatorial.ra + 36) % 24 - 12) * 15;
  const dec = equatorial.dec * degree;
  const lat = latitude * degree;
  const cosineRise = (Math.sin(apparentRise * degree) - Math.sin(lat) * Math.sin(dec)) /
    (Math.cos(lat) * Math.cos(dec));
  const riseSpan = Math.acos(clamp(cosineRise, -1, 1)) / degree;
  return {
    altitude: horizontal.altitude,
    azimuth: horizontal.azimuth,
    hourAngle,
    highest: 90 - Math.abs(latitude - equatorial.dec),
    apparentRise,
    fraction: .5 + hourAngle / (2 * riseSpan),
  };
}

function paletteAt(altitude, cloudCover) {
  const second = skyPalettes.findIndex(palette => palette.altitude > altitude);
  let colors;
  if (second === -1) {
    colors = skyPalettes.at(-1).colors;
  } else if (second === 0) {
    colors = skyPalettes[0].colors;
  } else {
    const previous = skyPalettes[second - 1];
    const next = skyPalettes[second];
    const fraction = (altitude - previous.altitude) / (next.altitude - previous.altitude);
    colors = previous.colors.map((color, index) => mix(color, next.colors[index], fraction));
  }
  const day = smooth(-8, 8, altitude);
  const cloudTint = mix([13,18,26], [103,115,131], day);
  const cloudStrength = Math.pow(cloudCover,1.2)*.93;
  return colors.map((color, index) => {
    const elevationTint = mix(cloudTint, [176 * day,180 * day,187 * day], index * .11);
    return mix(color, elevationTint, cloudStrength);
  });
}

function randomGenerator(seed) {
  return function () {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function softOrb(ctx, x, y, radius, stops) {
  const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  for (const [distance, color] of stops) gradient.addColorStop(distance, color);
  ctx.fillStyle = gradient;
  ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
}

function moonLightAngle(sun, moon) {
  const a = moon.altitude * degree;
  const z = moon.azimuth * degree;
  const sunAltitude = sun.altitude * degree;
  const sunAzimuth = sun.azimuth * degree;
  const sx = Math.cos(sunAltitude) * Math.sin(sunAzimuth);
  const sy = Math.cos(sunAltitude) * Math.cos(sunAzimuth);
  const sz = Math.sin(sunAltitude);
  const alongAzimuth = sx * Math.cos(z) - sy * Math.sin(z);
  const alongAltitude = -Math.sin(a) * (sx * Math.sin(z) + sy * Math.cos(z)) + Math.cos(a) * sz;
  return Math.atan2(-alongAltitude, alongAzimuth);
}

// The supplied guide marks the common center of the two discs in
// 1920×1080 scene coordinates. The first point blends from the upper path.
const markedDescent = [
  [1180,80.7], [1457.5,187.8], [1547.4,234], [1636.4,280.2],
  [1717.3,336.4], [1777.3,396.6], [1853.2,483.9], [1909.2,555.2],
];
const descentSlopes = markedDescent.map(([x,y],index) => {
  if (index === 0) return 0;
  const [leftX,leftY] = markedDescent[index-1];
  const leftSpan = x-leftX;
  const leftSlope = (y-leftY)/leftSpan;
  const right = markedDescent[index+1];
  if (!right) return leftSlope;
  const rightSpan = right[0]-x;
  const rightSlope = (right[1]-y)/rightSpan;
  const a = 2*rightSpan+leftSpan;
  const b = rightSpan+2*leftSpan;
  return (a+b)/(a/leftSlope+b/rightSlope);
});

function descentCenter(x) {
  const next = markedDescent.findIndex(([at]) => at > x);
  if (next === 0) return markedDescent[0][1];
  if (next === -1) {
    const [lastX,lastY] = markedDescent.at(-1);
    return lastY+(x-lastX)*descentSlopes.at(-1);
  }
  const [leftX,leftY] = markedDescent[next-1];
  const [rightX,rightY] = markedDescent[next];
  const span = rightX-leftX;
  const t = (x-leftX)/span;
  const t2 = t*t;
  const t3 = t2*t;
  return (2*t3-3*t2+1)*leftY+(t3-2*t2+t)*span*descentSlopes[next-1]+
    (-2*t3+3*t2)*rightY+(t3-t2)*span*descentSlopes[next];
}

export class AstronomicalSky {
  constructor({width = 1920, height = 1080} = {}) {
    this.width = width;
    this.height = height;
    this.scale = width / 1920;
    this.stars = this.createStars();
    this.lastObservation = null;
    this.lastObservationSecond = null;
    this.lastEvents = null;
    this.lastEventsDate = null;
    this.lastEventsEnd = null;
    this.timeZone = zone;
    this.location = {latitude, longitude};
    this.viewport = {left:0,top:0,right:width,bottom:height};
    this.horizon = null;
    this.skyPaths = new Map();
  }

  createStars() {
    const random = randomGenerator(87249);
    return Array.from({length: 13}, () => ({
      x: random() * this.width,
      y: (.025+Math.pow(random(),1.22)*.16)*this.height,
      radius: (.48 + Math.pow(random(), 3) * 1.04) * this.scale,
      brightness: .24+Math.pow(random(),1.25)*.45,
      phase: random() * Math.PI * 2,
      rate: .46 + random() * 1.36,
      color: ['#fdf3dd', '#f6faff', '#cadfff'][Math.floor(random() * 3)],
    }));
  }

  eventsAt(value = new Date()) {
    const date = getDate(value);
    if (date.valueOf() >= this.lastEventsDate && date.valueOf() < this.lastEventsEnd) return this.lastEvents;
    const startMs = chicagoTime(date);
    const start = new Date(startMs);
    const endMs = chicagoTime(new Date(startMs + 30 * 3600000));
    const limit = (endMs - startMs) / dayMs;
    const withinDay = (event) => {
      const time = event?.date ?? null;
      return time && time.valueOf() < endMs ? time : null;
    };
    const sun = astro.Body.Sun;
    const moon = astro.Body.Moon;
    const twilight = (altitude, direction) => withinDay(astro.SearchAltitude(sun, observer, direction, start, limit, altitude));
    const noon = astro.SearchHourAngle(sun, observer, 0, start);
    this.lastEventsDate = startMs;
    this.lastEventsEnd = endMs;
    this.lastEvents = {
      timeZone: zone,
      astronomicalDawn: twilight(-18, 1),
      nauticalDawn: twilight(-12, 1),
      dawn: twilight(-6, 1),
      sunrise: withinDay(astro.SearchRiseSet(sun, observer, 1, start, limit)),
      solarNoon: withinDay(noon.time),
      civilNoon: new Date(chicagoTime(date, 12)),
      sunset: withinDay(astro.SearchRiseSet(sun, observer, -1, start, limit)),
      dusk: twilight(-6, -1),
      nauticalDusk: twilight(-12, -1),
      astronomicalDusk: twilight(-18, -1),
      moonrise: withinDay(astro.SearchRiseSet(moon, observer, 1, start, limit)),
      moonset: withinDay(astro.SearchRiseSet(moon, observer, -1, start, limit)),
    };
    return this.lastEvents;
  }

  observation(now) {
    const second = Math.floor(now.valueOf() / 1000);
    if (second === this.lastObservationSecond) return this.lastObservation;
    const siderealHours = astro.SiderealTime(now);
    this.lastObservationSecond = second;
    this.lastObservation = {
      sun: celestialPosition(astro.Body.Sun, now, siderealHours),
      moon: celestialPosition(astro.Body.Moon, now, siderealHours),
      moonPhase: astro.MoonPhase(now) / 360,
    };
    return this.lastObservation;
  }

  solarPath(date) {
    const {sunrise, civilNoon, sunset} = this.eventsAt(date);
    if (!sunrise || !sunset) return null;
    const fromNoon = date - civilNoon;
    const halfDay = fromNoon <= 0 ? civilNoon - sunrise : sunset - civilNoon;
    return .5 + fromNoon / (2 * halfDay);
  }

  setViewport(bounds) {
    if (Object.keys(bounds).some(key => bounds[key] !== this.viewport[key])) {
      this.viewport = bounds;
      this.skyPaths.clear();
    }
  }

  setHorizon(photo) {
    const canvas = document.createElement('canvas');
    canvas.width = this.width;
    canvas.height = this.height;
    const context = canvas.getContext('2d',{willReadFrequently:true});
    context.drawImage(photo,0,0,this.width,this.height);
    const {data} = context.getImageData(0,0,this.width,this.height);
    const horizon = new Uint16Array(this.width).fill(this.height);
    for (let x=0; x<this.width; x++) {
      for (let y=0; y<this.height; y++) {
        if (data[(y*this.width+x)*4+3] < 16) continue;
        horizon[x] = y;
        break;
      }
    }
    this.horizon = horizon;
    this.skyPaths.clear();
  }

  skyPath(nominalRadius) {
    if (this.skyPaths.has(nominalRadius)) return this.skyPaths.get(nominalRadius);
    const {left,top,right,bottom} = this.viewport;
    const center = Math.round(this.width/2);
    const span = right-left;
    let best = null;
    let peripheral = null;
    for (const factor of [1,.82,.65,.48,.33]) {
      const radius = nominalRadius*factor;
      const guard = Math.ceil(radius+3*this.scale);
      const first = Math.ceil(left+guard);
      const last = Math.floor(right-guard);
      const topLimit = top+guard;
      const bottomLimit = bottom-guard;
      if (first >= center || center >= last || topLimit >= bottomLimit) continue;
      const clearance = Array.from({length:guard*2+1},(_,i) =>
        Math.sqrt(guard*guard-(i-guard)*(i-guard)));
      const limits = new Float32Array(this.width);
      for (let x=first; x<=last; x++) {
        let limit = bottomLimit;
        if (this.horizon) for (let i=0; i<clearance.length; i++) {
          const skyline = this.horizon[x+i-guard];
          if (skyline !== undefined) limit = Math.min(limit,skyline-clearance[i]);
        }
        limits[x] = limit;
      }
      if (limits[center] < topLimit) {
        if (!peripheral) {
          // If the crop removes the central sky entirely, keep the discs
          // visible in a connected patch elsewhere in the frame.
          let open = first;
          for (let x=first; x<=last+1; x++) {
            if (x <= last && limits[x] >= topLimit) continue;
            if (x-open > 1 && (!peripheral || x-open > peripheral.end-peripheral.start)) {
              peripheral = {radius,center:(open+x-1)/2,start:open,end:x-1,topLimit,bottomLimit,limits};
            }
            open = x+1;
          }
        }
        continue;
      }
      let start = center;
      let end = center;
      while (start > first && limits[start-1] >= topLimit) start--;
      while (end < last && limits[end+1] >= topLimit) end++;
      if (start === end) continue;
      const inset = Math.min(span*.048,(end-start)*.08);
      const path = {radius,center,start:Math.min(center,start+inset),end:Math.max(center,end-inset),
        topLimit,bottomLimit,limits};
      if (!best || end-start > best.end-best.start) best = path;
      if (end-start >= span*.12) break;
    }
    const path = best || peripheral;
    this.skyPaths.set(nominalRadius,path);
    return path;
  }

  project(position, override, pathFraction = null, nominalRadius = 28*this.scale) {
    const manual = Number.isFinite(override);
    const timed = Number.isFinite(pathFraction);
    const fraction = manual ? clamp(override) : timed ? pathFraction : position.fraction;
    const progress = clamp(fraction);
    const arc = Math.sin(progress*Math.PI);
    const altitude = manual ? position.apparentRise+arc*(position.highest-position.apparentRise) : position.altitude;
    const aboveHorizon = timed && !manual ? fraction >= 0 && fraction <= 1 :
      altitude >= position.apparentRise-1e-5 && fraction >= -.012 && fraction <= 1.012;
    const path = this.skyPath(28*this.scale);
    if (!path) return {...position,altitude,fraction,x:this.width/2,y:this.viewport.top,visible:false,opacity:0};

    const {left,top,right,bottom} = this.viewport;
    const {radius,center} = path;
    const drawRadius = radius*nominalRadius/(28*this.scale);
    const guard = Math.ceil(radius+3*this.scale);
    const minY = top+guard;
    const maxY = bottom-guard;
    const centered = center === Math.round(this.width/2);
    const gap = this.width*(147/1920);
    const branding = this.width*(1432/1920);
    const opening = this.width*(1794/1920);
    const first = centered ? clamp(gap,left+guard,center-guard) : path.start;
    const last = centered ? right-guard : path.end;
    const reappears = last-radius > opening;
    const visibleEnd = reappears ? .986 : 1;
    const climb = .19;
    const descent = .76;
    const climbEnd = Math.min(center,Math.max(first+(center-first)*.37,path.start));
    const signGuide = centered ? clamp(branding,center+(last-center)*.45,center+(last-center)*.70) :
      center+(last-center)*.46;
    const sign = Math.min(signGuide,path.end);
    const between = (a,b,start,stop) => a+(b-a)*clamp((progress-start)/(stop-start));
    const x = progress <= climb ? between(first,climbEnd,0,climb) :
      progress <= .5 ? between(climbEnd,center,climb,.5) :
      progress <= descent ? between(center,sign,.5,descent) :
      between(sign,last,descent,visibleEnd)+
        (reappears ? (right+radius+1-last)*smooth(visibleEnd,1,progress) : 0);

    const skyline = column => this.horizon?.[clamp(Math.round(column),0,this.width-1)] ?? this.height*.25;
    const dipEnd = clamp(this.width*(1717/1920),sign+(last-sign)*.48,sign+(last-sign)*.76);
    const crown = this.height*.074+15*this.scale*((x-center)/(this.width*.5))**2;
    const ceiling = path.limits[Math.round(x)];
    const level = clamp(crown,minY,ceiling >= minY ? Math.min(maxY,ceiling) : maxY);
    let buriedY = 0;
    for (let offset=-Math.ceil(radius); offset<=radius; offset++) {
      const depth = Math.sqrt(Math.max(0,radius*radius-offset*offset));
      buriedY = Math.max(buriedY,skyline(first+offset)+depth);
    }
    const startY = clamp(buriedY+8*this.scale,minY,maxY);
    const dipY = clamp(reappears ? this.height*(440/1080) : skyline(dipEnd)+radius+7*this.scale,minY,maxY);
    const rise = smooth(0,climb,progress);
    const fall = smooth(sign,dipEnd,x);
    let y = startY+(level-startY)*rise+(dipY-level)*fall;
    const [joinX,joinY] = markedDescent[0];
    const rightY = markedDescent.at(-1)[1];
    if (right > markedDescent[1][0]*this.scale && x >= joinX*this.scale) {
      const openingY = clamp(joinY*this.scale,minY,maxY);
      const exitY = clamp(rightY*this.scale,minY,maxY);
      const progressY = (descentCenter(x/this.scale)-joinY)/(rightY-joinY);
      y = clamp(openingY+(exitY-openingY)*progressY,minY,maxY);
    }

    const fadeEndStart = reappears ? clamp(opening+radius+15*this.scale,dipEnd,last-1) :
      dipEnd+(last-dipEnd)*.20;
    const fade = (1-.40*fall)*(1-smooth(fadeEndStart,last,x));
    const opacity = centered && buriedY < maxY ? fade : fade*smooth(0,.10,progress);
    return {...position,altitude,fraction,x,y,minY,
      maxY:ceiling >= minY ? Math.min(maxY,ceiling) : maxY,
      radius:drawRadius,opacity,visible:aboveHorizon && opacity > .001};
  }

  draw(ctx, {now, clouds = 0, sunPosition, moonPosition, moonPhase} = {}, elapsedSeconds = 0) {
    const date = getDate(now);
    const cloudCover = Number.isFinite(clouds) ? clamp(clouds) : 0;
    const observed = this.observation(date);
    const sun = this.project(observed.sun,sunPosition,this.solarPath(date),this.scale*28);
    const moon = this.project(observed.moon,moonPosition,null,this.scale*24);
    const phase = Number.isFinite(moonPhase) ? clamp(moonPhase) : observed.moonPhase;
    const light = smooth(-9.5, 13, sun.altitude);
    const phaseAngle = phase * Math.PI * 2;
    const illuminated = (1 - Math.cos(phaseAngle)) * .5;

    ctx.save();
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    const gradient = ctx.createLinearGradient(0, 0, 0, this.height * .61);
    paletteAt(sun.altitude, cloudCover).forEach((color, index) => gradient.addColorStop(skyStops[index], rgb(color)));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, this.width, this.height);
    this.drawHorizonLight(ctx, sun, cloudCover);
    this.drawStars(ctx, sun.altitude, cloudCover, elapsedSeconds);

    const directLight = 1-smooth(.06,.97,cloudCover);
    const sunVisible = sun.visible && directLight > .001;
    const moonVisible = moon.visible && illuminated > .008 && directLight > .001;
    // Render the Moon first so a crossing keeps the Sun in front.
    if (moonVisible) {
      const angle = Number.isFinite(sunPosition) || Number.isFinite(moonPosition) ?
        Math.atan2(sun.y-moon.y,sun.x-moon.x) : moonLightAngle(observed.sun,observed.moon);
      const side = Number.isFinite(moonPhase) && phase > .5 ? -1 : 1;
      this.drawMoon(ctx,moon,moon.radius,phaseAngle,angle,illuminated,light,directLight*moon.opacity,side);
    }
    if (sunVisible) this.drawSun(ctx,sun,sun.radius,directLight*sun.opacity);
    ctx.restore();

    return {
      sun, moon, moonPhase: phase, illuminated, daylight: light,
      solarAltitude: sun.altitude, lunarAltitude: moon.altitude,
      sunVisible, moonVisible, directLight,
      starsVisible: 1 - smooth(-15, -6, sun.altitude), cloudCover,
    };
  }

  drawHorizonLight(ctx, sun, cloudCover) {
    const altitude = sun.altitude;
    const twilight = smooth(-15, -3, altitude) * (1 - smooth(.4, 15, altitude));
    if (twilight < .002) return;
    const height = this.height;
    const x = clamp(sun.x, this.width * -.07, this.width * 1.07);
    const y = Math.min(this.height * .56, sun.y + this.height * .035);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, .49);
    ctx.globalAlpha = twilight*(1-smooth(.10,.97,cloudCover));
    ctx.globalCompositeOperation = 'screen';
    softOrb(ctx, 0, 0, height * .81, [
      [0, 'rgba(228,104,41,.50)'],
      [.23, 'rgba(205,72,43,.29)'],
      [.59, 'rgba(132,37,63,.13)'],
      [1, 'rgba(125,45,59,0)'],
    ]);
    ctx.restore();
  }

  drawStars(ctx, solarAltitude, cloudCover, elapsed) {
    const darkness = 1 - smooth(-15, -6, solarAltitude);
    const transparency = 1-smooth(.17,.55,cloudCover);
    if (darkness * transparency < .009) return;
    for (const star of this.stars) {
      const shimmer = .88 + .12 * Math.sin(elapsed * star.rate + star.phase);
      const horizonAttenuation = 1 - .8 * smooth(this.height * .15, this.height * .56, star.y);
      ctx.globalAlpha = darkness * transparency * star.brightness * shimmer * horizonAttenuation;
      ctx.fillStyle = star.color;
      ctx.beginPath();
      ctx.arc(star.x, star.y, star.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  drawSun(ctx, sun, radius, attenuation) {
    const warm = 1 - smooth(4, 28, sun.altitude);
    const x = sun.x;
    const y = sun.y;
    ctx.save();
    ctx.globalAlpha = attenuation;
    ctx.globalCompositeOperation = 'screen';
    softOrb(ctx, x, y, radius * (5.8 + warm * 3), [
      [0, 'rgba(255,238,199,.94)'],
      [.12, 'rgba(255,223,160,.65)'],
      [.27, 'rgba(255,199,116,.27)'],
      [.52, 'rgba(255,169,95,.08)'],
      [1, 'rgba(255,169,95,0)'],
    ]);
    ctx.globalCompositeOperation = 'source-over';
    const disc = ctx.createRadialGradient(x - radius * .28, y - radius * .34, radius * .03, x, y, radius);
    disc.addColorStop(0, rgb(mix([255,255,247], [255,248,221], warm)));
    disc.addColorStop(.72, rgb(mix([255,251,231], [255,226,163], warm)));
    disc.addColorStop(.92, rgb(mix([255,248,219], [255,207,131], warm)));
    disc.addColorStop(1, 'rgba(255,221,151,0)');
    ctx.fillStyle = disc;
    ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
    ctx.restore();
  }

  drawMoon(ctx,moon,radius,phaseAngle,angle,illuminated,daylight,attenuation,side) {
    const contrast = attenuation * (1 - daylight * .64);
    const warm = 1 - smooth(3, 17, moon.altitude);
    const x = moon.x;
    const y = moon.y;
    ctx.save();
    ctx.globalAlpha = attenuation * (1 - daylight) * illuminated * .24;
    ctx.globalCompositeOperation = 'screen';
    softOrb(ctx, x, y, radius * 3.8, [
      [0, 'rgba(192,220,255,.57)'],
      [.38, 'rgba(171,209,249,.24)'],
      [1, 'rgba(157,198,245,0)'],
    ]);
    ctx.globalCompositeOperation = 'source-over';
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.globalAlpha = contrast * (1 - daylight) * .23;
    ctx.fillStyle = '#354256';
    ctx.beginPath();
    ctx.arc(0, 0, radius, 0, Math.PI * 2);
    ctx.fill();

    // The terminator is the projection of a half-illuminated sphere.
    ctx.beginPath();
    ctx.arc(0,0,radius,-Math.PI/2,Math.PI/2,side < 0);
    for (let index = 36; index >= 0; index--) {
      const polar = -Math.PI / 2 + Math.PI * index / 36;
      ctx.lineTo(side*Math.cos(polar)*Math.cos(phaseAngle)*radius,Math.sin(polar)*radius);
    }
    ctx.closePath();
    ctx.clip();

    const fill = ctx.createRadialGradient(radius * .17, -radius * .18, radius * .06, 0, 0, radius);
    fill.addColorStop(0, rgb(mix([246,249,246], [255,237,204], warm)));
    fill.addColorStop(.74, rgb(mix([221,231,240], [238,216,180], warm)));
    fill.addColorStop(1, rgb(mix([186,203,224], [212,177,136], warm)));
    ctx.globalAlpha = contrast * .96;
    ctx.fillStyle = fill;
    ctx.fillRect(-radius, -radius, radius * 2, radius * 2);

    ctx.globalAlpha = contrast * .44;
    for (const [mx, my, size, shine] of [
      [-.31,-.35,.36,false],[.08,-.38,.28,false],[.23,-.1,.23,false],[-.38,.15,.27,false],
      [.29,.35,.26,false],[-.11,.29,.14,true],[.49,.14,.11,true],[-.64,.25,.15,true],
      [.35,-.54,.12,true],[-.11,-.55,.11,false],[.14,.68,.1,false],[-.28,.62,.13,true],
    ]) {
      const tone = shine ? 255 : 94;
      softOrb(ctx, mx * radius, my * radius, size * radius, [
        [0, 'rgba(' + tone + ',' + tone + ',' + (shine ? 249 : 112) + ',.53)'],
        [.52, 'rgba(' + tone + ',' + tone + ',' + (shine ? 249 : 112) + ',.19)'],
        [1, 'rgba(' + tone + ',' + tone + ',' + (shine ? 249 : 112) + ',0)'],
      ]);
    }
    ctx.restore();
  }
}
