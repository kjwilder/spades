import { test } from 'node:test';
import assert from 'node:assert/strict';
import { speedPercent, speedDelays, speedLabel, NORMAL_DELAYS, FAST_DELAYS } from '../js/speed.js';

test('the slider ends match the old normal and fast pacing', () => {
  assert.deepEqual(speedDelays(0), NORMAL_DELAYS);
  assert.deepEqual(speedDelays(100), FAST_DELAYS);
  assert.deepEqual(speedDelays(50), { ai: 425, trick: 850 });
});

test('each 10% step makes the computer strictly faster', () => {
  for (let p = 10; p <= 100; p += 10) {
    assert.ok(speedDelays(p).ai < speedDelays(p - 10).ai);
    assert.ok(speedDelays(p).trick < speedDelays(p - 10).trick);
  }
});

test('old named settings migrate: slow and normal to 0%, fast to 100%', () => {
  assert.equal(speedPercent('slow'), 0);
  assert.equal(speedPercent('normal'), 0);
  assert.equal(speedPercent('fast'), 100);
});

test('saved values are clamped and snapped to 10% steps', () => {
  assert.equal(speedPercent('40'), 40);
  assert.equal(speedPercent(37), 40);
  assert.equal(speedPercent(-20), 0);
  assert.equal(speedPercent(250), 100);
  for (const junk of [undefined, null, '', 'zoom', NaN, true]) assert.equal(speedPercent(junk), 0);
});

test('labels name the ends and show the percentage between', () => {
  assert.equal(speedLabel(0), 'Normal');
  assert.equal(speedLabel(30), '30% faster');
  assert.equal(speedLabel(100), 'Fast');
});
