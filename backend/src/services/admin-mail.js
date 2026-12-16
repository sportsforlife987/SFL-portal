import { randomUUID } from 'node:crypto';
import { at, dayOf } from '../utils/time.js';
import { dailyBreakLimitMs, screenInactivityMs, summarize, totalBreakMs } from './attendance.js';
import { sendGmail } from './gmail-mail.js';

const deliveryWindow = config => (config.provider === 'gmail' ? 47 : 23) * 60 * 60_000;
const dateTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium'
});
const emailAddress = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i;
const agentAddress = email => emailAddress.test(email ?? '') && email.endsWith('@sportsforlife.in');

export function mailConfig(env) {
  const productionAdmin = env.VERCEL_ENV === 'production' ? 'roopesh.kumar@sportsforlife.in' : undefined;
  const to = env.ATTENDANCE_ADMIN_EMAIL?.trim() || productionAdmin;
  const copy = env.ATTENDANCE_ADMIN_COPY?.trim();
  const copies = [copy, productionAdmin].filter(address => emailAddress.test(address ?? '') &&
    address.toLowerCase() !== to?.toLowerCase());
  const cc = [...new Set(copies.map(address => address.toLowerCase()))].join(', ') || undefined;
  const from = env.ATTENDANCE_MAIL_FROM?.trim();
  const apiKey = env.RESEND_API_KEY?.trim();
  if (!emailAddress.test(to ?? '') || !emailAddress.test(from ?? '')) return null;
  const provider = env.ATTENDANCE_MAIL_PROVIDER?.trim() || 'resend';
  if (provider === 'gmail') {
    const clientId = env.GMAIL_CLIENT_ID?.trim();
    const clientSecret = env.GMAIL_CLIENT_SECRET?.trim();
    const refreshToken = env.GMAIL_REFRESH_TOKEN?.trim();
    return clientId && clientSecret && refreshToken ? { provider, to, cc, from, clientId, clientSecret, refreshToken } : null;
  }
  if (provider !== 'resend' || !apiKey) return null;
  return { to, cc, from, apiKey };
}

function enqueue(data, config, user, time, subject, details, recipient) {
  const id = randomUUID();
  (data.adminMail ??= {})[id] = {
    id, provider: config.provider ?? 'resend', from: config.from, to: recipient ?? config.to,
    adminNotice: recipient == null, nextAttempt: time, attempts: 0,
    subject: 'SFL-portal · ' + subject,
    text: [
      ...(user ? ['Agent: ' + user.name + ' (' + user.id + ')', 'City: ' + user.city] : []),
      ...details
    ].join('\n')
  };
}

export async function enqueueDailyAttendance(store, config, now = Date.now()) {
  const day = dayOf(now);
  if (now < at(day, '21:00') || (await store.read()).dailyAttendanceDay === day) return;
  await store.update(data => {
    if (data.dailyAttendanceDay === day) return;
    const agents = data.users.filter(user => user.role === 'agent' && !user.removedAt &&
      (user.registeredAt == null || user.approvedAt != null));
    const details = [];
    const counts = new Map();
    let productive = 0;
    let started = 0;
    for (const agent of agents) {
      const record = data.records[agent.id + '/' + day];
      const row = record && summarize(record, now);
      const status = { off: 'Rostered off', leave: 'Approved leave', 'Not started': 'Not logged in' }[row?.status] ??
        (row?.start == null ? 'Not logged in' : row.end == null ? 'Open shift' : 'Logged out');
      counts.set(status, (counts.get(status) ?? 0) + 1);
      details.push(agent.name + ' (' + agent.id + ') — ' + status);
      if (row?.start == null) continue;
      started++;
      productive += row.productiveMinutes;
      details.push('Productive: ' + row.productiveMinutes + ' min | Breaks: ' + duration(totalBreakMs(record, now)) +
        ' | Screen inactivity: ' + (row.screenTracking || row.screenInactivity?.length ? duration(row.inactivitySeconds * 1000) : 'Not tracked') +
        ' | Tracking gaps: ' + (row.screenTracking ? duration(row.untrackedSeconds * 1000) : 'Not tracked'));
      if (row.flags.length) details.push('Flags: ' + row.flags.join(', '));
      details.push('');
    }
    enqueue(data, config, null, now, 'Daily team attendance (' + day + ')', [
      'As of ' + dateTime.format(now) + ' IST', 'Total agents: ' + agents.length,
      ...Array.from(counts, ([status, count]) => status + ': ' + count),
      'Average productive time per started shift: ' + (started ? duration(Math.round(productive / started) * 60000) : 'No shifts'),
      'Open shifts show provisional totals.', '', ...details
    ]);
    data.dailyAttendanceDay = day;
  });
}

export async function enqueueWeeklyAttendance(store, config, now = Date.now()) {
  const dayMs = 86_400_000;
  const today = dayOf(now);
  const sunday = at(today, '00:00') - new Date(today + 'T00:00:00Z').getUTCDay() * dayMs;
  if (now < sunday + 9 * 3_600_000) return;
  const from = dayOf(sunday - 7 * dayMs);
  const through = dayOf(sunday - dayMs);
  if (((await store.read()).weeklyAttendanceThrough ?? '') >= through) return;

  await store.update(data => {
    if ((data.weeklyAttendanceThrough ?? '') >= through) return;
    const recordsByAgent = new Map();
    for (const record of Object.values(data.records)) {
      if (record.day < from || record.day > through) continue;
      if (!recordsByAgent.has(record.id)) recordsByAgent.set(record.id, []);
      recordsByAgent.get(record.id).push(summarize(record, now));
    }
    const agents = data.users.filter(user => user.role === 'agent' &&
      (user.registeredAt == null || user.approvedAt != null))
      .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const details = ['Attendance period: ' + from + ' through ' + through + ' (IST)', '',
      'Productive hours are totaled from completed shifts. Missed attendance counts scheduled workdays with no login.', ''];
    for (const agent of agents) {
      const rows = recordsByAgent.get(agent.id) ?? [];
      const completed = rows.filter(row => row.end != null);
      const productive = completed.reduce((sum, row) => sum + (row.productiveMinutes ?? 0), 0);
      details.push(agent.name + ' (' + agent.city + ')',
        'Completed shifts: ' + completed.length +
        ' | Productive time: ' + Math.floor(productive / 60) + 'h ' + productive % 60 + 'm' +
        ' | Missed attendance: ' + rows.filter(row => row.flags.includes('Missed attendance')).length +
        ' | Incomplete shifts: ' + rows.filter(row => row.status === 'Incomplete').length +
        ' | Late logins: ' + rows.filter(row => row.flags.includes('Late login')).length +
        ' | Approved leave days: ' + rows.filter(row => row.disposition === 'leave').length, '');
    }
    if (!agents.length) details.push('No approved agents.');
    enqueue(data, config, null, now, 'Weekly attendance summary (' + from + ' to ' + through + ')', details);
    data.weeklyAttendanceThrough = through;
  });
}

export function enqueueAgentNotification(data, config, id, now, subject, details) {
  if (config?.provider !== 'gmail' || !agentAddress(id)) return;
  const agent = data.users.find(user => user.id === id && user.role === 'agent' &&
    (user.registeredAt == null || user.approvedAt != null));
  if (agent) enqueue(data, config, agent, now, subject, details, id);
}

export function enqueueRegistration(data, config, user) {
  enqueue(data, config, user, user.registeredAt, 'New agent registration', [
    'Registered at: ' + dateTime.format(user.registeredAt) + ' IST',
    'Review the request in Team attendance under Registrations.'
  ]);
}

export function enqueuePatternReview(data, config, user, review) {
  const labels = { held: 'Held key', click: 'Repeated clicks', motion: 'Repeated pointer movements' };
  enqueue(data, config, user, review.flaggedAt, 'Portal activity needs review', [
    labels[review.kind] + ' detected for at least 15 minutes in the attendance portal.',
    'First observed: ' + dateTime.format(review.start) + ' IST',
    'Open the attendance report for the employee’s explanation. This flag does not change attendance totals.'
  ]);
}

export function notifyAdditionalDevice(data, config, user, now) {
  const details = ['Another browser or device signed in while an existing session was active.',
    'Sign-in time: ' + dateTime.format(now) + ' IST',
    'If this was unexpected, contact the portal administrator.'];
  enqueue(data, config, user, now, 'Multiple active sign-ins', details);
  enqueueAgentNotification(data, config, user.id, now, 'New browser or device sign-in', details);
}

export function enqueueShiftLogin(data, config, user, record) {
  const late = record.start > at(record.day, '10:10');
  enqueue(data, config, user, record.start, late ? 'Late shift login' : 'Shift login', [
    'Shift login: ' + dateTime.format(record.start) + ' IST',
    'Status: ' + (late ? 'Late for shift' : 'On time')
  ]);
}

const breakNames = { beforeLunch: 'Before lunch', lunch: 'Lunch', afterLunch: 'After lunch' };

function duration(ms) {
  const seconds = Math.floor(ms / 1000);
  return Math.floor(seconds / 3600) + 'h ' + Math.floor(seconds / 60) % 60 + 'm ' + seconds % 60 + 's';
}

export function enqueueLateReason(data, config, user, record, now) {
  enqueue(data, config, user, now, 'Late login reason', [
    'Shift login: ' + dateTime.format(record.start) + ' IST',
    'Submitted at: ' + dateTime.format(now) + ' IST',
    'Reason: ' + record.lateReason
  ]);
}

export function enqueueBreakNotice(data, config, user, record, now) {
  const item = record.breaks.at(-1);
  const ended = item.end != null;
  enqueue(data, config, user, now, ended ? 'Break ended' : 'Break started', [
    'Break: ' + breakNames[item.type],
    'Started: ' + dateTime.format(item.start) + ' IST',
    ...(ended ? ['Ended: ' + dateTime.format(item.end) + ' IST',
      'Duration: ' + duration(item.end - item.start)] : []),
    'Total break time so far: ' + duration(totalBreakMs(record, now))
  ]);
}

export function enqueueShiftLogout(data, config, user, record) {
  const row = summarize(record, record.end);
  const tracked = record.screenTracking || record.screenInactivity?.length;
  enqueue(data, config, user, record.end, 'Shift logout and daily summary', [
    'Shift login: ' + dateTime.format(record.start) + ' IST',
    'Shift logout: ' + dateTime.format(record.end) + ' IST',
    'Total shift time: ' + duration(record.end - record.start),
    'Productive time: ' + Math.floor(row.productiveMinutes / 60) + 'h ' + row.productiveMinutes % 60 + 'm',
    'Total break time (' + record.breaks.length + '): ' + duration(totalBreakMs(record, record.end)),
    ...record.breaks.map(item => '  ' + breakNames[item.type] + ': ' + duration(item.end - item.start)),
    'Screen inactivity: ' + (tracked ? duration(row.inactivitySeconds * 1000) : 'Not tracked'),
    'Tracking gaps: ' + (record.screenTracking ? duration(row.untrackedSeconds * 1000) : 'Not tracked'),
    ...(record.lateReason ? ['Late login reason: ' + record.lateReason] : []),
    ...(row.flags.includes('Early logout') ? ['Status: Early logout'] : []),
    ...(record.workMode === 'office' ? ['Office location: ' +
      (row.logoutLocation?.withinOfficeRadius ? 'Within radius' : 'Unverified — review required')] : [])
  ]);
}

export function enqueueEmergencyLogout(data, config, user, record, now) {
  enqueue(data, config, user, now, 'Emergency logout request', [
    'Shift date: ' + record.day,
    'Requested at: ' + dateTime.format(now) + ' IST',
    'Open the SFL-portal manager dashboard to review the request.'
  ]);
}

function exceededBreakLimit(record, now) {
  return record.breakLimitAlertAt == null && totalBreakMs(record, now) > dailyBreakLimitMs;
}

export function enqueueBreakLimitAlert(data, config, user, record, now) {
  if (!exceededBreakLimit(record, now)) return;
  const seconds = Math.ceil(totalBreakMs(record, now) / 1000);
  record.breakLimitAlertAt = now;
  enqueue(data, config, user, now, 'Break limit exceeded', [
    'Shift date: ' + record.day,
    'Observed at: ' + dateTime.format(now) + ' IST',
    'Total break time: ' + Math.floor(seconds / 60) + ' min ' + seconds % 60 + ' sec',
    'Daily allowance: 60 min'
  ]);
}

function pendingIdleAlerts(record, now) {
  const elapsed = screenInactivityMs(record, now);
  return [30, 60].filter(minutes => elapsed > minutes * 60_000 && !record.idleAlerts?.[minutes]);
}

function breakWarningDue(record, now) {
  return !record.breakWarningAt && totalBreakMs(record, now) >= 50 * 60_000;
}

function productiveReminderDue(record, now) {
  return !record.productiveReminderAt && record.start != null && record.end == null &&
    now >= at(record.day, '18:00') && now < at(record.day, '19:15');
}

function reminderDue(record, now) {
  return !record.logoutReminderAt && record.end == null && now >= at(record.day, '19:15');
}

export function enqueueTimeAlerts(data, config, user, record, now) {
  if (breakWarningDue(record, now)) {
    record.breakWarningAt = now;
    enqueueAgentNotification(data, config, user.id, now, 'Break time reached 50 minutes', [
      'Your combined breaks on ' + record.day + ' have reached 50 minutes. The daily allowance is 60 minutes.'
    ]);
  }
  if (productiveReminderDue(record, now)) {
    record.productiveReminderAt = now;
    const remaining = 480 - summarize(record, now).productiveMinutes;
    if (remaining > 0) enqueueAgentNotification(data, config, user.id, now, 'Productive time remaining', [
      'As of ' + dateTime.format(now) + ' IST, you need ' + remaining + ' more productive minutes to reach 8 hours.',
      'Normal logout also requires 7 PM IST or later.'
    ]);
  }
  if (reminderDue(record, now)) {
    record.logoutReminderAt = now;
    enqueueAgentNotification(data, config, user.id, now, 'Your shift is still open', [
      'Your shift on ' + record.day + ' is still open. If you have finished work, log out of your shift before midnight IST.'
    ]);
  }
  enqueueBreakLimitAlert(data, config, user, record, now);
  for (const minutes of pendingIdleAlerts(record, now)) {
    (record.idleAlerts ??= {})[minutes] = now;
    enqueue(data, config, user, now, 'Screen idle time exceeded ' + minutes + ' minutes', [
      'Shift date: ' + record.day,
      'Observed at: ' + dateTime.format(now) + ' IST',
      'Total screen idle time: ' + (screenInactivityMs(record, now) / 60_000).toFixed(1) + ' minutes',
      'Recorded breaks are excluded from this total.'
    ]);
  }
}

export async function checkActiveShifts(store, config, now = Date.now()) {
  const today = dayOf(now);
  const yesterday = dayOf(now - 86_400_000);
  const needsAlert = record => record.end == null && record.start != null &&
    ((record.day === yesterday && !record.missedLogoutAlertAt && !record.approvals?.includes('Missed logout')) ||
    (record.day === today && (productiveReminderDue(record, now) || breakWarningDue(record, now) || reminderDue(record, now) ||
      exceededBreakLimit(record, now) || pendingIdleAlerts(record, now).length > 0)));
  if (!Object.values((await store.read()).records).some(needsAlert)) return;
  await store.update(data => {
    for (const record of Object.values(data.records).filter(needsAlert)) {
      const agent = data.users.find(user => user.id === record.id && user.role === 'agent');
      if (!agent) continue;
      if (record.day === yesterday) {
        record.missedLogoutAlertAt = now;
        const details = ['No shift logout was recorded for ' + record.day + '. Please review the attendance record.'];
        enqueue(data, config, agent, now, 'Missed shift logout', details);
        enqueueAgentNotification(data, config, agent.id, now, 'Missed shift logout', details);
      } else enqueueTimeAlerts(data, config, agent, record, now);
    }
  });
}

export async function deliverAdminMail(store, config, send = fetch, now = Date.now()) {
  const eligible = item => (item.provider ?? 'resend') === (config.provider ?? 'resend') &&
    (item.to === config.to || (config.provider === 'gmail' && agentAddress(item.to))) &&
    item.from === config.from && item.nextAttempt <= now;
  if (!Object.values((await store.read()).adminMail ?? {}).some(eligible)) return;

  const message = await store.update(data => {
    const item = Object.values(data.adminMail ?? {}).find(eligible);
    if (!item) return;
    if (item.firstAttempt != null && now - item.firstAttempt >= deliveryWindow(config)) {
      delete data.adminMail[item.id];
      console.error('SFL-portal admin email expired after delivery retries:', item.id);
      return;
    }
    item.firstAttempt ??= now;
    item.attempts++;
    item.nextAttempt = now + Math.min(60_000 * 2 ** (item.attempts - 1), 60 * 60_000);
    return item;
  });
  if (!message) return;

  const { id, from, to, subject, text } = message;
  const cc = message.adminNotice && to === config.to ? config.cc : undefined;
  try {
    const response = config.provider === 'gmail' ? await sendGmail(config, { ...message, cc }, send) :
      await send('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
      headers: {
        Authorization: 'Bearer ' + config.apiKey,
        'Content-Type': 'application/json',
        'Idempotency-Key': id
      },
      body: JSON.stringify({ from, to: [to], cc: cc?.split(', '), subject, text })
    });
    await response.body?.cancel();
    if (!response.ok) {
      console.error('SFL-portal admin email will retry after HTTP status', response.status, id);
      return;
    }
  } catch {
    console.error('SFL-portal admin email will retry after a connection error:', id);
    return;
  }
  await store.update(data => { delete data.adminMail[id]; });
  return true;
}
