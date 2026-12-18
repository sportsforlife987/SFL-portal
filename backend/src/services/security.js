import {createHmac, randomBytes, createHash, timingSafeEqual} from 'node:crypto';

export function audit(data, actor, action, target, at) {
  const events = data.securityEvents ??= [];
  events.push({actor,action,target,at});
  if (events.length > 5000) events.splice(0,events.length-5000);
}

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function newSecret() {
  return Array.from(randomBytes(32), n => alphabet[n & 31]).join('');
}
export function totp(secret, step) {
  const bits = [...secret].map(c => alphabet.indexOf(c).toString(2).padStart(5,'0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b,2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1',key).update(counter).digest();
  return String((h.readUInt32BE(h[19]&15) & 0x7fffffff)%1000000).padStart(6,'0');
}
const hash = value => createHash('sha256').update(value).digest('hex');

// Called inside the same database transaction as session creation.
export function managerFactor(data, account, input, now) {
  const id = account.id;
  if (account.factorBlock > now) return {error:'Try again after 15 minutes.',status:429};
  const enrolled = !!account.factorSecret;
  if (!input.factor) {
    if (enrolled) return {challenge:true};
    const setup = account.factorSetup = {secret:newSecret(),until:now+600000,nonce:randomBytes(24).toString('hex')};
    return {challenge:true, setup:setup.secret, nonce:setup.nonce};
  }
  const setup = account.factorSetup;
  if (!enrolled && (!setup || setup.nonce!==input.nonce || setup.until <= now))
    return {error:'Setup expired. Restart sign-in.',status:401};
  const code = typeof input.factor === 'string' ? input.factor.trim() : '';
  const step = Math.floor(now/30000);
  const matched = /^\d{6}$/.test(code) && [step,step-1,step+1].find(n =>
    n > (account.factorStep ?? -1) && timingSafeEqual(Buffer.from(code),Buffer.from(totp(account.factorSecret ?? setup.secret,n))));
  const recovery = enrolled && account.recovery?.includes(hash(code));
  if (!matched && !recovery) {
    account.factorFailures = (account.factorFailures ?? 0)+1;
    if (account.factorFailures>=5) {
      account.factorBlock = now+900000;
      account.factorFailures=0;
    }
    audit(data,id,'Manager verification failed',id,now);
    return {error:'Invalid or already used verification code.',status:401};
  }
  account.factorFailures=0;
  if (recovery) {
    account.recovery = account.recovery.filter(v=>v!==hash(code));
    audit(data,id,'Recovery code used',id,now);
  } else account.factorStep=matched;
  if (!enrolled) {
    account.factorSecret=setup.secret;
    delete account.factorSetup;
    const codes=Array.from({length:8},()=>randomBytes(10).toString('hex'));
    account.recovery=codes.map(hash);
    audit(data,id,'Authenticator enrolled',id,now);
    return {codes};
  }
  return {};
}
