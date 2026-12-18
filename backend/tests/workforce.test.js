import test from 'node:test';
import assert from 'node:assert/strict';
import { changeStatus, summarize } from '../src/services/attendance.js';
import { teamTrends } from '../src/services/team-trends.js';
import { checkActiveShifts, registrationAttempt, signalAlerts } from '../src/services/admin-mail.js';
import { at } from '../src/utils/time.js';

const day = '2026-12-18';
const t = time => at(day,time);
const user = {id:'agent@sportsforlife.in',role:'agent',name:'Agent',city:'Pune'};
const config = {provider:'gmail',to:'admin@example.com'};
const interval = (a,b) => ({start:t(a),end:t(b)});

test('new shifts merge away, gaps, idle and breaks in progress, reports and hourly availability', () => {
  const row = {id:user.id,day,breaks:[]};
  changeStatus(row,'login',null,t('10:00'));
  row.breaks.push({...interval('10:10','10:20'),type:'beforeLunch'});
  row.screenInactivity = [interval('10:20','10:30')];
  row.screenTracking = {gaps:[interval('10:40','10:45')],lastSeen:t('11:00')};
  row.distanceReviews = [interval('10:15','10:42')];
  row.end = t('11:00');
  const s = summarize(row,row.end,{includeProgress:true});
  assert.equal(s.productiveMinutes,25);
  assert.equal(s.awayOnlySeconds,600);
  assert.equal(s.shiftProgress.remainingMs,455*60000);
  const trends = teamTrends([row],[s],day,row.end);
  assert.equal(trends.hours[10].available,25/60);
  assert.equal(trends.daily.at(-1).minutes,25);
  assert.equal(trends.daily.length,30);
  assert.equal(summarize({...row,smartIdle:false},row.end).productiveMinutes,35);
});

test('scheduled reminders cover only working days and fire once per milestone',async () => {
  const row = {id:user.id,day,breaks:[],disposition:'working'};
  const data = {users:[user],records:{row,leave:{...row,disposition:'leave'},off:{...row,disposition:'off'}}};
  const store = {read:()=>data,update:fn=>fn(data)};
  async function check(time,count) {
    for(let i=0;i<2;i++) await checkActiveShifts(store,config,t(time));
    assert.equal(Object.keys(data.adminMail ?? {}).length,count,time);
  }
  await check('09:49',0);
  await check('09:50',1);
  await check('10:10',2);
  changeStatus(row,'login',null,t('10:12'));
  changeStatus(row,'break-start','lunch',t('13:00'));
  await check('13:34',2);
  await check('13:35',3);
  changeStatus(row,'break-end',null,t('13:40'));
  row.distanceReviews = [interval('14:00','14:15'),{...interval('15:00','15:15'),explanation:'Meeting'}];
  await check('15:20',4);
  await check('19:22',6);
  const mail = Object.values(data.adminMail);
  assert.deepEqual(mail.map(m=>m.to),[user.id,config.to,user.id,config.to,user.id,user.id]);
  assert.match(mail.at(-2).subject,/Eight productive/);
});

test('signal and registration alerts deduplicate repeated readings and ignore tests',()=>{
  const data = {users:[user]};
  const pair = {bluetooth:'Disconnected',radioReady:true,separation:{start:t('10:30')}};
  signalAlerts(data,config,user,{...pair,test:{}},t('10:30'));
  assert.equal(data.adminMail,undefined);
  for(let i=0;i<4;i++){
    registrationAttempt(data,config,user,t('10:30')+i);
    signalAlerts(data,config,user,pair,t('10:30')+i);
  }
  assert.equal(Object.keys(data.adminMail).length,3);
});
