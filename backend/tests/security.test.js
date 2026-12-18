import test from 'node:test';
import assert from 'node:assert/strict';
import {managerFactor,totp,audit} from '../src/services/security.js';
import {setupDevice,claimPhone} from '../src/services/device-registration.js';

test('TOTP matches the six-digit suffix of RFC 6238 SHA-1 test vectors',()=>{
  const key='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totp(key,1),'287082');
  assert.equal(totp(key,Math.floor(1111111109/30)),'081804');
});

test('manager enrollment expires, replay is refused and recovery codes are single-use',()=>{
  const data={},account={id:'manager'},now=1800000000000;
  const start=managerFactor(data,account,{},now);
  const attempt={factor:totp(start.setup,now/30000),nonce:start.nonce};
  assert.equal(managerFactor(data,account,attempt,now+600000).status,401);
  const {codes}=managerFactor(data,account,attempt,now);
  assert.equal(codes.length,8);
  assert.equal(managerFactor(data,account,attempt,now).status,401);
  assert.equal(managerFactor(data,account,{},now).setup,undefined);
  assert.deepEqual(managerFactor(data,account,{factor:codes[0]},now),{});
  assert.equal(managerFactor(data,account,{factor:codes[0]},now).status,401);
  assert.ok(!JSON.stringify(account).includes(codes[0]));
  for(let i=0;i<4;i++) managerFactor(data,account,{factor:'invalid'},now);
  assert.equal(managerFactor(data,account,{factor:codes[1]},now).status,429);
  assert.deepEqual(managerFactor(data,account,{factor:codes[1]},now+900001),{});
});

test('one-time pairing expires, replaces previous requests, and locks after five wrong codes',()=>{
  const data={users:[{id:'a'},{id:'b'}],sessions:{}};
  const issue=(id,now)=>setupDevice(data,id,id,{},true,now,{action:'register',consent:'yes'});
  const first=issue('a',0);
  assert.throws(()=>claimPhone(data,'b',first.code,1),{status:401});
  assert.throws(()=>claimPhone(data,'a',first.code,600000),{status:401});
  const second=issue('a',600001);
  assert.equal(data.users[0].pendingDevices.requestId,second.requestId);
  assert.ok(!JSON.stringify(data.users[0].pendingDevices).includes('"'+second.code+'"'));
  for(let i=0;i<5;i++) assert.ok(claimPhone(data,'a','00000000',600002).error);
  assert.throws(()=>claimPhone(data,'a',second.code,600003),{status:401});
  const last=issue('a',600004);
  assert.ok(claimPhone(data,'a',last.code,600005).secret);
  assert.throws(()=>claimPhone(data,'a',last.code,600006),{status:401});
  assert.throws(()=>issue('a',600007),{status:409});
  assert.ok(!JSON.stringify(data.securityEvents).includes(last.code));
});

test('security log retention is bounded',()=>{
  const state={};
  for(let i=0;i<5010;i++)audit(state,'manager','review','agent',i);
  assert.equal(state.securityEvents.length,5000);
  assert.equal(state.securityEvents[0].at,10);
});
