import test from 'node:test';
import assert from 'node:assert/strict';
import { patternDetector } from '../../frontend/src/activity-patterns.js';

test('only sustained repeat signals qualify, and release or long gaps reset the detector', () => {
  const detector = patternDetector();
  assert.equal(detector.observe('held', 0), null);
  assert.equal(detector.observe('held', 60), 'held');
  assert.equal(detector.observe('held', 3000), null);
  detector.reset();
  assert.equal(detector.observe('held', 3050), null);
  for (let n = 0; n < 7; n++) assert.equal(detector.observe('click', 4000 + n * 500), null);
  assert.equal(detector.observe('click', 7500), 'click');
  assert.equal(detector.observe('click', 8300), null);
  detector.reset();
  for (let n = 0; n < 8; n++) assert.ok(!detector.motion(n % 2 ? -1 : 1, 0, n * 500));
  assert.equal(detector.motion(1, 0, 4000), 'motion');
  assert.equal(detector.motion(0, 1, 4250), null);
});
