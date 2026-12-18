import { managerFactor, audit } from '../services/security.js';
import { teamTrends } from '../services/team-trends.js';
import { randomBytes } from 'node:crypto';
import { distanceStatus, updateProximity } from '../services/device-distance.js';
import { browserKey, isRegistered, deviceState, setupDevice, claimPhone, phoneUpdate } from '../services/device-registration.js';
import { credentials, matches } from '../models/store.js';
import { at, dayOf, validDay } from '../utils/time.js';
import { breakTypes, changeStatus, recordScreenTracking, summarize } from '../services/attendance.js';
import { registrationAttempt, signalAlerts, enqueueAgentNotification, enqueueRegistration, enqueueTimeAlerts, enqueueEmergencyLogout, enqueueShiftLogin, enqueueShiftLogout } from '../services/admin-mail.js';
import { labelLocation, officeSite } from '../services/location-labels.js';
import { enqueueBreakNotice, enqueueLateReason, enqueuePatternReview, notifyAdditionalDevice } from '../services/admin-mail.js';

const hour = 3_600_000;
const findings = ['Missed break update', 'Idle time while logged in', 'False or proxy entries'];
const exceptions = ['Late login', 'Early logout', 'Missed logout', 'Productive hours below 8',
  'Excess break time', 'Restricted break window', 'Worked on rostered day off', 'Missed attendance'];
const safeUser = ({ id, name, role, city, acknowledgedAt, registeredAt }) =>
  ({ id, name, role, city, acknowledgedAt, registeredAt });
const pendingApproval = account => account.registeredAt != null && account.approvedAt == null;
const newRecord = (id, day) => ({ id, day, breaks: [] });
const key = (id, day) => id + '/' + day;
const attendanceVersion = record => JSON.stringify([record.start, record.end, record.breaks, record.correctedAt]);
function shiftLocation(value) {
  const { latitude, longitude, accuracy } = value ?? {};
  requireInput(Number.isFinite(latitude) && Math.abs(latitude) <= 90 &&
    Number.isFinite(longitude) && Math.abs(longitude) <= 180 &&
    Number.isFinite(accuracy) && accuracy >= 0, 'Allow location access to record this shift action.');
  return { latitude, longitude, accuracy };
}
function requireInput(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
async function body(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    requireInput(data.length < 32_768, 'The request is too large.', 413);
  }
  let result;
  try { result = JSON.parse(data); } catch { requireInput(false, 'Invalid request body.'); }
  requireInput(result && typeof result === 'object' && !Array.isArray(result), 'Invalid request body.');
  return result;
}
function json(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

function normalizeUsername(value) {
  return typeof value === 'string' ? value.normalize('NFC').trim().replace(/ +/g, ' ').toLowerCase() : '';
}

// The email is also the attendance key. Move the former identity and its
// records together in the creation transaction, including legacy removals.
function archiveFormerAgent(data, former) {
  const email = former.id;
  former.id = email + '#former-' + randomBytes(12).toString('hex');
  for (const [oldKey, record] of Object.entries(data.records)) {
    if (record.id !== email) continue;
    record.id = former.id;
    data.records[key(former.id, record.day)] = record;
    delete data.records[oldKey];
  }
  for (const [token, session] of Object.entries(data.sessions)) {
    if (session.id === email) delete data.sessions[token];
  }
}

function createAccount(store, { id: username, name, city, password }, role, registeredAt, adminMail) {
  const id = normalizeUsername(username);
  if (role === 'agent') {
    requireInput(id.split('@')[0].length <= 64 && /^[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*@sportsforlife\.in$/u.test(id),
      'Enter your Sports For Life work email ending in @sportsforlife.in.');
  } else {
    requireInput(id.length >= 2 && id.length <= 32 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(id),
      'Enter a username of 2 to 32 characters. Spaces and capital letters are allowed.');
  }
  requireInput(
    typeof name === 'string' && name.trim().length > 0 && name.length <= 100 &&
    ['agent', 'management'].includes(role) && ['Mumbai', 'Pune'].includes(city) &&
    typeof password === 'string' && password.length >= 8 && password.length <= 256,
    'Enter a name, city, and password of at least 8 characters.');
  return store.update(data => {
    const existing = data.users.find(item => item.id === id);
    if (role === 'agent' && existing?.role === 'former-agent' && existing.removedAt != null) {
      archiveFormerAgent(data, existing);
    }
    requireInput(!data.users.some(item => item.id === id),
      role === 'agent' ? 'That work email is already registered.' : 'That username is already registered.', 409);
    const account = { id, name: name.trim(), city, role, registeredAt, ...credentials(password) };
    data.users.push(account);
    if (adminMail && pendingApproval(account)) enqueueRegistration(data, adminMail, account);
    return safeUser(account);
  });
}

function correct(record, input, now) {
  requireInput(!record.correctedAt, 'This entry already has a correction.');
  const reportTime = Date.parse(input.reportedAt);
  requireInput(Number.isFinite(reportTime) && dayOf(reportTime) === record.day &&
    reportTime <= now, 'Enter the same-day report time.');
  const parse = time => {
    requireInput(typeof time === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time), 'Enter a valid time.');
    const timestamp = at(record.day, time);
    requireInput(timestamp <= now, 'Attendance cannot be entered in advance.');
    return timestamp;
  };
  const start = parse(input.start);
  const end = input.end ? parse(input.end) : null;
  requireInput(end == null || end >= start, 'Logout must follow login.');
  requireInput(Array.isArray(input.breaks) && input.breaks.length <= 3, 'Provide up to three breaks.');
  let previous = start;
  const types = new Set();
  const breaks = input.breaks.map(item => {
    requireInput(item && Object.hasOwn(breakTypes, item.type) && !types.has(item.type), 'Use each break type once.');
    const begin = parse(item.start);
    const finish = parse(item.end);
    requireInput(begin >= previous && finish >= begin && finish <= (end ?? now), 'Break times must be in order and within the shift.');
    previous = finish;
    types.add(item.type);
    return { type: item.type, start: begin, end: finish };
  });
  const requestAnchor = record.start ?? start;
  requireInput(reportTime >= requestAnchor && reportTime - requestAnchor <= 24 * hour,
    'The correction must have been reported during the attendance day.');
  const original = { start: record.start, end: record.end, breaks: record.breaks,
    loginLocation: record.loginLocation, logoutLocation: record.logoutLocation };
  if (Math.floor(record.start / 60_000) !== start / 60_000) delete record.loginLocation;
  if (end == null || Math.floor(record.end / 60_000) !== end / 60_000) delete record.logoutLocation;
  Object.assign(record, { start, end, breaks, correctedAt: now, reportedAt: reportTime, original });
}

export async function api(req, res, url, store, adminMail, checkOfficeNetwork,
  { secureCookies = process.env.SECURE_COOKIES === '1', managerEmail = process.env.MANAGER_EMAIL,
    shiftDistanceEnabled = process.env.SHIFT_DISTANCE_ENABLED !== '0' } = {}) {
  const now = Date.now();
  const today = dayOf(now);
  const route = url.pathname;
  const managerLogin = normalizeUsername(managerEmail);
  const post = req.method === 'POST';
  const token = /(?:^|;\s*)system1=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  const state = await store.read();
  const session = token && state.sessions[token];
  const user = session?.expires > now && state.users.find(item => item.id === session.id && !item.removedAt && !pendingApproval(item));
  if (post) requireInput(!req.headers.origin || new URL(req.headers.origin).host === req.headers.host,
    'Request origin is not permitted.', 403);

  if (post && route === '/api/register') {
    const input = await body(req);
    requireInput(!managerLogin || normalizeUsername(input.id) !== managerLogin, 'That work email is reserved.', 409);
    return json(res, await createAccount(store, input, 'agent', now, adminMail));
  }
  if (post && route === '/api/sign-in') {
    const input = await body(req);
    const id = normalizeUsername(input.id);
    const account = managerLogin && id === managerLogin ?
      state.users.find(item => item.id === 'manager' && item.role === 'manager') :
      state.users.find(item => item.id === id);
    requireInput(account && !account.removedAt && typeof input.password === 'string' && input.password.length <= 256 &&
      matches(input.password, account), 'Check your work email or username and password.', 401);
    requireInput(!pendingApproval(account), 'Your account is awaiting admin approval.', 403);
    const next = randomBytes(32).toString('hex');
    const result = await store.update(data => {
      const current = data.users.find(u=>u.id===account.id && !u.removedAt && u.hash===account.hash);
      requireInput(current && current.role===account.role, 'Account unavailable.',401);
      const factor = current.role==='manager' ? managerFactor(data,current,input,now) : {};
      if (factor.challenge || factor.error) return factor;
      if (current.role==='manager') audit(data,current.id,'Manager sign-in',current.id,now);
      for (const [id, entry] of Object.entries(data.sessions)) {
        if (entry.expires <= now || id === token) delete data.sessions[id];
      }
      requireInput(data.users.some(item => item.id === account.id && !item.removedAt &&
        item.hash === account.hash && !pendingApproval(item)), 'Account unavailable.', 401);
      const device = typeof input.device === 'string' && /^[a-f0-9-]{36}$/i.test(input.device) ? input.device : undefined;
      const others = Object.values(data.sessions).filter(entry => entry.id === account.id);
      if (adminMail && account.role === 'agent' && device && others.some(entry => entry.device !== device) &&
          !others.some(entry => entry.device === device)) notifyAdditionalDevice(data, adminMail, account, now);
      data.sessions[next] = { id: account.id, expires: now + 24 * hour, device, mfa:current.role==='manager' };
      return factor;
    });
    if (result.error || result.challenge) return json(res,result,result.status ?? 200);
    res.setHeader('Set-Cookie', 'system1=' + next + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=86400' +
      (secureCookies ? '; Secure' : ''));
    return json(res, {...safeUser(account), recoveryCodes:result.codes});
  }
  if (post && route === '/api/phone-distance') {
    const input = await body(req);
    if (input.action === 'pair') {
      const login = normalizeUsername(input.id);
      const id = managerLogin && login === managerLogin ? 'manager' : login;
      requireInput(input.automatic === true && id && typeof input.pin === 'string' &&
        input.pin.length >= 8 && input.pin.length <= 128, 'Use the updated SFL Shift app and enter your setup code.', 401);
      const result = await store.update(data => {
        const result = claimPhone(data, id, input.pin, now);
        if (result.error) registrationAttempt(data, adminMail, data.users.find(u => u.id === id), now);
        return result;
      });
      return json(res, result, result.error ? 401 : 200);
    }
    requireInput(typeof input.secret === 'string' && /^[a-f0-9]{64}$/.test(input.secret), 'Invalid pairing.', 401);
    const update = data => phoneUpdate(data, input, today, now, shiftLocation, shiftDistanceEnabled,
      (agent, pair) => signalAlerts(data, adminMail, agent, pair, now));
    if (input.action === 'status') return json(res, update(state));
    return json(res, await store.update(update));
  }
  const browser = browserKey(req);
  requireInput(user && (user.role !== 'manager' || session.mfa === true), 'Sign in to continue.', 401);
  if (req.method === 'GET' && route === '/api/pair-status') {
    const requestId = url.searchParams.get('request');
    requireInput(/^[a-f0-9]{32}$/.test(requestId ?? ''), 'Invalid request.');
    const paired = isRegistered(user, browser) && user.devices.requestId === requestId;
    const pending = user.pendingDevices;
    return json(res, { paired, waiting: pending?.requestId === requestId &&
      pending.browser === browser && pending.until > now });
  }
  if (post) {
    // A removal can revoke the session while this request waits for the database lock.
    const source = store;
    store = { ...source, update: change => source.update(data => {
      requireInput(data.sessions[token]?.id === user.id, 'Sign in to continue.', 401);
      return change(data);
    }) };
  }
  if (post && route === '/api/sign-out') {
    await store.update(data => { delete data.sessions[token]; });
    res.setHeader('Set-Cookie', 'system1=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
    return json(res, {});
  }
  if (req.method === 'GET' && route === '/api/dashboard') {
    const teamAccess = user.role === 'manager' || user.role === 'management';
    const from = url.searchParams.get('from') || today.slice(0, 7) + '-01';
    const to = url.searchParams.get('to') || today;
    requireInput(validDay(from) && validDay(to) && from <= to, 'Choose a valid report date range.');
    const inTrial = day => !state.trial.live || day < state.trial.live;
    const totals = new Map();
    const history = Object.values(state.records)
      .filter(row => teamAccess || row.id === user.id)
      .sort((a, b) => a.day.localeCompare(b.day) || a.id.localeCompare(b.id))
      .map(row => {
        const { emergencyLogout, correctionRequest, officeNetwork, patternSession, activityReviews, ...summary } = summarize(row, now);
        if (user.role === 'management' && summary.distanceReviews) {
          summary.distanceReviews = summary.distanceReviews.map(({start,end,bluetoothConfirmed}) => ({start,end,bluetoothConfirmed}));
        }
        if (activityReviews && user.role !== 'management') summary.activityReviews = activityReviews;
        const trial = Boolean(inTrial(row.day));
        const month = row.id + '/' + row.day.slice(0, 7);
        const incidents = summary.flags.filter(flag => flag !== 'Productive hours below 8' ||
          !summary.flags.includes('Early logout'));
        const count = trial ? 0 : incidents.length;
        const total = (totals.get(month) ?? 0) + count;
        totals.set(month, total);
        return { ...summary, ...(user.role === 'manager' && officeNetwork ? { officeNetwork } : {}),
          emergencyLogoutStatus: emergencyLogout?.status, trial, step: count ?
          Math.max(total, summary.flags.includes(findings[2]) ? 3 : 0) : 0 };
      });
    const rows = history.filter(row => row.day >= from && row.day <= to)
      .reverse();
    const current = state.records[key(user.id, today)] ?? newRecord(user.id, today);
    const { officeNetwork: _officeNetwork, patternSession: _session, ...currentSummary } =
      summarize(current, now, { includeProgress: true });
    const agents = teamAccess ? state.users.filter(item => item.role === 'agent' && !pendingApproval(item)) : [];
    const pairs = new Map(Object.values(state.sessions).filter(s => s.expires > now &&
      s.distance?.day === today && !s.distance.test).map(s => [s.id, s.distance]));
    function health(account, row) {
      if (!shiftDistanceEnabled || row.status !== 'Working') return;
      if (!account.devices) return { connection: 'Not paired' };
      const pair = pairs.get(account.id);
      const state = distanceStatus(pair, now);
      const fresh = state?.expires > now;
      const since = Math.max(row.start, row.breaks.at(-1)?.end ?? 0, account.devices.approvedAt ?? 0);
      return {
        connection: fresh ? 'Connected' : now - since < 45000 ? 'Connecting' : 'Disconnected',
        gps: fresh ? state.label : 'No fresh fix', bluetooth: fresh ? state.bluetooth : undefined,
        battery: fresh ? pair.battery : null, last: pair?.phoneAt, awayStart: state?.start
      };
    }
    return json(res, {
      user: safeUser(user), today, trial: state.trial, current: currentSummary, rows, officeSite, shiftDistanceEnabled,
      devices: deviceState(user, browser),
      security: user.role === 'manager' ? {
        events: (state.securityEvents ?? []).slice(-150).reverse(),
        devices: state.users.filter(u=>!u.removedAt && (u.devices || u.pendingDevices?.until > now))
          .map(u=>({id:u.id,name:u.name,pairedAt:u.devices?.approvedAt,pending:u.pendingDevices?.until>now,
            last:pairs.get(u.id)?.phoneAt}))
      } : undefined,
      health: health(user, currentSummary),
      trends: user.role === 'manager' ? teamTrends(Object.values(state.records), history, today, now) : undefined,
      agents: agents.map(safeUser),
      formerAgents: teamAccess ? state.users.filter(item => item.removedAt && rows.some(row => row.id === item.id)).map(safeUser) : [],
      liveAgents: user.role === 'manager' ? agents.map(account => {
        const { id, name, city } = account;
        const record = state.records[key(id, today)] ?? newRecord(id, today);
        const { status, workMode, productiveMinutes, inactivityActive, loginLocation, logoutLocation, flags,
          distanceAwaySeconds } = summarize(record, now);
        return { health: health(account, {...record, status}), id, name, city, productiveMinutes, status: inactivityActive ? 'Screen inactivity' : status, workMode,
          timing: [
            ...flags.filter(flag => ['Late login', 'Early logout'].includes(flag)),
            ...(record.disposition === 'working' && record.start == null && now >= at(today,'10:10') ? ['Missing login'] : []),
            ...(record.distanceReviews?.some(i => !i.explanation && i.end-i.start >= 900000) ? ['Extended unexplained time away'] : []),
            ...(account.pairingWindow?.count >= 3 && account.pairingWindow.until > now ? ['Repeated pairing attempts'] : [])
          ],
          activityReviews: record.activityReviews,
          distanceReviews: record.distanceReviews,
          distanceAwaySeconds,
          phoneDistance: status === 'Working' ? distanceStatus(pairs.get(id), now) : undefined,
          lateReason: record.lateReason, end: record.end, logoutLocation: workMode === 'office' ? logoutLocation : undefined,
          start: record.start, loginLocation: workMode === 'office' ? loginLocation : undefined,
          officeNetwork: record.officeNetwork };
      }) : [],
      pendingAgents: user.role === 'manager' ? state.users.filter(pendingApproval).map(safeUser) : [],
      emergencyLogoutRequests: user.role === 'manager' ? Object.values(state.records)
        .filter(row => row.emergencyLogout?.status === 'pending')
        .map(row => ({ id: row.id, day: row.day, reason: row.emergencyLogout.reason,
          requestedAt: row.emergencyLogout.requestedAt })) : [],
      correctionRequests: Object.values(state.records)
        .filter(row => row.correctionRequest && (row.id === user.id ||
          (user.role === 'manager' && row.correctionRequest.status === 'pending')))
        .map(({ id, day, correctionRequest: { status, reason, proposal } }) => ({ id, day, status, reason, proposal }))
        .reverse()
    });
  }
  requireInput(post, 'Endpoint unavailable.', 404);
  const input = await body(req);
  if (route === '/api/register-device') {
    const result = await store.update(data => {
      requireInput(data.sessions[token]?.id === user.id, 'Sign in again.', 401);
      const result = setupDevice(data, user.id, browser, res, secureCookies, now, input);
      if (input.action === 'register') registrationAttempt(data, adminMail, data.users.find(u => u.id === user.id), now);
      return result;
    });
    return json(res, result, result.error ? 403 : 200);
  }
  if (route === '/api/device-distance' && (user.role === 'agent' || input.test === true || input.action === 'stop')) {
    return json(res, await store.update(data => {
      const self = data.sessions[token];
      requireInput(self?.id === user.id, 'Sign in again.', 401);
      if (input.action === 'stop') {
        delete self.distance;
        return {};
      }
      const shift = data.records[key(user.id, today)];
      const testing = input.test === true;
      requireInput(isRegistered(data.users.find(u => u.id === user.id), browser), 'Register this laptop and phone first.', 403);
      requireInput(testing || shiftDistanceEnabled, 'Shift distance checks are disabled.', 403);
      requireInput(input.day === today && (testing || (shift?.start != null && shift.end == null &&
        !shift.breaks.some(b => b.end == null))), 'Start a working shift first.', 409);
      const point = shiftLocation(input.location);
      requireInput(Number.isFinite(input.at) && Math.abs(now - input.at) <= 30000, 'Fresh reading required.');
      if (input.action === 'start' && !(self.distance?.auto && self.distance.day === today &&
          self.distance.browser === browser && !testing && !self.distance.test)) {
        for (const s of Object.values(data.sessions)) if (s.id === user.id) delete s.distance;
        self.distance = { day: today, auto: true, browser };
        if (testing) self.distance.test = { start: now, breaks: [] };
      }
      const pair = self.distance;
      requireInput(pair?.day === today && pair.auto && pair.browser === browser, 'Resume distance checks.', 409);
      requireInput(Boolean(pair.test) === testing && (!testing || now < pair.test.start + 30 * 60000),
        'Test ended. Pair again to start another test.', 409);
      requireInput(!pair.fix || input.at > pair.fix.at, 'Fresh reading required.');
      if (pair.fix && input.at - pair.fix.at > 45000) {
        delete pair.separation;
        delete pair.candidate;
      }
      pair.fix = { ...point, at: input.at };
      updateProximity(pair, input, now);
      const fresh = pair.phoneAt >= now - 45000;
      return { status: fresh ? pair.status ?? 'Checking location' : 'Waiting for SFL Shift on your phone',
        bluetooth: pair.bluetooth, activity: pair.bluetooth ? pair.activity : undefined,
        ...(testing && fresh ? { phoneAccuracy: pair.phoneAccuracy, lastReading: pair.phoneAt,
          seconds: pair.separation ? Math.floor((pair.separation.last - pair.separation.start) / 1000) : 0 } : {}) };
    }));
  }
  if (route === '/api/acknowledge' && user.role === 'agent') {
    await store.update(data => {
      const account = data.users.find(item => item.id === user.id);
      account.acknowledgedAt ??= now;
    });
    return json(res, {});
  }
  if (route === '/api/work-mode' && user.role === 'agent') {
    requireInput(['office', 'home'].includes(input.mode), 'Choose Office or Work from home.');
    requireInput(input.day === today, 'The date changed. Reload the page and choose today’s work location.', 409);
    await store.update(data => {
      const id = key(user.id, today);
      const record = data.records[id] ??= newRecord(user.id, today);
      requireInput(record.disposition !== 'leave', 'Your attendance is marked as approved leave today.', 409);
      requireInput(record.start == null && record.end == null,
        'Your shift has already started. Work location is locked for today.', 409);
      requireInput(record.workMode === input.mode || record.workMode === input.previousMode,
        'Your work location changed in another tab. Refresh to see the latest choice.', 409);
      record.workMode = input.mode;
    });
    return json(res, {});
  }
  if (route === '/api/screen-inactivity' && user.role === 'agent') {
    requireInput(input.day === today && ['active', 'idle', 'locked', 'closed'].includes(input.state) &&
      typeof input.tabId === 'string' && /^[a-f0-9-]{36}$/u.test(input.tabId), 'Invalid screen inactivity update.');
    return json(res, await store.update(data => {
      const record = data.records[key(user.id, today)];
      requireInput(record?.start != null && record.end == null, 'An active shift is required.', 409);
      recordScreenTracking(record, input.state, now, input.tabId);
      if (input.state !== 'active') delete record.patternSession;
      if (adminMail) enqueueTimeAlerts(data, adminMail, user, record, now);
      const { inactivityActive, inactivitySeconds, productiveMinutes, breakMinutes, breakTimeCritical, breakWarningDue,
        trackingGaps, untrackedSeconds, shiftProgress } = summarize(record, now, { includeProgress: true });
      return { inactivityActive, inactivitySeconds, productiveMinutes, breakMinutes, breakTimeCritical, breakWarningDue,
        trackingGaps, untrackedSeconds, shiftProgress };
    }));
  }
  if (route === '/api/activity-pattern' && user.role === 'agent') {
    requireInput(input.day === today && ['held', 'click', 'motion'].includes(input.kind) &&
      typeof input.id === 'string' && /^[a-f0-9-]{36}$/i.test(input.id), 'Invalid activity update.');
    return json(res, await store.update(data => {
      const row = data.records[key(user.id, today)];
      requireInput(row?.start != null && row.end == null && !row.breaks.some(item => item.end == null),
        'An active working shift is required.', 409);
      const previous = row.patternSession;
      if (!previous || previous.id !== input.id || previous.kind !== input.kind || now - previous.last > 40_000) {
        row.patternSession = { id: input.id, kind: input.kind, start: now, last: now };
        return {};
      }
      previous.last = Math.max(previous.last, now);
      if (previous.flagged || now - previous.start < 15 * 60_000) return {};
      previous.flagged = true;
      const review = { kind: previous.kind, start: previous.start, flaggedAt: now };
      (row.activityReviews ??= []).push(review);
      if (adminMail) enqueuePatternReview(data, adminMail, user, review);
      return { flagged: true };
    }));
  }
  if (route === '/api/explain-activity' && user.role === 'agent') {
    const reason = typeof input.reason === 'string' && input.reason.trim();
    requireInput(validDay(input.day) && Number.isSafeInteger(input.flaggedAt) && reason && reason.length <= 500,
      'Enter an explanation of up to 500 characters.');
    await store.update(data => {
      const row = data.records[key(user.id, input.day)];
      const review = input.kind === 'distance' ? row?.distanceReviews?.find(item => item.start === input.flaggedAt)
        : row?.activityReviews?.find(item => item.flaggedAt === input.flaggedAt);
      requireInput(review && !review.explanation, 'No pending explanation for this activity.', 409);
      review.explanation = reason;
      review.explainedAt = now;
    });
    return json(res, {});
  }
  if (route === '/api/late-reason' && user.role === 'agent') {
    const reason = typeof input.reason === 'string' && input.reason.trim();
    requireInput(input.day === today && reason && reason.length <= 300, 'Enter a reason of up to 300 characters for today.');
    await store.update(data => {
      const row = data.records[key(user.id, today)];
      requireInput(row?.start > at(today, '10:10') && !row.lateReason, 'No outstanding late login for today.', 409);
      row.lateReason = reason;
      if (adminMail) enqueueLateReason(data, adminMail, user, row, now);
    });
    return json(res, {});
  }
  if (route === '/api/attendance' && user.role === 'agent') {
    const locationField = input.action === 'login' ? 'loginLocation' :
      input.action === 'logout' ? 'logoutLocation' : null;
    const unavailable = input.action === 'logout' && input.locationUnavailable === true &&
      state.records[key(user.id, today)]?.workMode === 'office';
    const location = locationField && !unavailable ? shiftLocation(input.location) : undefined;
    const result = await store.update(data => {
      const id = key(user.id, today);
      const record = data.records[id] ??= newRecord(user.id, today);
      requireInput(input.action !== 'login' || record.workMode, 'Choose where you’re working today before logging in for your shift.', 409);
      if (input.action === 'login' && record.workMode === 'office') {
        requireInput(officeSite, 'The office location is unavailable. Contact your admin.', 503);
        if (!labelLocation(location, 'office').withinOfficeRadius) {
          const error = 'You’re outside the ' + officeSite.radiusMetres + ' m radius of ' + officeSite.name +
            '. Check your location and try logging in again.';
          if (adminMail && !record.locationAlertAt && !record.start) {
            record.locationAlertAt = now;
            enqueueAgentNotification(data, adminMail, user.id, now, 'Office login location check failed', [error]);
          }
          return { error };
        }
      }
      try { changeStatus(record, input.action, input.type, now); }
      catch (error) { requireInput(false, error.message, 409); }
      for (const s of Object.values(data.sessions)) if (s.id === user.id) {
        delete s.distance;
      }
      delete record.patternSession;
      if (locationField) record[locationField] = location;
      if (input.action === 'login' && record.workMode === 'office' && checkOfficeNetwork) {
        record.officeNetwork = checkOfficeNetwork(req);
      }
      if (input.action === 'login' && adminMail) enqueueShiftLogin(data, adminMail, user, record);
      if (adminMail && (input.action === 'break-start' || input.action === 'break-end')) {
        enqueueBreakNotice(data, adminMail, user, record, now);
      }
      if (input.action === 'logout' && adminMail) enqueueShiftLogout(data, adminMail, user, record);
      if (adminMail) enqueueTimeAlerts(data, adminMail, user, record, now);
      if (input.action === 'logout' && record.workMode === 'office' &&
          !labelLocation(location, 'office')?.withinOfficeRadius) {
        const warning = 'Logout saved. Your location could not be verified within the office radius. Your manager can review it.';
        enqueueAgentNotification(data, adminMail, user.id, now, 'Office logout location check failed', [warning]);
        return { warning };
      }
      return {};
    });
    return json(res, result, result.error ? 403 : 200);
  }
  if (route === '/api/emergency-logout' && user.role === 'agent') {
    const reason = typeof input.reason === 'string' && input.reason.trim();
    requireInput(input.day === today, 'The date changed. Reload the page and try again.', 409);
    requireInput(reason && reason.length <= 300, 'Enter a brief reason of up to 300 characters.');
    await store.update(data => {
      const record = data.records[key(user.id, today)];
      requireInput(record?.start != null && record.end == null, 'An active shift is required.', 409);
      requireInput(!record.emergencyLogout, 'An emergency logout request already exists for this shift.', 409);
      const { productiveMinutes } = summarize(record, now);
      requireInput(now < at(today, '19:00') || productiveMinutes < 480,
        'You already meet the normal logout requirements.', 409);
      record.emergencyLogout = { status: 'pending', reason, requestedAt: now };
      if (adminMail) enqueueEmergencyLogout(data, adminMail, user, record, now);
    });
    return json(res, {});
  }
  if (route === '/api/request-correction' && user.role === 'agent') {
    const reason = typeof input.reason === 'string' && input.reason.trim();
    requireInput(input.day === today && reason && reason.length <= 300,
      'Choose today and enter a brief reason of up to 300 characters.');
    const proposal = { start: input.start, end: input.end, breaks: input.breaks, reportedAt: new Date(now).toISOString() };
    await store.update(data => {
      const record = data.records[key(user.id, today)] ??= newRecord(user.id, today);
      requireInput(record.disposition !== 'leave', 'This date is marked as approved leave.', 409);
      requireInput(!record.correctionRequest || record.correctionRequest.status === 'declined',
        'A correction request already exists for this shift.', 409);
      correct({ ...record }, proposal, now);
      record.correctionRequest = { status: 'pending', reason, proposal, version: attendanceVersion(record) };
    });
    return json(res, {});
  }
  requireInput(user.role === 'manager', 'Manager access required.', 403);
  const managedStore = store;
  store = {...managedStore, update: change => managedStore.update(data => {
    const result = change(data);
    const target = typeof input.id === 'string' ? input.id.slice(0,254) : 'Portal';
    const operation = route.slice(5) + (route === '/api/review' ? ' · '+input.action :
      ['approved','declined'].includes(input.decision) ? ' · '+input.decision : '');
    audit(data,user.id,operation,target,now);
    return result;
  })};
  if (route === '/api/revoke-device') {
    await store.update(data=>{
      const target = data.users.find(u=>u.id===input.id && !u.removedAt);
      requireInput(target && (target.devices || target.pendingDevices), 'No device to revoke.',409);
      delete target.devices;
      delete target.pendingDevices;
      for (const [key,s] of Object.entries(data.sessions)) {
        if (s.id !== target.id) continue;
        delete s.distance;
        if (key !== token) delete data.sessions[key];
      }
    });
    return json(res,{});
  }
  if (route === '/api/remove-agent') {
    await store.update(data => {
      const agent = data.users.find(item => item.role === 'agent' && item.id === input.id && !pendingApproval(item));
      requireInput(agent, 'Active agent not found.', 404);
      agent.role = 'former-agent';
      agent.removedAt = now;
      agent.removedBy = user.id;
      delete agent.devices;
      delete agent.pendingDevices;
      delete agent.hash;
      delete agent.salt;
      for (const [id, entry] of Object.entries(data.sessions)) {
        if (entry.id === agent.id) delete data.sessions[id];
      }
      for (const [id, mail] of Object.entries(data.adminMail ?? {})) {
        if (mail.to === agent.id && !mail.adminNotice) delete data.adminMail[id];
      }
    });
    return json(res, {});
  }
  if (route === '/api/decide-correction') {
    requireInput(validDay(input.day) && typeof input.id === 'string' && ['approved', 'declined'].includes(input.decision),
      'Choose Approve or Decline for a valid request.');
    await store.update(data => {
      const record = data.records[key(input.id, input.day)];
      const request = record?.correctionRequest;
      requireInput(request?.status === 'pending', 'This request is no longer pending.', 409);
      if (input.decision === 'approved') {
        requireInput(record.disposition !== 'leave' && attendanceVersion(record) === request.version,
          'Attendance changed since the request. Decline it and review the updated record.', 409);
        correct(record, request.proposal, now);
      }
      Object.assign(request, { status: input.decision, decidedAt: now, decidedBy: user.id });
      (record.reviews ??= []).push({ action: 'correction-request', by: user.id, at: now,
        note: 'Attendance correction request ' + input.decision + '.' });
      enqueueAgentNotification(data, adminMail, record.id, now, 'Attendance correction decision', [
        'Your attendance correction for ' + record.day + ' was ' + input.decision + '.',
        'Open SFL-portal to view your attendance record.'
      ]);
    });
    return json(res, {});
  }
  if (route === '/api/decide-emergency-logout') {
    requireInput(validDay(input.day) && typeof input.id === 'string' && ['approved', 'declined'].includes(input.decision),
      'Choose Approve or Decline for a valid request.');
    await store.update(data => {
      const request = data.records[key(input.id, input.day)]?.emergencyLogout;
      requireInput(request?.status === 'pending', 'This request is no longer pending.', 409);
      Object.assign(request, { status: input.decision, decidedAt: now, decidedBy: user.id });
      enqueueAgentNotification(data, adminMail, input.id, now, 'Emergency logout decision', [
        'Your emergency logout request for ' + input.day + ' was ' + input.decision + '.',
        'Open SFL-portal to view your shift status.'
      ]);
    });
    return json(res, {});
  }
  if (route === '/api/agents') {
    requireInput(!managerLogin || normalizeUsername(input.id) !== managerLogin, 'That work email is reserved.', 409);
    return json(res, await createAccount(store, input, input.role ?? 'agent'));
  }
  if (route === '/api/approve-agent') {
    await store.update(data => {
      const account = data.users.find(item => item.id === input.id && item.role === 'agent');
      requireInput(account && account.registeredAt != null, 'Registration request was not found.', 404);
      if (pendingApproval(account)) {
        account.approvedAt = now;
        account.approvedBy = user.id;
        enqueueAgentNotification(data, adminMail, account.id, now, 'Registration approved', [
          'Your Sports For Life attendance account is ready.',
          'Sign in to SFL-portal with your work email and the portal password you chose.'
        ]);
      }
    });
    return json(res, {});
  }
  if (route === '/api/trial') {
    requireInput(validDay(input.start) && validDay(input.live) &&
      at(input.live, '00:00') - at(input.start, '00:00') === 7 * 24 * hour,
      'The go-live date must be seven days after the trial starts.');
    await store.update(data => { data.trial = { start: input.start, live: input.live }; });
    return json(res, {});
  }
  requireInput(route === '/api/review', 'Endpoint unavailable.', 404);
  requireInput(validDay(input.day) && state.users.some(item =>
    item.role === 'agent' && item.id === input.id && !pendingApproval(item)),
    'Choose an agent and a valid date.');
  const note = typeof input.note === 'string' && input.note.trim();
  requireInput(note && note.length <= 1000, 'Enter a review note of up to 1,000 characters.');
  await store.update(data => {
    const review = { action: input.action, value: input.value, note, at: now, by: user.id };
    if (input.action === 'roster-week') {
      const off = at(input.day, '00:00');
      const dayMs = 24 * hour;
      const sunday = off - new Date(input.day + 'T00:00:00Z').getUTCDay() * dayMs;
      requireInput(dayOf(sunday) >= dayOf(at(today, '00:00') -
        new Date(today + 'T00:00:00Z').getUTCDay() * dayMs), 'Choose this week or a later week.');
      const roster = Array.from({ length: 7 }, (_, index) => {
        const day = dayOf(sunday + index * dayMs);
        return data.records[key(input.id, day)] ?? newRecord(input.id, day);
      });
      requireInput(roster.find(record => record.day === input.day).disposition !== 'leave',
        'Choose a weekly off date that is not approved leave.');
      for (const record of roster) {
        if (record.disposition === 'leave') continue;
        const disposition = record.day === input.day ? 'off' : 'working';
        requireInput(record.day >= today || record.disposition === disposition ||
          (record.disposition == null && disposition === 'working' && record.start != null),
          'Use individual roster actions to review past dates before publishing this week.');
        if (record.disposition === disposition) continue;
        record.disposition = disposition;
        (record.reviews ??= []).push(review);
        data.records[key(input.id, record.day)] = record;
      }
      return;
    }
    const id = key(input.id, input.day);
    const record = data.records[id] ??= newRecord(input.id, input.day);
    if (input.action === 'working' || input.action === 'leave' || input.action === 'off') {
      requireInput(input.action !== 'leave' || record.start == null, 'A shift is already recorded for this day.');
      record.disposition = input.action;
    } else if (input.action === 'lunch-slot') {
      requireInput(/^(?:1[0-9]|2[0-3]):[0-5]\d$/.test(input.value) && input.value >= '13:00' &&
        input.value <= '15:00', 'Enter a lunch slot from 13:00 through 15:00.');
      record.lunchSlot = input.value;
    } else {
      requireInput(input.day <= today || input.action === 'approve', 'Choose today or an earlier date.');
      if (input.action === 'correct') correct(record, input, now);
      else if (input.action === 'approve' && exceptions.includes(input.value)) {
        record.approvals = [...new Set([...(record.approvals ?? []), input.value])];
      } else if (input.action === 'finding' && findings.includes(input.value)) {
        record.findings = [...new Set([...(record.findings ?? []), input.value])];
      } else requireInput(input.action === 'note', 'Choose a valid review action.');
    }
    (record.reviews ??= []).push(review);
  });
  return json(res, {});
}
