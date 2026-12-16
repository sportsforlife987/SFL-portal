import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize } from '../src/services/attendance.js';
import { at } from '../src/utils/time.js';
import { shiftProgress, workCountdown } from '../../frontend/src/shift-progress.js';

const day = '2026-12-16';
const t = time => at(day, time);
const snapshot = (time, fields = {}) => summarize({ day, start: t('10:00'), breaks: [], ...fields },
  t(time), { includeProgress: true });

test('logout requires both conditions and remains unset before login', () => {
  assert.equal(snapshot('09:00', {start: undefined}).shiftProgress.expected, null);
  assert.equal(snapshot('18:20').shiftProgress.expected, t('19:00'));
  assert.equal(snapshot('18:20').shiftProgress.ready, false);
  assert.equal(snapshot('19:00').shiftProgress.ready, true);
  assert.match(shiftProgress(snapshot('19:00')), /Ready now/);
  assert.equal(workCountdown(snapshot('11:00'), 1000), '6h 59m 59s');
});

test('active breaks pause work and push the estimate forward with overrun', () => {
  const fields = {start: t('10:30'), breaks: [{type:'lunch', start:t('13:00')}]};
  const row = snapshot('14:05', fields);
  assert.equal(row.shiftProgress.allowanceMs, -300000);
  assert.equal(row.shiftProgress.expected, t('19:35'));
  assert.equal(snapshot('14:06', fields).shiftProgress.expected, t('19:36'));
  assert.equal(workCountdown(row, 4000), workCountdown(row, 0));
  assert.match(shiftProgress(row), /Over break limit/);
  assert.match(shiftProgress(row), /Late login/);
});

test('break overlap counts once and logged out progress stays fixed', () => {
  const fields = { start:t('10:30'), breaks:[{type:'lunch',start:t('13:00'),end:t('13:40')}],
    screenInactivity:[{start:t('12:50'),end:t('13:05')}],
    screenTracking:{lastSeen:t('19:00'),gaps:[{start:t('16:00'),end:t('16:05')}]} };
  const row = snapshot('19:00', fields);
  assert.equal(row.shiftProgress.expected, t('19:25'));
  assert.equal(row.shiftProgress.remainingMs, 25 * 60000);
  assert.equal(shiftProgress(row).match(/<rect /g).length, 4);
  fields.end = t('19:00');
  assert.deepEqual(snapshot('21:00', fields).shiftProgress, snapshot('19:00', fields).shiftProgress);
  assert.match(shiftProgress(snapshot('21:00', fields)), /Short shift/);
});
