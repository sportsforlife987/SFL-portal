import { createHash, randomBytes, randomInt } from 'node:crypto';
import { credentials, matches } from '../models/store.js';
import { compareDevices, proximityProof } from './device-distance.js';

import { audit } from './security.js';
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
  check(user, 'Sign in again.',401);
  check(input.action === 'register' && input.consent === 'yes', 'Confirm automatic shift location sharing first.',400);
  check(!user.devices, 'Ask your manager to revoke your existing pair before replacing it.',409);
  if (!(user.codeWindow?.until > now)) user.codeWindow={count:0,until:now+900000};
  check(user.codeWindow.count < 5,'Too many requests. Try again in 15 minutes.',429);
  user.codeWindow.count++;
  delete data.registrationVerifier;
  delete user.deviceAttempts;
  if (!key) {
    const raw = randomBytes(32).toString('hex');
    res.setHeader('Set-Cookie','sfl_laptop=' + raw + '; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000' + (secure ? '; Secure' : ''));
    key = digest(raw);
  }
  check(!data.users.some(u => u.id !== id && !u.removedAt && u.devices?.browser === key),
    'This browser is linked to another account.');
  const requestId = randomBytes(16).toString('hex');
  const code=String(randomInt(10000000,100000000));
  user.pendingDevices = { browser:key, requestId, verifier:credentials(code), attempts:0, until:now+600000 };
  audit(data,id,'Pairing code issued',id,now);
  return {requestId,id:user.id,code};
}

export function claimPhone(data, id, pin, now) {
  const user = data.users.find(u => !u.removedAt && u.id === id);
  const pending = user?.pendingDevices;
  const failure = { error: 'Check the account, setup code and pending laptop request.' };
  check(pending?.requestId && pending.verifier && pending.until > now, failure.error, 401);
  if (!matches(pin, pending.verifier)) {
    audit(data,id,"Pairing verification failed",id,now);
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
  audit(data,id,'Phone paired',id,now);
  return { secret: value };
}

export function phoneUpdate(data, input, today, now, validate, enabled, onReading) {
  const hash = digest(input.secret);
  const user = data.users.find(u => !u.removedAt && u.devices?.phone === hash);
  check(user, 'Pair again.', 401);
  const laptop = Object.values(data.sessions).find(s => s.id === user.id && s.expires > now &&
    s.distance?.auto && s.distance.day === today && s.distance.browser === user.devices.browser);
  if (input.action === 'stop') {
    audit(data,user.id,'Phone unpaired',user.id,now);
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
  pair.battery = Number.isInteger(input.battery) && input.battery >= 0 && input.battery <= 100 ? input.battery : null;
  pair.radioReady = input.bluetoothReady === true;
  pair.status = compareDevices(pair, point, now, shift);
  if (!pair.test) onReading?.(user, pair);
  if (pair.test) pair.phoneAccuracy = Math.ceil(point.accuracy);
  return { status: pair.status };
}
