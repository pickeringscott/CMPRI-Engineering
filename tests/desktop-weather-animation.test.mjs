import assert from 'node:assert/strict';
import test from 'node:test';
import { WeatherEffects } from '../src/lib/weather-animation/effects.js';
import { createTrack, phaseWeights, releaseSnow, updateTrack } from '../src/lib/weather-animation/state.js';

test('the precipitation slider shares one continuous blend between accumulation and the renderer', () => {
  const intensity = .8;
  const mixed = step => ({kind:'mix', mix:step/100, intensity, manual:true});
  const effects = new WeatherEffects();
  let previous = 0;
  for (let step = 0; step <= 100; step++) {
    const weather = mixed(step);
    const weights = phaseWeights(weather);
    const particles = effects.precipitation(weather);
    assert.equal(particles.snow, weights.snow);
    assert.equal(particles.freezingRain, weights.freezingRain);
    assert.ok(Math.abs(particles.rain + particles.freezingRain + particles.snow - intensity) < 1e-9);
    assert.ok(Math.abs(weights.snow - previous) <= .017);
    previous = weights.snow;
  }

  assert.equal(effects.precipitation(mixed(50)).snow, 0);
  const firstBlend = effects.precipitation(mixed(51));
  assert.ok(firstBlend.snow > 0 && firstBlend.freezingRain > firstBlend.snow);
  const cover = createTrack(.4,0,.4);
  updateTrack(cover,mixed(51),30);
  assert.ok(cover.ice > 0);
  assert.equal(cover.snow,.4);
});

test('the first snow increment next to ice grows even on fast render intervals', () => {
  const effects = new WeatherEffects();
  const ctx = {save() {}, restore() {}};
  effects.drawPrecipitation = () => {};
  const weather = {kind:'mix', intensity:.05, mix:.5};
  effects.draw(ctx,ctx,weather,1/120,0);
  assert.equal(effects.current.snow,0);
  weather.mix = .51;
  for (let frame = 1; frame <= 120; frame++) effects.draw(ctx,ctx,weather,1/120,frame/120);
  assert.ok(effects.current.snow > .0009);
  assert.ok(effects.current.freezingRain > effects.current.snow);
});

test('manual full accumulation holds independently of flakes until released', () => {
  const dry = {kind:'clear', intensity:0};
  const accumulating = createTrack(0,0,1);
  updateTrack(accumulating,{...dry,manual:true},30);
  assert.equal(accumulating.snow,1);
  updateTrack(accumulating,{kind:'snow',intensity:.65,manual:true},30);
  updateTrack(accumulating,{...dry,manual:true},45);
  assert.equal(accumulating.snow,1);

  const live = createTrack();
  releaseSnow(live,dry,accumulating.snow);
  updateTrack(live,dry,25);
  assert.equal(live.snow,.5);
});

test('live lightning paints silent sky flashes and higher strength schedules them sooner', context => {
  context.mock.method(Math,'random',() => .05);
  const effects = new WeatherEffects();
  let sheetPaints = 0;
  const gradient = {addColorStop() {}};
  const canvas = {
    createLinearGradient:() => gradient,
    createRadialGradient:() => gradient,
    fillRect() { sheetPaints++; },
    stroke() { assert.fail('Live lightning must use sky flashes'); },
  };
  effects.drawLightning(canvas,.32,0,false);
  const occasionalStart = effects.nextLightning;
  effects.drawLightning(canvas,.32,occasionalStart,false);
  effects.drawLightning(canvas,.32,occasionalStart+.1,false);
  assert.equal(sheetPaints,2);
  assert.equal(effects.flash.hasBolt,false);
  effects.drawLightning(canvas,0,20,false);
  effects.drawLightning(canvas,.8,20,false);
  assert.ok(effects.nextLightning-20 < occasionalStart*.6);
  effects.startLightning(30,.8,true);
  assert.equal(effects.flash.hasBolt,true);
});
