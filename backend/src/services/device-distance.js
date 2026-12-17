import { distanceMetres } from './location-labels.js';
import { createHmac, randomBytes } from 'node:crypto';

// A GATT read identifies the active phone without broadcasting a stable identifier.
export function proximityProof(pair, now) {
  if (!pair.radioKey) return;
  return createHmac('sha256', pair.radioKey).update(String(Math.floor(now / 30000)))
    .digest('hex').slice(0, 32);
}

export function updateProximity(pair, input, now) {
  pair.radioKey ??= randomBytes(32).toString('hex');
  if (!input.bluetooth) {
    if (pair.bluetooth) {
      delete pair.separation;
      delete pair.candidate;
      delete pair.status;
    }
    delete pair.bluetooth;
    delete pair.verified;
    return;
  }
  const was = pair.bluetooth;
  const { proof, disconnected, activity } = input.bluetooth;
  pair.activity = ['active','idle','locked'].includes(activity) ? activity : 'unknown';
  if (typeof proof === 'string' && [0, 30000].some(age => proof === proximityProof(pair, now - age))) {
    pair.bluetooth = 'Nearby';
    pair.verified = true;
  } else if (proof) {
    pair.bluetooth = 'Unverified phone';
    delete pair.verified;
  } else if (disconnected === true && pair.verified) {
    pair.bluetooth = 'Disconnected';
  } else {
    pair.bluetooth = 'Unavailable';
  }
  if (was !== pair.bluetooth) {
    delete pair.separation;
    delete pair.candidate;
    delete pair.status;
  }
  if (pair.activity === 'active' || pair.activity === 'unknown') {
    if (pair.separation) delete pair.status;
    delete pair.separation;
  }
  if (pair.activity === 'unknown') delete pair.candidate;
}

function radioLabel(pair) {
  if (pair.bluetooth === 'Disconnected' && !pair.radioReady) return 'Unavailable';
  return pair.bluetooth;
}

export function distanceStatus(pair, now) {
  if (!pair || pair.test) return;
  if (!pair.auto && !pair.secret) return;
  const expires = Math.min(pair.fix.at, pair.phoneAt ?? 0) + 45000;
  if (now >= expires) return { label: pair.bluetooth ? 'Unable to verify' : 'No recent reading' };
  const signals = pair.bluetooth ? { bluetooth: radioLabel(pair), activity: pair.activity } : {};
  const run = pair.separation;
  if (!run) return { label: pair.status ?? 'Checking location', expires, ...signals };
  return { label: run.last - run.start >= 300000 ? 'Time away' : 'Over 15 m',
    start: run.start, expires, ...signals };
}

// Only the latest laptop fix is needed. Never add device coordinates to a review.
export function compareDevices(pair, point, now, shift) {
  const fix = pair.fix;
  const previous = pair.separation;
  const candidate = pair.candidate;
  delete pair.candidate;
  delete pair.separation;
  const lastBreak = shift.breaks.at(-1);
  const since = Math.max(shift.start, lastBreak?.end ?? 0);
  if (!fix || fix.at < since || now - fix.at > 45000 ||
      (lastBreak && lastBreak.end == null) || shift.end != null) return 'Waiting for fresh readings';
  const distance = distanceMetres(fix, point);
  const uncertainty = point.accuracy + fix.accuracy;
  if (pair.bluetooth) {
    const radio = radioLabel(pair);
    if (radio === 'Nearby') {
      if (distance - uncertainty > 15) return 'Possible GPS error';
      return pair.activity === 'active' ? 'Working' : 'Phone nearby';
    }
    if (radio !== 'Disconnected' || pair.activity === 'unknown') return 'Unable to verify';
    if (distance - uncertainty > 15 && pair.activity === 'active') {
      // IdleDetector reports "idle" only after five minutes. Keep GPS evidence
      // separately and never count it while the laptop is still active.
      const start = candidate && candidate.start >= since && now - candidate.last <= 45000 ?
        candidate.start : now;
      pair.candidate = { start, last: now };
      return 'Laptop active · check location';
    }
  }
  if (distance - uncertainty <= 15) {
    return distance + uncertainty <= 15 ? 'Within 15 m' : 'Location too imprecise';
  }
  const continuing = previous && previous.start >= since &&
    now - previous.last <= 45000 && previous.last <= now;
  const idleEvidence = pair.bluetooth && pair.activity === 'idle' && candidate &&
    candidate.start >= since && now - candidate.last <= 45000;
  const run = pair.separation = continuing ? previous :
    { start: idleEvidence ? Math.max(candidate.start, now - 300000) : now };
  run.last = now;
  if (now - run.start < 300000) return 'Over 15 m · checking duration';
  const events = shift.distanceReviews ??= [];
  if (!continuing || events.at(-1)?.start !== run.start) events.push({ start: run.start });
  events.at(-1).end = now;
  if (pair.bluetooth) events.at(-1).bluetoothConfirmed = true;
  return 'Time away · phone and laptop more than 15 m apart';
}
