import test from 'node:test';
import assert from 'node:assert/strict';
import { at, dayOf } from '../src/utils/time.js';
import { summarize, changeStatus, recordScreenInactivity, recordScreenTracking } from '../src/services/attendance.js';
import { api } from '../src/routes/api.js';
import { openStore } from '../src/models/store.js';

const day = '2026-12-11';
const timestamp = time => at(day, time);
const row = (start, end, breaks = []) => ({ day, start: timestamp(start), end: timestamp(end), breaks });

test('agent registration requires a unique company email and manager approval before sign-in', async () => {
  const store = openStore(':memory:');
  const adminToken = 'a'.repeat(64);
  store.update(state => {
    state.users.push({ id: 'manager', role: 'manager' });
    state.sessions[adminToken] = { mfa:true, id: 'manager', expires: Date.now() + 60_000 };
  });
  async function post(route, input, token) {
    let result;
    await api({
      method: 'POST', headers: token ? { cookie: 'system1=' + token } : {},
      async *[Symbol.asyncIterator]() { yield JSON.stringify(input); }
    }, { setHeader() {}, writeHead: () => ({ end(value) { result = JSON.parse(value); } }) },
    new URL('http://localhost/api/' + route), store);
    return result;
  }
  const info = { name: 'Test Agent', city: 'Mumbai', password: 'test-password' };
  await assert.rejects(post('register', { ...info, id: 'agent@sportsforlife.in.example.com' }), { status: 400 });
  await assert.rejects(post('agents', { ...info, id: 'agent@example.com' }, adminToken), { status: 400 });
  const account = await post('register', { ...info, id: ' Test.Agent@SportsForLife.In ' });
  assert.equal(account.id, 'test.agent@sportsforlife.in');
  await assert.rejects(post('register', { ...info, id: account.id }), { status: 409 });
  const signIn = { id: 'TEST.AGENT@SPORTSFORLIFE.IN', password: info.password };
  await assert.rejects(post('sign-in', signIn), { status: 403 });
  await post('approve-agent', { id: account.id }, adminToken);
  assert.equal((await post('sign-in', signIn)).id, account.id);
});

test('screen inactivity deducts verified idle time and hands off to manual breaks without overlap', () => {
  const record = { day, start: timestamp('10:00'), breaks: [] };
  recordScreenInactivity(record, true, timestamp('13:00'));
  recordScreenInactivity(record, true, timestamp('13:01'));
  changeStatus(record, 'break-start', 'lunch', timestamp('13:02'));
  recordScreenInactivity(record, true, timestamp('13:03'));
  changeStatus(record, 'break-end', null, timestamp('13:12'));
  const summary = summarize(record, timestamp('13:12'));
  assert.equal(summary.breakMinutes, 10);
  assert.equal(summary.productiveMinutes, 180);
  assert.equal(summary.inactivitySeconds, 120);
  assert.equal(summary.inactivityActive, false);
  assert.equal(record.screenInactivity.length, 1);
});

test('a disconnected browser does not keep adding screen inactivity', () => {
  const record = { day, start: timestamp('10:00'), breaks: [] };
  recordScreenInactivity(record, true, timestamp('13:00'));
  recordScreenInactivity(record, true, timestamp('13:01'));
  const summary = summarize(record, timestamp('13:30'));
  assert.equal(summary.inactivitySeconds, 60);
  assert.equal(summary.inactivityActive, false);
  recordScreenInactivity(record, true, timestamp('13:30'));
  recordScreenInactivity(record, false, timestamp('13:31'));
  assert.equal(summarize(record, timestamp('13:31')).inactivitySeconds, 120);
});

test('screen inactivity does not use the break allowance', () => {
  const record = { ...row('10:00', '19:00'),
    screenInactivity: [{ start: timestamp('14:00'), end: timestamp('15:10') }] };
  const summary = summarize(record, record.end);
  assert.equal(summary.breakMinutes, 0);
  assert.equal(summary.inactivitySeconds, 4200);
  assert.equal(summary.productiveMinutes, 470);
  assert.equal(summary.breakLimitExceeded, false);
  assert.ok(!summary.flags.includes('Excess break time'));
});

test('closing the tracking tab excludes time until the next verified observation', () => {
  const record = { day, start: timestamp('10:00'), breaks: [] };
  recordScreenTracking(record, 'active', timestamp('12:00'), 'primary');
  recordScreenTracking(record, 'closed', timestamp('12:00'), 'duplicate');
  recordScreenTracking(record, 'closed', timestamp('12:01'), 'primary');
  recordScreenTracking(record, 'active', timestamp('12:11'), 'replacement');
  const summary = summarize(record, timestamp('12:12'));
  assert.equal(summary.productiveMinutes, 122);
  assert.equal(summary.untrackedSeconds, 600);
  assert.equal(summary.breakMinutes, 0);
  assert.deepEqual(summary.trackingGaps, [{ start: timestamp('12:01'), end: timestamp('12:11'), reason: 'closed' }]);
});

test('a reported screen lock counts as inactivity while the device sends no updates', () => {
  const record = { day, start: timestamp('10:00'), breaks: [] };
  recordScreenTracking(record, 'active', timestamp('12:00'), 'primary');
  recordScreenTracking(record, 'locked', timestamp('12:01'), 'primary');
  const sleeping = summarize(record, timestamp('12:15'));
  assert.equal(sleeping.inactivitySeconds, 840);
  assert.equal(sleeping.inactivityActive, true);
  assert.equal(sleeping.untrackedSeconds, 0);
  assert.equal(sleeping.breakMinutes, 0);
  recordScreenTracking(record, 'active', timestamp('12:16'), 'primary');
  assert.equal(summarize(record, timestamp('12:20')).inactivitySeconds, 900);
  assert.equal(summarize(record, timestamp('12:20')).inactivityActive, false);
});

test('explicit tab closure ends a screen lock and starts untracked time', () => {
  const record = { day, start: timestamp('10:00'), breaks: [] };
  recordScreenTracking(record, 'locked', timestamp('12:00'), 'primary');
  recordScreenTracking(record, 'closed', timestamp('12:10'), 'primary');
  const summary = summarize(record, timestamp('12:15'));
  assert.equal(summary.inactivitySeconds, 600);
  assert.equal(summary.untrackedSeconds, 300);
  assert.equal(summary.inactivityActive, false);
});

test('lost tracking updates exclude time without double-counting a manual break', () => {
  const record = { day, start: timestamp('10:00'), breaks: [] };
  recordScreenTracking(record, 'active', timestamp('12:00'), 'primary');
  changeStatus(record, 'break-start', 'lunch', timestamp('12:02'));
  changeStatus(record, 'break-end', null, timestamp('12:07'));
  recordScreenTracking(record, 'active', timestamp('12:10'), 'primary');
  const summary = summarize(record, timestamp('12:11'));
  assert.equal(summary.productiveMinutes, 121);
  assert.equal(summary.breakMinutes, 5);
  assert.equal(summary.untrackedSeconds, 300);
  assert.equal(summary.trackingGaps[0].reason, 'interrupted');
});

test('7 PM with exactly eight productive hours is compliant', () => {
  const record = row('10:00', '19:00', [
    { type: 'beforeLunch', start: timestamp('11:00'), end: timestamp('11:10') },
    { type: 'lunch', start: timestamp('13:00'), end: timestamp('13:40') },
    { type: 'afterLunch', start: timestamp('16:00'), end: timestamp('16:10') }
  ]);
  const summary = summarize(record, record.end);
  assert.equal(summary.productiveMinutes, 480);
  assert.equal(summary.breakMinutes, 60);
  assert.deepEqual(summary.flags, []);
});

test('eight productive hours before 7 PM still generates an early logout', () => {
  const record = row('10:00', '18:00');
  assert.deepEqual(summarize(record, record.end).flags, ['Early logout']);
});

test('logout after 7 PM with fewer than eight productive hours still generates an early logout', () => {
  const record = row('11:30', '19:15');
  assert.deepEqual(summarize(record, record.end).flags, [
    'Late login', 'Early logout', 'Productive hours below 8'
  ]);
});

test('a logout one millisecond before 7 PM is early', () => {
  const record = row('10:00', '19:00');
  record.end--;
  assert.deepEqual(summarize(record, record.end).flags, ['Early logout']);
});

test('attendance transitions reject duplicate breaks and logout during an open break', () => {
  const record = { day, breaks: [] };
  changeStatus(record, 'login', null, timestamp('10:00'));
  changeStatus(record, 'break-start', 'lunch', timestamp('13:00'));
  assert.throws(() => changeStatus(record, 'logout', null, timestamp('13:05')));
  changeStatus(record, 'break-end', null, timestamp('13:40'));
  assert.throws(() => changeStatus(record, 'break-start', 'lunch', timestamp('14:00')));
});

test('a missed logout is marked incomplete at midnight India time', () => {
  const start = timestamp('10:00');
  const cutoff = timestamp('23:59') + 60_000;
  assert.notEqual(dayOf(cutoff), day);
  const summary = summarize({ day, start, breaks: [] }, cutoff);
  assert.equal(summary.status, 'Incomplete');
  assert.ok(summary.flags.includes('Missed logout'));
});

test('only a past scheduled workday without a login is missed attendance', () => {
  const cutoff = timestamp('23:59') + 60_000;
  const scheduled = { day, breaks: [], disposition: 'working' };
  assert.equal(summarize(scheduled, cutoff - 1).status, 'Not started');
  assert.deepEqual(summarize(scheduled, cutoff).flags, ['Missed attendance']);
  assert.deepEqual(summarize({ day, breaks: [], reviews: [{ action: 'working' }] }, cutoff).flags,
    ['Missed attendance']);
  for (const disposition of [undefined, 'off', 'leave']) {
    assert.deepEqual(summarize({ ...scheduled, disposition }, cutoff).flags, []);
  }
  const excused = summarize({ ...scheduled, approvals: ['Missed attendance'] }, cutoff);
  assert.equal(excused.status, 'Excused');
  assert.deepEqual(excused.flags, []);
  assert.deepEqual(summarize({ ...scheduled, ...row('10:00', '19:00') }, cutoff).flags, []);
});

test('weekly roster schedules working days and preserves approved leave', async () => {
  const store = openStore(':memory:');
  const token = 'a'.repeat(64);
  const nextSunday = new Date(Date.now() + 7 * 86_400_000);
  nextSunday.setUTCDate(nextSunday.getUTCDate() - nextSunday.getUTCDay());
  const off = nextSunday.toISOString().slice(0, 10);
  const leave = dayOf(at(off, '00:00') + 86_400_000);
  store.update(state => {
    state.users.push({ id: 'manager', role: 'manager' }, { id: 'agent', role: 'agent' });
    state.sessions[token] = { mfa:true, id: 'manager', expires: Date.now() + 60_000 };
    state.records['agent/' + leave] = { id: 'agent', day: leave, breaks: [], disposition: 'leave' };
  });
  const req = {
    method: 'POST',
    headers: { cookie: 'system1=' + token },
    async *[Symbol.asyncIterator]() {
      yield JSON.stringify({ id: 'agent', day: off, action: 'roster-week', note: 'Published roster' });
    }
  };
  const res = { writeHead: () => ({ end() {} }) };
  await api(req, res, new URL('http://localhost/api/review'), store);
  const rows = Object.values(store.read().records);
  assert.equal(rows.length, 7);
  assert.equal(rows.find(row => row.day === off).disposition, 'off');
  assert.equal(rows.find(row => row.day === leave).disposition, 'leave');
  assert.equal(rows.filter(row => row.disposition === 'working').length, 5);
});

test('only a manager can decide an emergency logout and only approval excuses the short shift', async () => {
  const store = openStore(':memory:');
  const now = Date.now();
  const today = dayOf(now);
  const accounts = [
    { id: 'agent', role: 'agent', token: 'a'.repeat(64) },
    { id: 'second', role: 'agent', token: 'b'.repeat(64) },
    { id: 'manager', role: 'manager', token: 'c'.repeat(64) },
    { id: 'viewer', role: 'management', token: 'd'.repeat(64) }
  ];
  store.update(state => {
    for (const { id, role, token } of accounts) {
      state.users.push({ id, role });
      state.sessions[token] = { id, mfa:id==='manager', expires: now + 60_000 };
      if (role === 'agent') {
        state.records[id + '/' + today] = { id, day: today, start: now - 60_000, breaks: [] };
      }
    }
  });
  const request = async (account, route, payload) => {
    const req = {
      method: payload ? 'POST' : 'GET',
      headers: { cookie: 'system1=' + accounts.find(item => item.id === account).token },
      async *[Symbol.asyncIterator]() { yield JSON.stringify(payload); }
    };
    let result;
    const res = { writeHead: () => ({ end: value => { result = JSON.parse(value); } }) };
    await api(req, res, new URL('http://localhost/api/' + route), store, {
      from: 'attendance@example.com', to: 'admin@example.com'
    });
    return result;
  };
  const submit = { day: today, reason: 'Personal emergency' };
  await request('agent', 'emergency-logout', submit);
  await request('second', 'emergency-logout', submit);
  await assert.rejects(request('agent', 'emergency-logout', submit), { status: 409 });
  const notifications = Object.values(store.read().adminMail);
  assert.equal(notifications.length, 2);
  assert.ok(notifications.every(item => item.subject.includes('Emergency logout request')));
  assert.ok(notifications.every(item => !item.text.includes(submit.reason)));
  const decision = { day: today, id: 'agent', decision: 'approved' };
  await assert.rejects(request('viewer', 'decide-emergency-logout', decision), { status: 403 });
  assert.equal((await request('manager', 'dashboard')).emergencyLogoutRequests.length, 2);
  assert.equal((await request('viewer', 'dashboard')).rows[0].emergencyLogout, undefined);
  await request('manager', 'decide-emergency-logout', decision);
  await assert.rejects(request('manager', 'decide-emergency-logout', decision), { status: 409 });
  await request('manager', 'decide-emergency-logout', { ...decision, id: 'second', decision: 'declined' });
  const logout = { action: 'logout', location: { latitude: 19, longitude: 72, accuracy: 50 } };
  await request('agent', 'attendance', logout);
  await request('second', 'attendance', logout);
  const approved = (await request('agent', 'dashboard')).current;
  const declined = (await request('second', 'dashboard')).current;
  assert.equal(approved.emergencyLogout.status, 'approved');
  assert.equal(approved.status, 'Logged out');
  assert.ok(approved.productiveMinutes < 480);
  assert.ok(!approved.flags.includes('Early logout'));
  assert.ok(!approved.flags.includes('Productive hours below 8'));
  assert.equal(declined.emergencyLogout.status, 'declined');
  assert.ok(declined.flags.includes('Early logout'));
  assert.ok(declined.flags.includes('Productive hours below 8'));
});

test('a manager-approved correction preserves the recorded attendance', async t => {
  const today = '2026-12-14';
  const now = at(today, '20:00');
  t.mock.method(Date, 'now', () => now);
  const store = openStore(':memory:');
  const agentToken = 'a'.repeat(64);
  const managerToken = 'b'.repeat(64);
  const original = { id: 'agent', ...row('10:20', '19:00'), day: today,
    start: at(today, '10:20'), end: at(today, '19:00') };
  store.update(state => {
    state.users.push({ id: 'agent', role: 'agent' }, { id: 'manager', role: 'manager' });
    state.sessions[agentToken] = { id: 'agent', expires: now + 60_000 };
    state.sessions[managerToken] = { mfa:true, id: 'manager', expires: now + 60_000 };
    state.records['agent/' + today] = original;
  });
  const post = (token, route, input) => api({
    method: 'POST', headers: { cookie: 'system1=' + token },
    async *[Symbol.asyncIterator]() { yield JSON.stringify(input); }
  }, { writeHead: () => ({ end() {} }) }, new URL('http://localhost/api/' + route), store);
  const read = () => store.read().records['agent/' + today];
  await post(agentToken, 'request-correction', {
    day: today, start: '10:00', end: '19:00', breaks: [], reason: 'Incorrect login time'
  });
  assert.equal(read().start, original.start);
  const decision = { id: 'agent', day: today, decision: 'approved' };
  await assert.rejects(post(agentToken, 'decide-correction', decision), { status: 403 });
  await post(managerToken, 'decide-correction', decision);
  const updated = read();
  assert.equal(updated.start, at(today, '10:00'));
  assert.equal(updated.original.start, original.start);
  assert.equal(updated.correctionRequest.status, 'approved');
  await assert.rejects(post(managerToken, 'decide-correction', decision), { status: 409 });
});
