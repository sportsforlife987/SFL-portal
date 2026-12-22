import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { api } from '../src/routes/api.js';
import { credentials, openStore } from '../src/models/store.js';
import { at } from '../src/utils/time.js';

test('portal workflow from registration through shift, tracking, approval, correction, and reports', async t => {
  const day = '2026-12-14';
  const password = 'fixture-password-only';
  const agent = 'workflow.agent@sportsforlife.in';
  const managerEmail = 'roopesh.kumar@sportsforlife.in';
  const agentLocation = { latitude: 19, longitude: 72, accuracy: 30 };
  const store = openStore(':memory:');
  let now = at(day, '10:00');
  t.mock.method(Date, 'now', () => now);
  store.update(data => data.users.push(
    { id: 'manager', name: 'Fixture manager', role: 'manager', ...credentials(password) },
    { id: 'management', name: 'Fixture reporting user', role: 'management', ...credentials(password) }
  ));
  const server = createServer(async (req, res) => {
    try {
      await api(req, res, new URL(req.url, 'http://localhost'), store,
        { provider: 'gmail', to: 'admin@example.com', from: 'portal@example.com' }, undefined, { managerEmail, shiftDistanceEnabled: true });
    } catch (error) {
      res.writeHead(error.status ?? 500).end(error.message);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port + '/api/';
  async function call(path, body, cookie, expected = 200) {
    const response = await fetch(base + path, {
      ...(body && { method: 'POST', body: JSON.stringify(body) }),
      headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) }
    });
    const text = await response.text();
    assert.equal(response.status, expected, path + ': ' + text);
    return { data: response.ok ? JSON.parse(text) : text, cookie: response.headers.get('set-cookie')?.split(';')[0] };
  }
  const signIn = (id, expected) => call('sign-in', { id, password }, undefined, expected);

  await call('dashboard', undefined, undefined, 401);
  await call('register', { id: managerEmail, name: 'Fixture agent', city: 'Mumbai', password }, undefined, 409);
  await call('register', { id: agent, name: 'Fixture agent', city: 'Mumbai', password });
  await signIn(agent, 403);
  await call('sign-in', { id: managerEmail, password: 'wrong-password' }, undefined, 401);
  const { data: managerAccount, cookie: manager } = await signIn(managerEmail.toUpperCase());
  assert.ok(manager);
  assert.equal(managerAccount.challenge, undefined);
  assert.equal(managerAccount.recoveryCodes, undefined);
  // Existing authenticator enrollment must not require a code after the update.
  store.update(data => Object.assign(data.users.find(user => user.id === 'manager'), {
    factorSecret: 'legacy-enrollment', factorBlock: now + 900000
  }));
  const returningManager = await signIn(managerEmail);
  assert.ok(returningManager.cookie);
  assert.equal(returningManager.data.challenge, undefined);
  assert.equal(managerAccount.role, 'manager');
  assert.equal((await call('dashboard', undefined, manager)).data.pendingAgents[0].id, agent);
  await call('approve-agent', { id: agent }, manager);
  let { cookie } = await signIn(agent);
  let { cookie: management } = await signIn('management');
  const beforeTest = store.read().records;
  const pilot = { day, test: true, location: { ...agentLocation, accuracy: 3 } };
  const initial = now;
  store.update(data => { data.registrationVerifier = credentials('fixture-setup'); });
  const register = { action: 'register', consent: 'yes' };
  const pair = (id, pin = 'old-code') => ({ action: 'pair', automatic: true, id, pin });
  const managerPair = await call('register-device', register, manager);
  const laptop = action => call('device-distance', { ...pilot, action, at: now }, manager + '; ' + managerPair.cookie);
  await call('phone-distance', pair(agent), undefined, 401);
  await call('phone-distance', pair(managerEmail, 'wrong-code'), undefined, 401);
  const paired = await call('phone-distance', pair(managerEmail,managerPair.data.code));
  await laptop('start');
  for (let seconds = 0; seconds <= 300; seconds += 20) {
    now = initial + seconds * 1000;
    if (seconds) await laptop('update');
    await call('phone-distance', { secret: paired.data.secret, at: now,
      location: { ...pilot.location, latitude: 19.001 } });
  }
  now += 1000;
  const readingTest = await laptop('update');
  assert.equal(readingTest.data.seconds, 300);
  assert.match(readingTest.data.status, /Time away/);
  assert.deepEqual(store.read().records, beforeTest);
  now = initial + 1800000;
  assert.equal((await call('phone-distance', { secret: paired.data.secret, action: 'status' })).data.active, false);
  now = initial;
  await call('approve-agent', { id: agent }, management, 403);
  await call('acknowledge', {}, cookie);
  await call('work-mode', { day, mode: 'home' }, cookie);
  await call('attendance', { action: 'login', location: agentLocation }, cookie);
  const startPair = { action: 'start', day, location: agentLocation, at: now };
  await call('device-distance', startPair, manager, 404);
  await call('device-distance', startPair, cookie, 403);
  await call('register-device', { ...register, consent: 'no' }, cookie, 400);
  const binding = await call('register-device', register, cookie);
  const browserSession = cookie + '; ' + binding.cookie;
  const checkPair = 'pair-status?request=' + binding.data.requestId;
  assert.equal((await call(checkPair, undefined, browserSession)).data.waiting, true);
  await call('phone-distance', pair(agent, 'Fixture-setup'), undefined, 401);
  const { data: { secret } } = await call('phone-distance', pair(agent.toUpperCase(),binding.data.code));
  assert.equal((await call(checkPair, undefined, browserSession)).data.paired, true);
  assert.equal((await call(checkPair, undefined, cookie)).data.paired, false);
  await call('phone-distance', pair(agent), undefined, 401);
  await call('device-distance', startPair, cookie, 403);
  cookie += '; ' + binding.cookie;
  await call('device-distance', startPair, cookie);
  const unused = await call('register-device', register, management);
  await call('revoke-device',{id:'management'},cookie,403);
  await call('revoke-device',{id:'management'},manager);
  management = (await signIn('management')).cookie;
  await call('phone-distance', pair('management',unused.data.code), undefined, 401);
  await call('register-device', register, cookie, 409);
  assert.equal((await call('phone-distance', { action: 'status', secret })).data.active, true);
  const reading = { secret, at: now, location: agentLocation, battery: 63 };
  await call('phone-distance', reading);
  assert.equal((await call('dashboard', undefined, manager)).data.liveAgents[0].health.battery, 63);
  assert.equal((await call('dashboard', undefined, cookie)).data.health.connection, 'Connected');
  await call('phone-distance', reading, undefined, 400);
  await call('device-distance', { action: 'stop' }, cookie);
  assert.equal((await call('phone-distance', reading)).data.active, false);
  await call('revoke-device',{id:agent},manager);
  await call('dashboard',undefined,cookie,401);
  cookie=(await signIn(agent)).cookie+'; '+binding.cookie;
  const replacementDevice = await call('register-device', register, cookie);
  await call('phone-distance', pair(agent), undefined, 401);
  const newPhone = await call('phone-distance', pair(replacementDevice.data.id, replacementDevice.data.code));
  const phoneStatus = async () => (await call('phone-distance', { action: 'status', secret: newPhone.data.secret })).data.active;
  await call('phone-distance', reading, undefined, 401);
  const live = (await call('dashboard?from=2026-11-01&to=2026-11-30', undefined, manager)).data;
  assert.ok(live.security.events.some(event=>event.action==='revoke-device' && event.target===agent));
  assert.equal((await call('dashboard',undefined,cookie)).data.security,undefined);
  assert.deepEqual(live.liveAgents, [
    { id: agent, name: 'Fixture agent', city: 'Mumbai', status: 'Working', workMode: 'home', start: now, timing: ['Repeated pairing attempts'], productiveMinutes: 0, distanceAwaySeconds: 0,
      health: {connection:'Connecting', gps:'No fresh fix', battery:null} }
  ]);
  assert.deepEqual((await call('dashboard', undefined, cookie)).data.liveAgents, []);
  await call('late-reason', { day, reason: 'On time' }, cookie, 409);
  const pulse = { day, kind: 'held', id: '98765432-1234-1234-1234-123456789abc' };
  const alerts = () => Object.values(store.read().adminMail).filter(mail => mail.subject.includes('Portal activity'));
  await call('activity-pattern', { ...pulse, kind: 'unknown' }, cookie, 400);
  await call('activity-pattern', pulse, cookie);
  now += 60_000;
  const started = now;
  for (let i = 0; i < 30; i++) {
    await call('activity-pattern', { ...pulse, start: 0, key: 'ignored' }, cookie);
    now += 30_000;
  }
  assert.equal(alerts().length, 0);
  const before = (await call('dashboard', undefined, cookie)).data.current;
  await call('activity-pattern', pulse, cookie);
  await call('activity-pattern', pulse, cookie);
  assert.equal(alerts().length, 1);
  assert.equal(alerts()[0].adminNotice, true);
  const after = (await call('dashboard', undefined, cookie)).data.current;
  assert.equal(after.productiveMinutes, before.productiveMinutes);
  assert.equal(after.inactivitySeconds, before.inactivitySeconds);
  assert.deepEqual(after.flags, before.flags);
  assert.deepEqual(after.activityReviews, [{ kind: 'held', start: started, flaggedAt: now }]);
  assert.equal(after.patternSession, undefined);
  const explanation = { day, flaggedAt: now, reason: 'Accessibility device in use' };
  await call('explain-activity', explanation, manager, 404);
  await call('explain-activity', explanation, cookie);
  await call('explain-activity', explanation, cookie, 409);
  assert.equal((await call('dashboard', undefined, manager)).data.liveAgents[0].activityReviews[0].explanation, explanation.reason);
  assert.equal((await call('dashboard', undefined, management)).data.rows[0].activityReviews, undefined);

  const away = { day, kind:'distance', flaggedAt:started, reason:'Team meeting' };
  store.update(data => { data.records[agent+'/'+day].distanceReviews = [{start:started,end:started+300000}]; });
  await call('explain-activity',away,manager,404);
  await call('explain-activity',away,cookie);
  await call('explain-activity',away,cookie,409);
  assert.equal((await call('dashboard',undefined,manager)).data.liveAgents[0].distanceReviews[0].explanation,away.reason);
  assert.equal((await call('dashboard',undefined,management)).data.rows[0].distanceReviews[0].explanation,undefined);
  store.update(data => { delete data.records[agent+'/'+day].distanceReviews; });
  now = at(day, '11:00');
  await call('device-distance', { ...startPair, at: now }, cookie);
  assert.equal(await phoneStatus(), true);
  await call('attendance', { action: 'break-start', type: 'beforeLunch' }, cookie);
  assert.equal(await phoneStatus(), false);
  await call('activity-pattern', pulse, cookie, 409);
  assert.equal((await call('dashboard', undefined, manager)).data.liveAgents[0].status, 'On break');
  now = at(day, '11:10');
  await call('attendance', { action: 'break-end' }, cookie);
  await call('device-distance', { ...startPair, at: now }, cookie);
  assert.equal(await phoneStatus(), true);
  const tabId = '12345678-1234-1234-1234-123456789abc';
  const tracking = state => call('screen-inactivity', { day, state, tabId }, cookie);
  await tracking('active');
  now = at(day, '11:11');
  await tracking('idle');
  assert.equal((await call('dashboard', undefined, manager)).data.liveAgents[0].status, 'Screen inactivity');
  now = at(day, '11:12');
  await tracking('active');
  await tracking('closed');
  now = at(day, '11:22');
  const resumed = (await tracking('active')).data;
  assert.equal(resumed.inactivitySeconds, 60);
  assert.equal(resumed.untrackedSeconds, 600);
  assert.equal(resumed.breakMinutes, 10);

  now = at(day, '16:00');
  await call('emergency-logout', { day, reason: 'Fixture emergency' }, cookie);
  assert.equal((await call('dashboard', undefined, manager)).data.emergencyLogoutRequests.length, 1);
  await call('decide-emergency-logout', { id: agent, day, decision: 'approved' }, manager);
  await call('device-distance', { ...startPair, at: now }, cookie);
  assert.equal(await phoneStatus(), true);
  await call('attendance', { action: 'logout', location: agentLocation }, cookie);
  assert.equal(await phoneStatus(), false);
  const sameBrowser = (await signIn(agent)).cookie + '; ' + binding.cookie;
  assert.equal((await call('dashboard', undefined, sameBrowser)).data.devices.here, true);
  assert.equal((await call('dashboard', undefined, manager)).data.liveAgents[0].status, 'Logged out');
  now = at(day, '16:15');
  await call('request-correction', {
    day, start: '10:00', end: '16:05', reason: 'Fixture correction',
    breaks: [{ type: 'beforeLunch', start: '11:00', end: '11:10' }]
  }, cookie);
  await call('decide-correction', { id: agent, day, decision: 'approved' }, manager);
  const report = (await call('dashboard?from=' + day + '&to=' + day, undefined, management)).data.rows;
  assert.equal(report.length, 1);
  assert.equal(report[0].end, at(day, '16:05'));
  assert.equal(report[0].original.end, at(day, '16:00'));
  assert.equal(report[0].emergencyLogoutStatus, 'approved');
  assert.ok(!report[0].flags.includes('Early logout'));
  assert.equal(report[0].emergencyLogout, undefined);
  assert.equal(report[0].correctionRequest, undefined);

  const agents = Array.from({ length: 12 }, (_, index) => ({
    id: `concurrency.agent${index + 1}@sportsforlife.in`,
    name: `Concurrency agent ${index + 1}`,
    city: 'Mumbai',
    password
  }));
  await Promise.all(agents.map(account => call('register', account)));
  await Promise.all(agents.map(({ id }) => call('approve-agent', { id }, manager)));
  const signIns = await Promise.all(agents.map(({ id }) => signIn(id)));
  const cookies = signIns.map(session => session.cookie);
  await call('explain-activity', explanation, cookies[0], 409);
  assert.ok(cookies.every(Boolean));
  assert.equal(new Set(cookies).size, agents.length);

  await Promise.all(cookies.map(async session => {
    await call('acknowledge', {}, session);
    await call('work-mode', { day, mode: session === cookies[0] ? 'office' : 'home' }, session);
  }));
  const { officeSite } = live;
  const point = { latitude: officeSite.latitude + 0.00045, longitude: officeSite.longitude, accuracy: 12 };
  await Promise.all(cookies.map(session => call('attendance', {
    action: 'login', location: session === cookies[0] ? point : agentLocation
  }, session)));
  const afterCheckIn = (await call('dashboard', undefined, manager)).data.liveAgents;
  assert.ok(afterCheckIn.find(row => row.id === agents[0].id).timing.includes('Late login'));
  await call('late-reason', { day, reason: '   ' }, cookies[0], 400);
  await call('late-reason', { day, reason: 'Train delay' }, cookies[0]);
  await call('late-reason', { day, reason: 'Duplicate' }, cookies[0], 409);
  assert.equal((await call('dashboard', undefined, manager)).data.liveAgents
    .find(row => row.id === agents[0].id).lateReason, 'Train delay');
  assert.equal(officeSite.name, 'Rustomjee Central Park');
  assert.equal(officeSite.radiusMetres, 100);
  assert.deepEqual(afterCheckIn.find(entry => entry.id === agents[0].id).loginLocation,
    { ...point, officeDistance: 50, withinOfficeRadius: true });
  const workingIds = afterCheckIn.filter(entry => entry.status === 'Working').map(entry => entry.id);
  assert.deepEqual(workingIds.sort(), agents.map(({ id }) => id).sort());

  await Promise.all(cookies.map(session => call('attendance', { action: 'break-start', type: 'beforeLunch' }, session)));
  const afterBreak = (await call('dashboard', undefined, manager)).data.liveAgents;
  const onBreakIds = afterBreak.filter(entry => entry.status === 'On break').map(entry => entry.id);
  assert.deepEqual(onBreakIds.sort(), agents.map(({ id }) => id).sort());
  await call('attendance', { action: 'break-end' }, cookies[0]);
  const logout = await call('attendance', { action: 'logout', location: agentLocation }, cookies[0]);
  assert.match(logout.data.warning, /could not be verified/);
  const ended = (await call('dashboard', undefined, manager)).data.liveAgents.find(row => row.id === agents[0].id);
  assert.equal(ended.logoutLocation.withinOfficeRadius, false);
  assert.ok(ended.timing.includes('Early logout'));
  assert.ok(Object.values(store.read().adminMail).some(mail => mail.to === agents[0].id && mail.subject.includes('logout location')));
  const device = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  for (let n = 0; n < 2; n++) await call('sign-in', { id: agents[0].id, password, device });
  const notices = Object.values(store.read().adminMail);
  const reasons = notices.filter(mail => mail.subject.includes('Late login reason'));
  assert.equal(reasons.length, 1);
  assert.match(reasons[0].text, /Reason: Train delay/);
  const teamMail = notices.filter(mail => agents.some(agent => mail.text.includes('(' + agent.id + ')')));
  const starts = teamMail.filter(mail => mail.subject.includes('Break started'));
  assert.equal(starts.length, agents.length);
  assert.ok(starts.every(mail => mail.adminNotice && mail.text.includes('Before lunch')));
  const ends = teamMail.filter(mail => mail.subject.includes('Break ended'));
  assert.equal(ends.length, 1);
  assert.match(ends[0].text, /Duration: .*s/);
  const summary = teamMail.find(mail => mail.subject.includes('daily summary'));
  assert.match(summary.text, /Late login reason: Train delay/);
  assert.match(summary.text, /Screen inactivity: Not tracked/);
  assert.equal(notices.filter(mail => mail.subject.includes('Multiple active sign-ins')).length, 1);
  assert.equal(notices.filter(mail => mail.subject.includes('New browser or device')).length, 1);
  const target = { id: agents[0].id };
  await call('remove-agent', target, management, 403);
  await call('remove-agent', target, cookies[0], 403);
  await call('remove-agent', { id: 'manager' }, manager, 404);
  await call('remove-agent', target, manager);
  await call('dashboard', undefined, cookies[0], 401);
  await signIn(target.id, 401);
  const overview = (await call('dashboard', undefined, manager)).data;
  assert.ok(!overview.liveAgents.some(entry => entry.id === target.id));
  assert.ok(overview.formerAgents.some(entry => entry.id === target.id));
  assert.ok(overview.rows.some(entry => entry.id === target.id));
  const replacement = { ...agents[0], id: ' ' + target.id.toUpperCase() + ' ', password: 'new-fixture-password' };
  await call('register', replacement);
  await call('register', replacement, undefined, 409);
  await call('agents', replacement, manager, 409);
  await signIn(target.id, 401);
  const login = { id: target.id, password: replacement.password };
  await call('sign-in', login, undefined, 403);
  await call('approve-agent', target, manager);
  const fresh = await call('sign-in', login);
  await call('dashboard', undefined, cookies[0], 401);
  const dashboard = (await call('dashboard', undefined, fresh.cookie)).data;
  assert.deepEqual(dashboard.rows, []);
  assert.equal(dashboard.current.status, 'Not started');
  assert.equal(dashboard.user.acknowledgedAt, undefined);
  await call('acknowledge', {}, fresh.cookie);
  await call('work-mode', { day, mode: 'home' }, fresh.cookie);
  await call('remove-agent', target, manager);
  await call('agents', agents[0], manager);
  await call('agents', agents[0], manager, 409);
  await call('dashboard', undefined, fresh.cookie, 401);
  const recreated = await signIn(target.id);
  assert.deepEqual((await call('dashboard', undefined, recreated.cookie)).data.rows, []);
  const history = (await call('dashboard', undefined, manager)).data;
  const archived = history.formerAgents.filter(item => item.id.startsWith(target.id + '#former-'));
  assert.equal(archived.length, 2);
  assert.ok(history.rows.some(row => row.id === archived[0].id && row.end && row.lateReason === 'Train delay'));
  assert.ok(history.rows.some(row => row.id === archived[1].id && row.workMode === 'home'));
});
