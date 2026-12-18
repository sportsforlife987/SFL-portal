const clock = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata'
});

function span(ms, roundUp = false) {
  const seconds = (roundUp ? Math.ceil : Math.floor)(Math.abs(ms) / 1000);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor(seconds / 60) % 60;
  return h ? h + 'h ' + m + 'm ' + seconds % 60 + 's' : m + 'm ' + seconds % 60 + 's';
}

function breakdown(p) {
  const parts = [
    ['work', 'Work', p.productiveMs], ['rest', 'Breaks', p.breakMs],
    ['idle', 'Inactive', p.inactivityMs], ['gap', 'Untracked', p.untrackedMs]
  ];
  if (p.awayOnlyMs) parts.push(['away', 'Away only', p.awayOnlyMs]);
  const total = parts.reduce((sum, part) => sum + part[2], 0);
  let x = 0;
  const bars = parts.map(([kind, , ms]) => {
    const width = total ? 100 * ms / total : 0;
    const rect = `<rect class="${kind}" x="${x}" width="${width}" height="10"/>`;
    x += width;
    return rect;
  });
  return `<svg class="time-strip" aria-hidden="true" viewBox="0 0 100 10" preserveAspectRatio="none">${bars.join('')}</svg>
    <ul class="time-key">${parts.map(([kind, label, ms]) =>
      `<li><i class="${kind}"></i>${label} <b>${!p.tracked && ['idle','gap'].includes(kind) ? '—' : span(ms)}</b></li>`
    ).join('')}</ul>`;
}

export function workCountdown(current, elapsed) {
  const p = current.shiftProgress;
  const ticking = current.status === 'Working' && !current.inactivityActive && !p.interrupted;
  const delta = ticking ? Math.min(5000, Math.max(0, elapsed)) : 0;
  return span(Math.max(0, p.remainingMs - delta), true);
}

export function shiftProgress(current) {
  const p = current.shiftProgress;
  if (!p) return '';
  const started = current.start != null;
  const ended = current.end != null;
  if (!started && ['leave', 'off'].includes(current.disposition)) return '';
  const estimateMinute = Math.ceil(p.expected / 60000) * 60000;
  const nextDay = !p.ready && estimateMinute >= Date.parse(current.day + 'T00:00:00+05:30') + 86400000;
  const estimate = ended ? clock.format(current.end) : !started ? '—' : p.ready ? 'Ready now' :
    nextDay ? 'Past midnight' : clock.format(estimateMinute);
  const exception = current.emergencyLogout?.status === 'approved';
  const checks = [
    ['Login by 10:10 AM', p.onTime, 'Late login'],
    ['Break rules', !current.flags.some(f => ['Excess break time', 'Restricted break window'].includes(f)), 'Review breaks'],
    ['8 productive hours', p.remainingMs === 0, ended ? 'Short shift' : 'Pending'],
    ['7 PM or later', p.afterHours, ended ? 'Early logout' : 'Pending']
  ];
  const note = !started ? 'Your estimate appears after shift login.' :
    ended ? 'Final totals for this shift.' :
    nextDay ? 'The target falls outside today’s shift. Contact your manager.' :
    current.status === 'On break' ? 'Estimate assumes you end your break now.' :
    p.ready ? 'Both logout requirements are met.' :
    'Assumes uninterrupted work from now. Updated every 5 seconds.';
  return `<section class="shift-plan" aria-label="Shift progress">
    <div class="plan-values">
      <div><small>${ended ? 'Logged out' : 'Expected logout'} · IST</small><strong>${estimate}</strong></div>
      <div><small>${ended ? 'Productive shortfall' : 'Work remaining'}</small><strong id="work-left">${span(p.remainingMs, true)}</strong></div>
      <div><small>${p.allowanceMs < 0 ? 'Over break limit' : 'Break time left'}</small><strong class="${p.allowanceMs < 0 ? 'over-limit' : ''}">${span(p.allowanceMs, p.allowanceMs < 0)}</strong></div>
    </div>
    <small>${note}</small>
    ${breakdown(p)}
    <h3>Daily compliance</h3>
    <ul class="shift-checks">${checks.map(([label, ok, issue], i) => {
      const waived = i !== 1 && current.approvals?.includes(['Late login',null,'Productive hours below 8','Early logout'][i]);
      const status = !started ? 'Pending' : ok ? 'Met' : (exception && i >= 2) || waived ? 'Approved' : issue;
      const state = status === 'Pending' ? 'pending' : ['Met','Approved'].includes(status) ? 'met' : 'review';
      return `<li>${label}<b class="${state}">${state === 'met' ? '✓ ' : ''}${status}</b></li>`;
    }).join('')}</ul>
  </section>`;
}
