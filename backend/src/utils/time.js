const offset = 330 * 60_000;
export const dayOf = ms => new Date(ms + offset).toISOString().slice(0, 10);
export const at = (day, time) => Date.parse(day + 'T' + time + ':00+05:30');
export const minutes = ms => Math.floor(ms / 60_000);
export const validDay = day => typeof day === 'string' && /^\d{4}-\d\d-\d\d$/.test(day) &&
  Number.isFinite(at(day, '00:00')) && dayOf(at(day, '00:00')) === day;
