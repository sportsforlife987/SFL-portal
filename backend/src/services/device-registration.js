import { createHash, randomBytes } from 'node:crypto';
import { credentials, matches } from '../models/store.js';
import { compareDevices, proximityProof } from './device-distance.js';

// Only used until the manager rotates the setup code. Never sent to clients.
const initialVerifier = {"salt":"d79bd979c96510d6b676cb6016d6b2b3","hash":"17efe6545aec7686efb27115b8e97092d53a516e7a21bf6f9c2cc0494d5696d1e52c176f67bafa8ecce81c386b63eda30f7baf75b3c10ad8e663c629b43f91a8"};
const digest = value => createHash('sha256').update(value).digest('hex');
function check(ok, message, status = 409) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

export function browserKey(req) {
  const raw = /(?:^|;\s*)sfl_laptop=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1];
  return raw && digest(raw);
}
export function isRegistered(user, key) {
  return Boolean(key && user?.devices?.browser === key);
}
export function deviceState(user, key) {
  return { registered: !!user.devices, here: isRegistered(user, key) };
}

export function setupDevice(data, id, key, res, secure, now, input) {
  const user = data.users.find(u => u.id === id && !u.removedAt);
  const rotate = input.action === 'rotate';
  check(user && (!rotate || (user.id === 'manager' && user.role === 'manager')), 'Manager access required.', 403);
  const attempts = user.deviceAttempts;
  check(!attempts || now >= attempts.until || attempts.count < 5, 'Too many attempts. Try again in 15 minutes.', 429);
  if (typeof input.pin !== 'string' || input.pin.length > 128 ||
      !matches(input.pin, data.registrationVerifier ?? initialVerifier)) {
    if (!attempts || now >= attempts.until) user.deviceAttempts = { count: 0, until: now + 900000 };
    user.deviceAttempts.count++;
    return { error: 'Incorrect registration code.' };
  }
  delete user.deviceAttempts;
  if (rotate) {
    check(typeof input.next === 'string' && input.next.length >= 8 && input.next.length <= 128 &&
      input.next === input.confirm && input.next !== input.pin, 'Choose a different code of at least 8 characters and confirm it.', 400);
    data.registrationVerifier = credentials(input.next);
    for (const u of data.users) delete u.pendingDevices;
    return { rotated: true };
  }
  check(input.action === 'register' && input.consent === 'yes', 'Confirm automatic shift location sharing first.', 400);
  if (!key) {
    const raw = randomBytes(32).toString('hex');
    res.setHeader('Set-Cookie','sfl_laptop=' + raw + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000' + (secure ? '; Secure' : ''));
    key = digest(raw);
  }
  check(!data.users.some(u => u.id !== id && !u.removedAt && u.devices?.browser === key),
    'This browser is linked to another account.');
  const requestId = randomBytes(16).toString('hex');
  user.pendingDevices = { browser: key, requestId, attempts: 0, until: now + 600000 };
  return { requestId, id: user.id };
}

export function claimPhone(data, id, pin, now) {
  const user = data.users.find(u => !u.removedAt && u.id === id);
  const pending = user?.pendingDevices;
  const failure = { error: 'Check the account, setup code and pending laptop request.' };
  check(pending?.requestId && pending.until > now, failure.error, 401);
  if (!matches(pin, data.registrationVerifier ?? initialVerifier)) {
    if (++pending.attempts >= 5) delete user.pendingDevices;
    return failure;
  }
  const { browser, requestId } = pending;
  check(!data.users.some(u => u.id !== user.id && !u.removedAt && u.devices?.browser === browser),
    'This browser is already linked to another account.');
  const value = randomBytes(32).toString('hex');
  user.devices = { browser, requestId, phone: digest(value), approvedAt: now };
  delete user.pendingDevices;
  for (const s of Object.values(data.sessions)) if (s.id === user.id) delete s.distance;
  return { secret: value };
}

export function phoneUpdate(data, input, today, now, validate, enabled) {
  const hash = digest(input.secret);
  const user = data.users.find(u => !u.removedAt && u.devices?.phone === hash);
  check(user, 'Pair again.', 401);
  const laptop = Object.values(data.sessions).find(s => s.id === user.id && s.expires > now &&
    s.distance?.auto && s.distance.day === today && s.distance.browser === user.devices.browser);
  if (input.action === 'stop') {
    delete user.devices;
    if (laptop) delete laptop.distance;
    return { stopped: true };
  }
  const pair = laptop?.distance;
  const shift = pair?.test ?? data.records[user.id + '/' + today];
  const ready = Boolean(enabled && pair && now - pair.fix.at <= 45000 &&
    (!pair.test || now < pair.test.start + 1800000) && shift?.start != null &&
    shift.end == null && !shift.breaks.some(b => b.end == null));
  if (input.action === 'status' || !ready) return ready ?
    { active: true, bluetoothProof: proximityProof(pair, now) } : { active: false };
  const point = validate(input.location);
  check(Number.isFinite(input.at) && input.at > (pair.phoneAt ?? 0) && Math.abs(now - input.at) <= 30000,
    'Fresh reading required.', 400);
  if (input.at - pair.phoneAt > 45000) {
    delete pair.separation;
    delete pair.candidate;
  }
  pair.phoneAt = input.at;
  pair.radioReady = input.bluetoothReady === true;
  pair.status = compareDevices(pair, point, now, shift);
  if (pair.test) pair.phoneAccuracy = Math.ceil(point.accuracy);
  return { status: pair.status };
}
