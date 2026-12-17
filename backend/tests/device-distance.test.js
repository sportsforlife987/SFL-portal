import test from 'node:test';
import assert from 'node:assert/strict';
import { compareDevices, distanceStatus } from '../src/services/device-distance.js';
import { summarize } from '../src/services/attendance.js';
import { at } from '../src/utils/time.js';

test('manager timer requires fresh readings and a confirmed five-minute interval', () => {
  const pair = { secret: 'private', fix: { at: 300000 }, phoneAt: 300000,
    separation: { start: 0, last: 280000 } };
  assert.deepEqual(distanceStatus(pair, 301000), { label: 'Over 15 m', start: 0, expires: 345000 });
  pair.separation.last = 300000;
  assert.equal(distanceStatus(pair, 301000).label, 'Time away');
  assert.deepEqual(distanceStatus(pair, 345000), { label: 'No recent reading' });
  assert.equal(distanceStatus({ ...pair, test: true }, 301000), undefined);
});

function setup() {
  const shift = { start: 0, breaks: [] };
  const laptop = {};
  function sample(t, metres = 30, accuracy = 2, age = 0) {
    laptop.fix = { latitude: 0, longitude: 0, accuracy, at: t - age };
    return compareDevices(laptop, { latitude: metres / 111195, longitude: 0, accuracy }, t, shift);
  }
  return { sample, shift };
}
test('the daily total includes full qualifying intervals only and leaves productive time unchanged', () => {
  const { shift, sample } = setup();
  shift.day = '2026-12-17';
  shift.start = at(shift.day, '10:00');
  const read = (seconds, metres) => sample(shift.start + seconds * 1000, metres);
  const summary = seconds => summarize(shift, shift.start + seconds * 1000);
  for (let t = 0; t <= 240; t += 20) read(t);
  read(260, 5);
  assert.equal(summary(260).distanceAwaySeconds, 0);
  for (let t = 300; t <= 720; t += 20) read(t);
  read(740, 5);
  assert.equal(summary(800).distanceAwaySeconds, 420);
  for (let t = 900; t <= 1200; t += 20) read(t);
  assert.equal(summary(1500).distanceAwaySeconds, 720);
  assert.equal(summary(1500).productiveMinutes, 25);
  assert.equal(shift.distanceReviews.length, 2);
  shift.breaks.push({ start: shift.start + 360000, end: shift.start + 420000 });
  assert.equal(summary(1500).distanceAwaySeconds, 660);
});
test('five continuous minutes produce one review, with no positions recorded', () => {
  const { shift, sample } = setup();
  for (let t = 0; t < 300000; t += 20000) sample(t);
  assert.equal(shift.distanceReviews, undefined);
  sample(300000);
  sample(320000);
  assert.deepEqual(shift.distanceReviews, [{ start: 0, end: 320000 }]);
});
test('uncertainty, return, stale laptop, reporting gap and break interrupt the timer', () => {
  for (const kind of ['accuracy','near','stale','gap','break']) {
    const { shift, sample } = setup();
    for (let t = 0; t <= 200000; t += 20000) sample(t);
    if (kind === 'accuracy') sample(220000, 30, 12);
    if (kind === 'near') sample(220000, 10);
    if (kind === 'stale') sample(220000, 30, 2, 46000);
    if (kind === 'break') shift.breaks.push({start: 210000, end: 230000});
    if (kind !== 'gap') sample(240000);
    for (let t = 260000; t <= 340000; t += 20000) sample(t);
    assert.equal(shift.distanceReviews, undefined, kind);
  }
});
