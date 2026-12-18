import { at, dayOf } from '../utils/time.js';
import { unavailableIntervals } from './attendance.js';

export function teamTrends(records, summaries, today, now) {
  const midnight = at(today, '00:00');
  const daily = Array.from({ length: 30 }, (_,i) => ({
    day: dayOf(midnight - (29-i)*86400000), minutes: 0, completed: 0
  }));
  const byDay = new Map(daily.map(d => [d.day,d]));
  for (const row of summaries) {
    const bucket = byDay.get(row.day);
    if (!bucket || row.end == null || row.start == null) continue;
    bucket.minutes += row.productiveMinutes;
    bucket.completed++;
  }
  const hours = [];
  for (let h=0; h<24; h++) {
    const start = midnight + h*3600000;
    if (start >= now) break;
    hours.push({hour:h, start, end:Math.min(now,start+3600000), available:0});
  }
  for (const row of records) {
    if (row.day !== today || row.start == null) continue;
    const blocked = unavailableIntervals(row,now);
    for (const bucket of hours) {
      const a = Math.max(row.start,bucket.start);
      const b = Math.min(row.end ?? now,bucket.end);
      if (a >= b) continue;
      const lost = blocked.reduce((n,i) => n + Math.max(0,Math.min(b,i.end)-Math.max(a,i.start)),0);
      bucket.available += (b-a-lost)/(bucket.end-bucket.start);
    }
  }
  return {daily,hours};
}
