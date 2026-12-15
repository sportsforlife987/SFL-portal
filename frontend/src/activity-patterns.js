// No key identity, typed content, screen contents or pointer coordinates.
export function patternDetector() {
  let kind, last, interval, samples, direction, axis;
  function reset() {
    kind = last = interval = direction = axis = undefined;
    samples = 0;
  }
  reset();
  function observe(type, now) {
    const gap = now - last;
    const held = type === 'held';
    if (type !== kind || gap > (held ? 1500 : 5000) ||
        (!held && (gap < 100 || (interval && Math.abs(gap - interval) > Math.max(40, interval * 0.12))))) {
      reset();
      kind = type;
    } else if (!held && !interval) interval = gap;
    last = now;
    samples++;
    return samples >= (held ? 2 : 8) ? kind : null;
  }
  function motion(dx, dy, now) {
    if (!dx && !dy) return;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const sign = Math.sign(horizontal ? dx : dy);
    const reversal = axis === horizontal && direction !== sign;
    const changed = axis !== horizontal;
    if (changed || kind !== 'motion') {
      reset();
      kind = 'motion';
    }
    const result = reversal ? observe('motion', now) : undefined;
    direction = sign;
    axis = horizontal;
    return changed ? null : result;
  }
  return { observe, motion, reset };
}

export function monitorPatterns(active, report) {
  const detector = patternDetector();
  let episode, next, pending = false;
  function reset() {
    detector.reset();
    episode = undefined;
  }
  function handle(event) {
    if (!event.isTrusted || !active() || document.hidden || !document.hasFocus() ||
        event.target.closest?.('input, textarea, select, [contenteditable]')) return reset();
    const now = performance.now();
    let kind;
    if (event.type === 'keydown' && event.repeat) kind = detector.observe('held', now);
    else if (event.type === 'pointerdown') kind = detector.observe('click', now);
    else if (event.type === 'pointermove') kind = detector.motion(event.movementX, event.movementY, now);
    else return reset();
    if (kind === undefined) return;
    if (!kind) { episode = undefined; return; }
    if (!episode || episode.kind !== kind) {
      episode = { kind, id: crypto.randomUUID() };
      next = 0;
    }
    if (pending || now < next) return;
    pending = true;
    next = now + 15_000;
    report(episode).catch(() => { next = performance.now() + 5000; }).finally(() => { pending = false; });
  }
  for (const type of ['keydown', 'keyup', 'pointerdown', 'pointermove', 'wheel', 'focusin']) {
    document.addEventListener(type, handle, { capture: true, passive: true });
  }
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', reset);
  return reset;
}
