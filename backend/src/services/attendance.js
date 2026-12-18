import { at, dayOf, minutes } from '../utils/time.js';
import { labelLocation } from './location-labels.js';

export const breakTypes = { lunch: 40, beforeLunch: 10, afterLunch: 10 };
const minute = 60_000;
const inactivityTimeout = 90_000;
export const dailyBreakLimitMs = 60 * minute;

function attendanceCutoff(record, now) {
  return record.end ?? Math.min(now, at(record.day, '23:59') + minute);
}

function timeOutsideManualBreaks(record, intervals, cutoff) {
  if (record.start == null) return 0;
  return intervals.reduce((total, interval) => {
    const start = Math.max(interval.start, record.start);
    const end = Math.min(interval.end, cutoff);
    if (end <= start) return total;
    const overlap = record.breaks.reduce((sum, item) =>
      sum + Math.max(0, Math.min(end, item.end ?? cutoff) - Math.max(start, item.start)), 0);
    return total + end - start - overlap;
  }, 0);
}

export function unavailableIntervals(record, now) {
  const cutoff = attendanceCutoff(record, now);
  const entries = [...record.breaks, ...trackingGaps(record, now),
    ...(record.smartIdle ? record.distanceReviews ?? [] : []),
    ...(record.screenInactivity ?? []).map(i => ({
      start: i.start, end: i.end ?? (i.locked ? cutoff : i.lastSeen)
    }))];
  const merged = [];
  for (const item of entries.sort((a,b) => a.start - b.start)) {
    const start = Math.max(record.start, item.start);
    const end = Math.min(cutoff, item.end ?? cutoff);
    if (!(end > start)) continue;
    const last = merged.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else merged.push({start, end});
  }
  return merged;
}

export function screenInactivityMs(record, now) {
  const cutoff = attendanceCutoff(record, now);
  return timeOutsideManualBreaks(record, (record.screenInactivity ?? []).map(interval => ({
    start: interval.start, end: interval.end ?? (interval.locked ? cutoff : interval.lastSeen)
  })), cutoff);
}

function trackingGaps(record, now) {
  const tracking = record.screenTracking;
  if (!tracking) return [];
  const cutoff = attendanceCutoff(record, now);
  const gaps = [...tracking.gaps];
  const start = tracking.closedAt ?? tracking.lastSeen;
  if (tracking.closedAt != null || (!tracking.locked && cutoff - start > inactivityTimeout)) {
    gaps.push({ start, end: cutoff, reason: tracking.closedAt != null ? 'closed' : 'interrupted' });
  }
  return gaps.filter(gap => gap.end > Math.max(gap.start, record.start) && gap.start < cutoff)
    .map(gap => ({ ...gap, start: Math.max(gap.start, record.start), end: Math.min(gap.end, cutoff) }));
}

export function recordScreenTracking(record, state, now, tabId) {
  const tracking = record.screenTracking;
  if (tracking?.tabId && tracking.tabId !== tabId &&
    (state === 'closed' || (tracking.closedAt == null && now - tracking.lastSeen <= inactivityTimeout))) return;
  if (state === 'closed') {
    if (!tracking || tracking.closedAt != null) return;
    const expired = !tracking.locked && now - tracking.lastSeen > inactivityTimeout;
    if (expired) tracking.gaps.push({ start: tracking.lastSeen, end: now, reason: 'interrupted' });
    tracking.closedAt = now;
    delete tracking.locked;
    recordScreenInactivity(record, false, now);
    return;
  }
  if (!tracking) record.screenTracking = { lastSeen: now, gaps: [], tabId };
  else {
    tracking.gaps = trackingGaps(record, now);
    tracking.lastSeen = now;
    tracking.tabId = tabId;
    delete tracking.closedAt;
  }
  const locked = state === 'locked';
  record.screenTracking.locked = locked;
  recordScreenInactivity(record, locked || state === 'idle', now, locked);
}

export function totalBreakMs(record, now) {
  const cutoff = attendanceCutoff(record, now);
  return record.breaks.reduce((sum, item) => sum + (item.end ?? cutoff) - item.start, 0);
}

export function recordScreenInactivity(record, idle, now, locked = false) {
  const current = record.screenInactivity?.at(-1);
  if (current && current.end == null) {
    const expired = !current.locked && now - current.lastSeen > inactivityTimeout;
    if (expired || !idle) current.end = expired ? current.lastSeen : now;
    else {
      current.lastSeen = now;
      current.locked = locked;
      return;
    }
  }
  if (idle && record.start != null && record.end == null && !record.breaks.some(item => item.end == null)) {
    (record.screenInactivity ??= []).push({ start: now, lastSeen: now, locked });
  }
}

export function summarize(record, now, { includeProgress = false } = {}) {
  const { day, start, end, breaks, disposition, approvals = [] } = record;
  const cutoff = attendanceCutoff(record, now);
  const breakMs = totalBreakMs(record, now);
  const inactivityMs = screenInactivityMs(record, now);
  const breakLimitExceeded = breakMs > dailyBreakLimitMs;
  const gaps = trackingGaps(record, now);
  const untrackedMs = timeOutsideManualBreaks(record, gaps, cutoff);
  // Count only confirmed intervals through the last reading, never through the current clock.
  const distanceAwayMs = timeOutsideManualBreaks(record, record.distanceReviews ?? [], cutoff);
  const unavailable = unavailableIntervals(record, now).reduce((ms,i) => ms + i.end - i.start, 0);
  const productiveMs = start == null ? 0 : Math.max(0, cutoff - start - unavailable);
  const awayOnlyMs = Math.max(0, unavailable - breakMs - inactivityMs - untrackedMs);
  const lastIdle = record.screenInactivity?.at(-1);
  const flags = [];
  const flag = (code, condition) => {
    if (condition && !approvals.includes(code)) flags.push(code);
  };
  const emergencyApproved = record.emergencyLogout?.status === 'approved';
  const scheduled = disposition === 'working' ||
    (disposition == null && record.reviews?.some(review => review.action === 'working'));
  const missedAttendance = scheduled && start == null && day < dayOf(now);
  flag('Missed attendance', missedAttendance);
  if (start != null && disposition !== 'leave') {
    flag('Late login', start > at(day, '10:10'));
    flag('Early logout', !emergencyApproved && end != null && (end < at(day, '19:00') || productiveMs < 480 * minute));
    flag('Missed logout', end == null && day < dayOf(now));
    flag('Productive hours below 8', !emergencyApproved && end != null && productiveMs < 480 * minute);
    flag('Excess break time', breakLimitExceeded || breaks.some(item =>
      (item.end ?? cutoff) - item.start > breakTypes[item.type] * minute));
    flag('Restricted break window', breaks.some(item =>
      item.start < at(day, '10:30') || (item.end ?? cutoff) > at(day, '18:30')));
    flag('Worked on rostered day off', disposition === 'off');
  }
  for (const finding of record.findings ?? []) flag(finding, true);
  const status = end != null ? 'Logged out' :
    missedAttendance ? (flags.includes('Missed attendance') ? 'Missed attendance' : 'Excused') :
    start == null ? (disposition === 'working' ? 'Not started' : disposition ?? 'Not started') :
    day < dayOf(now) ? 'Incomplete' : breaks.some(item => item.end == null) ? 'On break' : 'Working';
  const progress = {};
  if (includeProgress) {
    const remainingMs = Math.max(0, 480 * minute - productiveMs);
    const earliest = at(day, '19:00');
    const expected = Math.max(earliest, cutoff + remainingMs);
    progress.shiftProgress = {
      productiveMs, breakMs, inactivityMs, untrackedMs, awayOnlyMs, remainingMs,
      interrupted: gaps.at(-1)?.end === cutoff && record.screenTracking?.lastSeen < cutoff,
      allowanceMs: dailyBreakLimitMs - breakMs,
      expected: start == null || end != null ? null : expected,
      afterHours: cutoff >= earliest,
      onTime: start != null && start <= at(day, '10:10'),
      ready: start != null && end == null && expected <= cutoff && status !== 'On break',
      tracked: Boolean(record.screenTracking || record.screenInactivity?.length)
    };
  }
  return { ...record, ...progress, status, flags, breakMinutes: minutes(breakMs), breakLimitExceeded,
    awayOnlySeconds: Math.floor(awayOnlyMs / 1000), distanceAwaySeconds: Math.floor(distanceAwayMs / 1000),
    breakWarningDue: breakMs >= 50 * minute,
    inactivitySeconds: Math.floor(inactivityMs / 1000),
    trackingGaps: gaps, untrackedSeconds: Math.floor(untrackedMs / 1000),
    inactivityActive: status === 'Working' && lastIdle?.end == null && Boolean(lastIdle) &&
      (lastIdle.locked || now - lastIdle.lastSeen <= inactivityTimeout),
    breakTimeCritical: breakMs > dailyBreakLimitMs + 5 * minute,
    loginLocation: labelLocation(record.loginLocation, record.workMode),
    logoutLocation: labelLocation(record.logoutLocation, record.workMode),
    productiveMinutes: status === 'Incomplete' ? null : minutes(productiveMs) };
}

export function changeStatus(record, action, type, now) {
  const active = record.breaks.find(item => item.end == null);
  if (action === 'login' && record.start == null && record.disposition !== 'leave') {
    record.start = now;
    record.smartIdle = true;
  }
  else if (action === 'break-start' && record.start != null && record.end == null && !active &&
    Object.hasOwn(breakTypes, type) && !record.breaks.some(item => item.type === type)) {
    recordScreenInactivity(record, false, now);
    record.breaks.push({ type, start: now });
  } else if (action === 'break-end' && active) active.end = now;
  else if (action === 'logout' && record.start != null && record.end == null && !active) {
    recordScreenInactivity(record, false, now);
    record.end = now;
  }
  else throw new Error('That action is unavailable for the current attendance status.');
}
