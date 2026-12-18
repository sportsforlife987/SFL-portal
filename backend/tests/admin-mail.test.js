import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { api } from '../src/routes/api.js';
import { credentials, openStore } from '../src/models/store.js';
import { localMailConfig, checkActiveShifts, deliverAdminMail, enqueueAgentNotification, enqueueBreakLimitAlert, enqueueShiftLogin, enqueueWeeklyAttendance, mailConfig } from '../src/services/admin-mail.js';
import { summarize } from '../src/services/attendance.js';
import { enqueueDailyAttendance, enqueueShiftLogout } from '../src/services/admin-mail.js';
import { officeSite } from '../src/services/location-labels.js';
import { at } from '../src/utils/time.js';
import { officeNetworkCheck } from '../src/services/office-network.js';

const config = { to: 'admin@example.com', from: 'attendance@example.com', apiKey: 'test-key' };
const agent = { id: 'agent', name: 'Example Agent', city: 'Mumbai', role: 'agent' };
const password = 'test-password';
const day = '2026-12-11';

test('logout summary separates breaks, inactivity and tracking gaps without double counting', () => {
  const data = {};
  const time = value => at(day, value);
  enqueueShiftLogout(data, config, agent, {
    day, start: time('10:00'), end: time('19:00'),
    breaks: [{ type: 'lunch', start: time('13:00'), end: time('13:30') }],
    screenInactivity: [{ start: time('12:50'), end: time('13:05') }],
    screenTracking: { lastSeen: time('19:00'), gaps: [{ start: time('14:00'), end: time('14:05') }] }
  });
  const [mail] = Object.values(data.adminMail);
  assert.equal(mail.to, config.to);
  assert.match(mail.text, /Total shift time: 9h 0m 0s/);
  assert.match(mail.text, /Lunch: 0h 30m 0s/);
  assert.match(mail.text, /Screen inactivity: 0h 10m 0s/);
  assert.match(mail.text, /Tracking gaps: 0h 5m 0s/);
  assert.match(mail.text, /Productive time: 8h 15m/);
});

test('office network checks use only trusted IP evidence and flag known VPN ranges', () => {
  const check = officeNetworkCheck({
    ATTENDANCE_OFFICE_NETWORKS: '203.0.113.0/25,2001:db8:1234::/48',
    ATTENDANCE_VPN_NETWORKS: '203.0.113.20,198.51.100.0/24',
    ATTENDANCE_TRUSTED_PROXIES: '127.0.0.1'
  });
  const request = (remoteAddress, forwarded) => check({
    socket: { remoteAddress }, headers: { 'x-real-ip': forwarded }
  });
  assert.equal(request('127.0.0.1'), 'unverified');
  assert.equal(request('198.51.100.5', '203.0.113.10'), 'needs-review');
  assert.equal(request('203.0.113.20'), 'needs-review');
  assert.equal(request('::ffff:203.0.113.10'), 'office-verified');
  assert.equal(request('2001:db8:1234::10'), 'office-verified');
  assert.equal(request('127.0.0.1', '203.0.113.10'), 'office-verified');
  assert.equal(request('127.0.0.1', '203.0.113.10, 198.51.100.5'), 'unverified');
  assert.throws(() => officeNetworkCheck({ ATTENDANCE_TRUSTED_PROXIES: '10.0.0.0/24' }));
});

test('weekly mail covers the seven completed IST days and only queues once for the admin', async () => {
  const store = openStore(':memory:');
  const sunday = '2026-12-13';
  store.update(data => {
    data.users.push(agent, { ...agent, id: 'pending', name: 'Pending agent', registeredAt: 1 });
    for (const day of ['2026-12-05', '2026-12-06', '2026-12-12', sunday]) {
      data.records[agent.id + '/' + day] = { id: agent.id, day, breaks: [],
        ...(day === '2026-12-12' ? { disposition: 'working' } : { start: at(day, '10:00'), end: at(day, '19:00') }) };
    }
  });
  await enqueueWeeklyAttendance(store, config, at(sunday, '08:59') + 59_999);
  assert.equal(store.read().adminMail, undefined);
  await enqueueWeeklyAttendance(store, config, at(sunday, '09:00'));
  await enqueueWeeklyAttendance(store, config, at('2026-12-14', '09:00'));
  const [message, ...duplicates] = Object.values(store.read().adminMail);
  assert.deepEqual(duplicates, []);
  assert.equal(message.to, config.to);
  assert.match(message.subject, /2026-12-06 to 2026-12-12/);
  assert.match(message.text, /Completed shifts: 1 \| Productive time: 9h 0m \| Missed attendance: 1/);
  assert.doesNotMatch(message.text, /Pending agent/);

  await deliverAdminMail(store, config, async () => new Response(null, { status: 200 }), at(sunday, '09:00'));
  await enqueueWeeklyAttendance(store, config, at('2026-12-14', '09:00'));
  assert.deepEqual(store.read().adminMail, {});
  await enqueueWeeklyAttendance(store, config, at('2026-12-21', '09:00'));
  assert.match(Object.values(store.read().adminMail)[0].subject, /2026-12-13 to 2026-12-19/);
});

test('Gmail sends admin alerts and approved company agent notices from one mailbox', async () => {
  const gmail = mailConfig({
    ATTENDANCE_MAIL_PROVIDER: 'gmail',
    ATTENDANCE_ADMIN_EMAIL: 'manager@example.com',
    ATTENDANCE_ADMIN_COPY: 'copy@example.com',
    ATTENDANCE_MAIL_FROM: 'attendance@sportsforlife.in',
    GMAIL_CLIENT_ID: 'test-id', GMAIL_CLIENT_SECRET: 'test-secret', GMAIL_REFRESH_TOKEN: 'test-refresh'
  });
  const store = openStore(':memory:');
  const now = at(day, '10:00');
  const approved = { ...agent, id: 'agent@sportsforlife.in', registeredAt: now, approvedAt: now };
  const pending = { ...agent, id: 'pending@sportsforlife.in', registeredAt: now };
  store.update(data => {
    data.users.push(approved, pending);
    enqueueShiftLogin(data, gmail, approved, { day, start: now });
    enqueueAgentNotification(data, gmail, approved.id, now, 'Registration approved', ['Your account is ready.']);
    enqueueAgentNotification(data, gmail, pending.id, now, 'Registration approved', ['Your account is ready.']);
    enqueueAgentNotification(data, gmail, 'agent@example.com', now, 'Registration approved', ['Your account is ready.']);
  });
  assert.equal(Object.keys(store.read().adminMail).length, 2);
  let tokenRequests = 0;
  const recipients = [];
  const send = async (url, options) => {
    if (url === 'https://oauth2.googleapis.com/token') {
      tokenRequests++;
      assert.equal(options.body.get('grant_type'), 'refresh_token');
      assert.equal(options.body.get('refresh_token'), 'test-refresh');
      return Response.json({ access_token: 'test-access', expires_in: 3600 });
    }
    assert.equal(url, 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send');
    assert.equal(options.headers.Authorization, 'Bearer test-access');
    const mime = Buffer.from(JSON.parse(options.body).raw, 'base64url').toString();
    assert.match(mime, /^From: attendance@sportsforlife\.in\r\n/u);
    assert.match(mime, /Content-Transfer-Encoding: base64/u);
    if (mime.includes('To: manager@example.com')) assert.match(mime, /^Cc: copy@example\.com\r?$/m);
    else assert.doesNotMatch(mime, /^Cc:/m);
    recipients.push(/^To: ([^\r\n]+)/m.exec(mime)[1]);
    return Response.json({ id: 'test-message' });
  };
  await deliverAdminMail(store, gmail, send, now);
  await deliverAdminMail(store, gmail, send, now);
  assert.equal(tokenRequests, 1);
  assert.deepEqual(recipients, ['manager@example.com', approved.id]);
  assert.deepEqual(store.read().adminMail, {});
});

test('admin mail covers on-time and late shift starts using the same recipient', async () => {
  const store = openStore(':memory:');
  for (const time of ['10:10', '10:11']) {
    const start = at(day, time);
    store.update(data => enqueueShiftLogin(data, config, agent, { day, start }));
    await deliverAdminMail(store, config, async (_, options) => {
      const message = JSON.parse(options.body);
      assert.deepEqual(message.to, [config.to]);
      assert.equal(message.cc, undefined);
      assert.equal(message.bcc, undefined);
      assert.match(message.text, time === '10:10' ? /Status: On time/ : /Status: Late for shift/);
      return new Response(null, { status: 200 });
    }, start);
    assert.deepEqual(store.read().adminMail, {});
  }
});

test('a failed submission retries with the same provider idempotency key', async () => {
  const store = openStore(':memory:');
  const start = at(day, '10:10');
  store.update(data => enqueueShiftLogin(data, config, agent, { day, start }));
  let previousKey;
  await deliverAdminMail(store, config, async (_, options) => {
    previousKey = options.headers['Idempotency-Key'];
    return new Response(null, { status: 503 });
  }, start);
  assert.ok(store.read().adminMail[previousKey]);
  await deliverAdminMail(store, config, async (_, options) => {
    assert.equal(options.headers['Idempotency-Key'], previousKey);
    return new Response(null, { status: 200 });
  }, start + 60_000);
  assert.deepEqual(store.read().adminMail, {});
});

test('shift actions respect work mode and only successful logins and logouts queue mail', async () => {
  const store = openStore(':memory:');
  store.update(data => {
    data.users.push({ ...agent, ...credentials(password) }, { ...agent, id: 'office-agent', ...credentials(password) });
  });
  const server = createServer(async (req, res) => {
    try {
      await api(req, res, new URL(req.url, 'http://localhost'), store, config, () => 'needs-review');
    } catch (error) {
      res.writeHead(error.status ?? 500).end(error.message);
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const post = (path, payload, cookie) => fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(cookie && { cookie }) },
      body: JSON.stringify(payload)
    });
    const login = await post('sign-in', { id: agent.id, password });
    assert.ok(login.ok);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    assert.equal(store.read().adminMail, undefined);
    const location = { latitude: 19, longitude: 72, accuracy: 50 };
    assert.equal((await post('attendance', { action: 'login' }, cookie)).status, 400);
    assert.equal(store.read().adminMail, undefined);
    assert.equal((await post('attendance', { action: 'login', location }, cookie)).status, 409);
    const base = 'http://127.0.0.1:' + server.address().port;
    const dashboard = async () => (await fetch(base + '/api/dashboard', { headers: { cookie } })).json();
    const { today } = await dashboard();
    const officeLogin = await post('sign-in', { id: 'office-agent', password });
    const officeCookie = officeLogin.headers.get('set-cookie').split(';')[0];
    assert.ok((await post('work-mode', { mode: 'office', day: today }, officeCookie)).ok);
    const blocked = await post('attendance', { action: 'login', location }, officeCookie);
    assert.equal(blocked.status, 403);
    assert.match(await blocked.text(), /outside the 100 m radius of Rustomjee Central Park/);
    assert.equal(store.read().records['office-agent/' + today].start, undefined);
    const switchHome = { day: today, previousMode: 'office', mode: 'home' };
    const switchOffice = { day: today, previousMode: 'home', mode: 'office' };
    assert.ok((await post('work-mode', switchHome, officeCookie)).ok);
    assert.equal(store.read().records['office-agent/' + today].workMode, 'home');
    assert.ok((await post('work-mode', switchOffice, officeCookie)).ok);
    assert.equal(store.read().records['office-agent/' + today].workMode, 'office');
    assert.equal(store.read().adminMail, undefined);
    assert.ok((await post('work-mode', { mode: 'home', day: today }, cookie)).ok);
    assert.ok((await post('work-mode', { mode: 'home', day: today }, cookie)).ok);
    assert.equal((await post('work-mode', { mode: 'office', day: today }, cookie)).status, 409);
    assert.equal((await dashboard()).current.workMode, 'home');
    assert.equal(store.read().adminMail, undefined);
    assert.ok((await post('attendance', { action: 'login', location }, cookie)).ok);
    assert.equal((await post('work-mode', switchOffice, cookie)).status, 409);
    assert.equal((await post('attendance', { action: 'login', location }, cookie)).status, 409);
    assert.ok((await post('attendance', { action: 'logout', location }, cookie)).ok);
    assert.equal((await post('work-mode', switchOffice, cookie)).status, 409);
    assert.equal((await post('attendance', { action: 'logout', location }, cookie)).status, 409);
    const messages = Object.values(store.read().adminMail);
    assert.equal(messages.length, 2);
    assert.match(messages[0].text, /Shift login: .*IST/);
    assert.match(messages[1].text, /Shift logout: .*IST/);
    assert.ok(messages.every(message => message.to === config.to));
    assert.ok(store.read().records[agent.id + '/' + today].end);
    assert.equal(store.read().records[agent.id + '/' + today].officeNetwork, undefined);
    const inside = { latitude: officeSite.latitude, longitude: officeSite.longitude, accuracy: 20 };
    assert.ok((await post('attendance', { action: 'login', location: inside }, officeCookie)).ok);
    assert.equal(store.read().records['office-agent/' + today].officeNetwork, 'needs-review');
    const request = { day: today, reason: 'Fixture request' };
    assert.ok((await post('emergency-logout', request, officeCookie)).ok);
    assert.equal((await post('emergency-logout', request, officeCookie)).status, 409);
    const registration = { id: 'new.agent@sportsforlife.in', name: 'New agent', city: 'Mumbai', password };
    assert.ok((await post('register', registration)).ok);
    assert.equal((await post('register', registration)).status, 409);
    const alerts = Object.values(store.read().adminMail);
    assert.equal(alerts.filter(item => item.subject.endsWith('Emergency logout request')).length, 1);
    const registrations = alerts.filter(item => item.subject.endsWith('New agent registration'));
    assert.equal(registrations.length, 1);
    assert.ok(registrations[0].text.includes(registration.id));
    assert.ok(!registrations[0].text.includes(password));
    assert.ok(alerts.every(item => item.to === config.to));
    assert.ok((await post('attendance', { action: 'logout', location }, officeCookie)).ok);
    const laterLogin = await post('sign-in', { id: agent.id, password });
    const laterCookie = laterLogin.headers.get('set-cookie').split(';')[0];
    const laterView = await (await fetch(base + '/api/dashboard', { headers: { cookie: laterCookie } })).json();
    assert.equal(laterView.current.workMode, 'home');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('idle alerts exclude breaks and fire once above each cumulative daily threshold', async () => {
  const store = openStore(':memory:');
  const start = at(day, '10:00');
  const min = 60_000;
  store.update(data => {
    data.users.push(agent);
    data.records.example = { id: agent.id, day, start,
      breaks: [{ start: start + 10 * min, end: start + 15 * min }],
      screenInactivity: [{ start, end: start + 20 * min }, { start: start + 25 * min, locked: true }] };
  });
  for (const [index, limit] of [30, 60].entries()) {
    const boundary = start + (limit + 10) * min;
    await checkActiveShifts(store, config, boundary);
    assert.equal(Object.keys(store.read().adminMail ?? {}).length, index);
    await checkActiveShifts(store, config, boundary + 1);
    await checkActiveShifts(store, config, boundary + 5000);
    const alerts = Object.values(store.read().adminMail);
    assert.equal(alerts.length, index + 1);
    assert.equal(alerts[index].to, config.to);
    assert.ok(alerts[index].subject.endsWith(limit + ' minutes'));
  }
});

test('cumulative breaks alert once, immediately after the 60 minute threshold', async () => {
  const store = openStore(':memory:');
  const threshold = at(day, '13:50');
  store.update(data => {
    data.users.push(agent);
    data.records.example = {
      id: agent.id, day, start: at(day, '10:00'), breaks: [
        { type: 'beforeLunch', start: at(day, '11:00'), end: at(day, '11:10') },
        { type: 'lunch', start: at(day, '13:00') }
      ]
    };
  });
  await checkActiveShifts(store, config, threshold);
  assert.equal(store.read().adminMail, undefined);
  assert.equal(summarize(store.read().records.example, threshold).breakLimitExceeded, false);
  await checkActiveShifts(store, config, threshold + 1);
  await checkActiveShifts(store, config, threshold + 5_000);
  store.update(data => {
    const record = data.records.example;
    record.breaks[1].end = threshold + 10_000;
    enqueueBreakLimitAlert(data, config, agent, record, threshold + 10_000);
  });
  const state = store.read();
  const messages = Object.values(state.adminMail);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, config.to);
  assert.match(messages[0].subject, /Break limit exceeded/);
  assert.match(messages[0].text, /60 min 1 sec/);
  assert.ok(summarize(state.records.example, threshold + 10_000).breakLimitExceeded);
});

test('50-minute warning, open shift reminder and missed logout are sent once to the intended recipients', async () => {
  const store = openStore(':memory:');
  const user = { ...agent, id: 'test@sportsforlife.in' };
  const gmail = { ...config, provider: 'gmail' };
  store.update(data => {
    data.users.push(user);
    data.records.shift = { id: user.id, day, start: at(day, '10:00'), breaks: [
      { type: 'beforeLunch', start: at(day, '11:00'), end: at(day, '11:10') },
      { type: 'lunch', start: at(day, '13:00') }
    ] };
  });
  const check = async now => {
    await checkActiveShifts(store, gmail, now);
    await checkActiveShifts(store, gmail, now);
    return Object.values(store.read().adminMail ?? {});
  };
  assert.equal((await check(at(day, '13:40') - 1)).length, 0);
  const warning = await check(at(day, '13:40'));
  assert.equal(warning.length, 1);
  assert.equal(warning[0].to, user.id);
  assert.match(warning[0].subject, /50 minutes/);
  store.update(data => { data.records.shift.breaks[1].end = at(day, '13:40'); });
  assert.equal((await check(at(day, '19:14'))).length, 1);
  const reminders = await check(at(day, '19:15'));
  assert.equal(reminders.length, 2);
  assert.equal(reminders[1].to, user.id);
  const missed = await check(at('2026-12-12', '00:01'));
  assert.deepEqual(missed.slice(2).map(mail => mail.to), [gmail.to, user.id]);
  assert.ok(missed.slice(2).every(mail => mail.subject.includes('Missed shift logout')));
});

test('remaining time and team snapshot use IST and queue only once', async () => {
  const store = openStore(':memory:');
  const user = { ...agent, id: 'test@sportsforlife.in' };
  const gmail = { ...config, provider: 'gmail' };
  store.update(data => {
    data.users.push(user, { ...agent, id: 'away' });
    data.records[user.id + '/' + day] = { id: user.id, day, start: at(day, '11:00'), breaks: [] };
    data.records['away/' + day] = { id: 'away', day, disposition: 'leave', breaks: [] };
  });
  const messages = () => Object.values(store.read().adminMail ?? {});
  await checkActiveShifts(store, gmail, at(day, '17:59'));
  assert.equal(messages().length, 0);
  for (const time of ['18:00', '18:05']) await checkActiveShifts(store, gmail, at(day, time));
  assert.equal(messages().length, 1);
  assert.equal(messages()[0].to, user.id);
  assert.match(messages()[0].text, /60 more productive minutes/);
  await enqueueDailyAttendance(store, gmail, at(day, '20:59'));
  assert.equal(messages().length, 1);
  for (const time of ['21:00', '21:01']) await enqueueDailyAttendance(store, gmail, at(day, time));
  assert.equal(messages().length, 2);
  assert.equal(messages()[1].to, gmail.to);
  assert.match(messages()[1].text, /Open shift/);
  assert.match(messages()[1].text, /Approved leave/);
  assert.match(messages()[1].text, /Productive: 600 min/);
});

test('production admin mail goes only to Roopesh and Aditya', () => {
  const address = 'roopesh.kumar@sportsforlife.in';
  const env = { VERCEL_ENV: 'production', ATTENDANCE_MAIL_FROM: config.from, RESEND_API_KEY: 'test' };
  assert.equal(mailConfig(env).to, address);
  assert.equal(mailConfig({ ...env, ATTENDANCE_ADMIN_EMAIL: address.toUpperCase() }).cc, 'adiityapathakworks@gmail.com');
  env.ATTENDANCE_ADMIN_EMAIL = config.to;
  assert.equal(mailConfig({ ...env, ATTENDANCE_ADMIN_COPY: address }).cc, 'adiityapathakworks@gmail.com');
  assert.equal(mailConfig({ ...env, ATTENDANCE_ADMIN_COPY: 'copy@example.com' }).cc, 'adiityapathakworks@gmail.com');
  assert.equal(mailConfig({ ...env, VERCEL_ENV: 'preview' }).cc, undefined);
});

test('admin delivery requires a sender, a single recipient and an API key', () => {
  assert.equal(mailConfig({}), null);
  assert.equal(mailConfig({
    ATTENDANCE_ADMIN_EMAIL: 'admin@example.com, agent@example.com',
    ATTENDANCE_MAIL_FROM: config.from,
    RESEND_API_KEY: config.apiKey
  }), null);
});

test('local Gmail redirects even old queued messages and never copies production', async () => {
  const env = {VERCEL_ENV:'production',ATTENDANCE_MAIL_PROVIDER:'gmail',ATTENDANCE_MAIL_FROM:config.from,
    GMAIL_CLIENT_ID:'fixture',GMAIL_CLIENT_SECRET:'fixture',GMAIL_REFRESH_TOKEN:'fixture'};
  const local = localMailConfig(env);
  const production = mailConfig(env);
  assert.equal(production.to,'roopesh.kumar@sportsforlife.in');
  assert.equal(production.cc,'adiityapathakworks@gmail.com');
  const store = openStore(':memory:');
  const now = at(day,'10:00');
  store.update(data => {
    data.users.push({...agent,id:'test@sportsforlife.in'});
    enqueueShiftLogin(data,production,agent,{day,start:now});
    enqueueAgentNotification(data,local,'test@sportsforlife.in',now,'Test',['Test']);
  });
  const sent = [];
  const mock = async (url,opts) => {
    if (url.includes('oauth2')) return Response.json({access_token:'fixture',expires_in:3600});
    sent.push(Buffer.from(JSON.parse(opts.body).raw,'base64url').toString());
    return new Response(null,{status:200});
  };
  for(let i=0;i<2;i++) await deliverAdminMail(store,local,mock,now);
  assert.equal(sent.length,2);
  for (const mime of sent) {
    assert.match(mime,/^To: adiityapathakworks@gmail\.com\r?$/m);
    assert.doesNotMatch(mime,/^(Cc|Bcc):/im);
  }
});
