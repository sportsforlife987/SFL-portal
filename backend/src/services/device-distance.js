import { distanceMetres } from './location-labels.js';

// Only the latest laptop fix is needed. Never add device coordinates to a review.
export function compareDevices(pair, point, now, shift) {
  const fix = pair.fix;
  const previous = pair.separation;
  delete pair.separation;
  const lastBreak = shift.breaks.at(-1);
  const since = Math.max(shift.start, lastBreak?.end ?? 0);
  if (!fix || fix.at < since || now - fix.at > 45000 ||
      (lastBreak && lastBreak.end == null) || shift.end != null) return 'Waiting for fresh readings';
  const distance = distanceMetres(fix, point);
  const uncertainty = point.accuracy + fix.accuracy;
  if (distance - uncertainty <= 15) {
    return distance + uncertainty <= 15 ? 'Within 15 m' : 'Location too imprecise';
  }
  const continuing = previous && previous.start >= since &&
    now - previous.last <= 45000 && previous.last <= now;
  const run = pair.separation = continuing ? previous : { start: now };
  run.last = now;
  if (now - run.start < 300000) return 'Over 15 m · checking duration';
  const events = shift.distanceReviews ??= [];
  if (!continuing || events.at(-1)?.start !== run.start) events.push({ start: run.start });
  events.at(-1).end = now;
  return 'Time away · phone and laptop more than 15 m apart';
}
