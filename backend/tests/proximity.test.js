import test from 'node:test';
import assert from 'node:assert/strict';
import { proximityProof, updateProximity, compareDevices, distanceStatus } from '../src/services/device-distance.js';

function fixture() {
  const pair = { auto:true, radioReady:true };
  const shift = { start:0, breaks:[] };
  updateProximity(pair, {}, 0);
  function read(ms, metres, activity, signal) {
    const proof = signal === 'connected' ? proximityProof(pair, ms) : undefined;
    updateProximity(pair, {bluetooth:{ proof, activity, disconnected:signal === 'lost' }}, ms);
    pair.fix = { at:ms, latitude:0, longitude:0, accuracy:1 };
    pair.phoneAt = ms;
    pair.status = compareDevices(pair,{latitude:metres/111195, longitude:0, accuracy:1},ms,shift);
    return pair.status;
  }
  return {pair,shift,read};
}

test('nearby registered phone confirms presence or flags GPS disagreement', () => {
  const {pair,shift,read}=fixture();
  assert.equal(read(0,5,'active','connected'),'Working');
  for(let ms=20000;ms<=360000;ms+=20000) assert.equal(read(ms,50,'active','connected'),'Possible GPS error');
  assert.equal(shift.distanceReviews,undefined);
  assert.equal(distanceStatus(pair,405000).label,'Unable to verify');
});
test('Bluetooth loss requires prior verification and a working phone radio', () => {
  const {pair,read}=fixture();
  assert.equal(read(0,100,'idle','lost'),'Unable to verify');
  read(1000,5,'active','connected');
  pair.radioReady=false;
  assert.equal(read(2000,100,'idle','lost'),'Unable to verify');
  pair.radioReady=true;
  assert.equal(read(3000,100,'unknown','lost'),'Unable to verify');
  assert.equal(read(4000,100,'active','missing'),'Unable to verify');
});
test('continuous separation, disconnection and idle state flag once after five minutes', () => {
  const {shift,read}=fixture();
  read(0,5,'active','connected');
  for(let ms=20000;ms<=300000;ms+=20000) assert.match(read(ms,40,'idle','lost'),/checking duration/);
  assert.equal(shift.distanceReviews,undefined);
  assert.match(read(320000,100,'idle','lost'),/Time away/);
  read(340000,100,'idle','lost');
  read(360000,100,'idle','connected');
  assert.deepEqual(shift.distanceReviews,[{start:20000,end:340000,bluetoothConfirmed:true}]);
});
test('five-minute idle detector does not add a second five-minute wait', () => {
  const {shift,read}=fixture();
  read(0,5,'active','connected');
  for(let ms=20000;ms<=400000;ms+=20000) read(ms,100,'active','lost');
  assert.equal(shift.distanceReviews,undefined);
  read(420000,100,'idle','lost');
  assert.equal(shift.distanceReviews[0].start,120000);
});
test('stale and unrelated phone proofs are rejected', () => {
  const {pair}=fixture(), other=fixture();
  const proof=proximityProof(pair,0);
  updateProximity(other.pair,{bluetooth:{proof}},0);
  assert.equal(other.pair.bluetooth,'Unverified phone');
  updateProximity(pair,{bluetooth:{proof}},60000);
  assert.equal(pair.bluetooth,'Unverified phone');
});
