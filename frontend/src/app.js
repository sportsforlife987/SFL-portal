import { monitorPatterns } from './activity-patterns.js';
import { proximityClient } from './proximity.js';
import { shiftProgress, workCountdown } from './shift-progress.js';

const app = document.querySelector('#app');
const notice = document.querySelector('#notice');
const account = document.querySelector('#account');
const panel = document.querySelector('#account-panel');
const content = document.querySelector('#panel-content');
const panelError = document.querySelector('#panel-error');
const preferences = document.querySelector('#preferences');
const themeToggle = document.querySelector('#theme-toggle');
const systemTheme = matchMedia('(prefers-color-scheme: dark)');
let themePreference;
try { themePreference = localStorage.getItem('system1-theme'); } catch {}

function applyTheme() {
  const dark = themePreference === 'dark' || (themePreference !== 'light' && systemTheme.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  themeToggle.setAttribute('aria-pressed', String(dark));
  themeToggle.textContent = account.hidden ? 'Dark mode' : 'Theme · ' + (dark ? 'Dark' : 'Light');
  themeToggle.hidden = false;
}

applyTheme();
systemTheme.addEventListener('change', applyTheme);
themeToggle.addEventListener('click', () => {
  themePreference = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('system1-theme', themePreference); } catch {}
  applyTheme();
});
const breakNames = { lunch: 'Lunch', beforeLunch: 'Short break before lunch', afterLunch: 'Short break after lunch' };
const findings = ['Missed break update', 'Idle time while logged in', 'False or proxy entries'];
const exceptions = ['Late login', 'Early logout', 'Missed logout', 'Productive hours below 8',
  'Excess break time', 'Restricted break window', 'Worked on rostered day off', 'Missed attendance'];
const steps = ['Verbal reminder', 'Written warning', 'Final written warning', 'Disciplinary review'];
const times = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
const stamp = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
const headingDate = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'full' });
const indiaHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hourCycle: 'h23' });
const time = value => value == null ? '—' : times.format(value);
const duration = value => value == null ? 'Pending correction' : Math.floor(value / 60) + 'h ' + value % 60 + 'm';
const workModeLabel = mode => mode === 'office' ? 'In-office work' : mode === 'home' ? 'Work from home' : '—';

function locationLabel(location, timestamp, workMode, officeSite) {
  if (timestamp == null) return '—';
  if (!location) return 'Location unavailable';
  const coordinates = location.latitude.toFixed(5) + ', ' + location.longitude.toFixed(5);
  const map = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(coordinates);
  const place = location.nearbySite;
  let name = place ? 'Near ' + place.name : 'Open recorded location';
  let detail = place ? '<br><small>' + esc(place.address) + ' · ' +
    place.distanceMetres + ' m from landmark</small>' : '<br><small>Area name unavailable</small>';
  if (workMode === 'home') {
    name = 'Home';
    detail = '';
  } else if (workMode === 'office' && officeSite && location.officeDistance != null) {
    name = location.withinOfficeRadius ? 'Near ' + officeSite.name : 'Open recorded location';
    detail = '<br><small>' + esc(officeSite.address) + ' · ' + location.officeDistance + ' m from office' +
      ' · ' + (location.withinOfficeRadius ? 'Within' : 'Outside') + ' the ' + officeSite.radiusMetres + ' m radius</small>';
  }
  return '<a class="location-link" href="' + map + '" target="_blank" rel="noopener noreferrer">' +
    esc(name) + '</a>' + detail + '<br><small>GPS accuracy ±' + Math.ceil(location.accuracy) + ' m</small>';
}

function captureLocation() {
  if (!navigator.geolocation) {
    throw new Error('Open SFL-portal on localhost or HTTPS in a browser that supports location.');
  }
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
    ({ coords, timestamp }) => resolve({ latitude: coords.latitude, longitude: coords.longitude, accuracy: coords.accuracy, timestamp }),
    error => reject(new Error(error.code === 1
      ? 'Location access is blocked. Allow it in your browser and try again.'
      : 'Your location could not be found. Check your device location settings and try again.')),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 12000 }
  ));
}
const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const option = (value, label = value) => '<option value="' + esc(value) + '">' + esc(label) + '</option>';
let range = {};
let view;
let distanceRun;
const proximity = proximityClient();
function bluetoothControls() {
  const supported = !!navigator.bluetooth?.requestDevice;
  return `<div class="stack">
    <small>Bluetooth checks are optional. Enable Bluetooth checks in SFL Shift, then connect your phone here. A connection helps identify GPS errors. It cannot measure an exact distance.</small>
    <div class="row">
      ${supported ? '<button type="button" class="secondary" id="connect-ble">Connect Bluetooth</button>' :
        '<small>Bluetooth needs a supported browser such as desktop Chrome or Edge.</small>'}
      <button type="button" class="secondary" id="forget-ble" hidden>Use GPS only</button>
      ${distanceTest && 'IdleDetector' in window ? '<button type="button" class="secondary" id="test-activity">Enable activity check</button>' : ''}
    </div><small id="radio-state" role="status"></small></div>`;
}
function showRadio(text) {
  const info = document.querySelector('#radio-state');
  if (!info) return;
  const active = !!distanceRun;
  const choose = document.querySelector('#connect-ble');
  if (choose) choose.disabled = !active;
  document.querySelector('#forget-ble').hidden = !active || !proximity.enabled();
  info.textContent = text || (!active ? 'Start sharing to connect Bluetooth.' :
    !proximity.enabled() ? 'GPS only' : distanceRun.radio || 'Checking Bluetooth…');
}
let pausedShift;
function startDistance() {
  if (distanceRun) return;
  distanceRun = { day: view.today, text: 'Getting laptop location…' };
  distanceRun.restore = proximity.restore(view.user.id);
  showRadio();
  distanceRun.timer = setInterval(laptopCheck, 20000, distanceRun);
  const toggle = document.querySelector('#distance-toggle');
  if (toggle) toggle.textContent = 'Stop sharing';
  const label = document.querySelector('#distance-state');
  if (label) label.textContent = distanceRun.text;
  void laptopCheck(distanceRun);
}
const distanceTest = new URLSearchParams(location.search).has('distance-test');
function stopDistance() {
  if (!distanceRun) return;
  clearInterval(distanceRun.timer);
  distanceRun = undefined;
  proximity.stop();
  showRadio();
  void request('device-distance', { action: 'stop' }).catch(() => {});
}
window.addEventListener('pagehide', () => {
  proximity.stop();
  if (!distanceRun) return;
  clearInterval(distanceRun.timer);
  distanceRun = undefined;
  navigator.sendBeacon('/api/device-distance', JSON.stringify({ action: 'stop' }));
});
async function laptopCheck(run) {
  if (run.busy || document.hidden || run !== distanceRun) return;
  run.busy = true;
  try {
    await run.restore;
    if (run !== distanceRun) return;
    const [location, bluetooth] = await Promise.all([captureLocation(), proximity.sample(screenTrackingState())]);
    if (run !== distanceRun) return;
    const result = await request('device-distance', { action: run.started ? 'update' : 'start',
      day: run.day, location, at: location.timestamp, test: distanceTest, bluetooth });
    if (run !== distanceRun) return;
    proximity.confirm(result.bluetooth);
    run.radio = result.bluetooth ? 'Bluetooth · ' + result.bluetooth + ' · Laptop ' + result.activity +
      (result.activity === 'unknown' ? ' · Enable activity detection to verify away time.' : '') : '';
    showRadio();
    run.started = true;
    run.text = result.status;
    if (distanceTest && result.lastReading) {
      run.text += ' · Last phone reading ' + new Date(result.lastReading).toLocaleTimeString() +
        ' · Accuracy: phone ±' + result.phoneAccuracy + ' m, laptop ±' + Math.ceil(location.accuracy) +
        ' m · Confirmed separation: ' + result.seconds + ' s';
    }
  } catch (error) {
    run.text = error.message;
    if (run === distanceRun && (!run.started || [401,403,409].includes(error.status))) stopDistance();
  } finally {
    run.busy = false;
    const output = document.querySelector('#distance-state');
    if (output && (!distanceRun || run === distanceRun)) {
      output.textContent = run.text;
      const toggle = document.querySelector('#distance-toggle');
      if (toggle) toggle.textContent = distanceRun ? 'Stop sharing' : distanceTest ? 'Start test' : 'Resume sharing';
    }
  }
}
let noticeTimer;
let managerTab = 'overview';
let idleDetector;
let idleController;
let idleUpdatePending = false;
const trackingTabId = globalThis.crypto?.randomUUID?.();

const screenTrackingState = () => idleDetector?.screenState === 'locked' ? 'locked' : idleDetector?.userState;
const resetPatterns = monitorPatterns(
  () => view?.user.role === 'agent' && view.current.status === 'Working' &&
    !['idle', 'locked'].includes(screenTrackingState()) && !!globalThis.crypto?.randomUUID,
  async episode => {
    const result = await request('activity-pattern', { day: view.today, ...episode });
    if (result.flagged) message('Repeated input detected. You can add context under Activity review. Your hours are unchanged.');
  }
);

async function syncScreenInactivity() {
  if (distanceTest) return;
  const current = view?.user.role === 'agent' && view.current;
  if (!idleDetector || !current || current.start == null || current.end != null || idleUpdatePending) return;
  const state = screenTrackingState();
  if (!['active', 'idle', 'locked'].includes(state)) return;
  idleUpdatePending = true;
  try {
    const day = view.today;
    const result = await request('screen-inactivity', { day, state, tabId: trackingTabId });
    if (view?.current === current && view.today === day) {
      Object.assign(current, result);
      updateShiftTimers(current);
    }
  } catch (error) {
    if (error.status === 401) signIn();
  } finally {
    idleUpdatePending = false;
    if (screenTrackingState() !== state) void syncScreenInactivity();
  }
}

async function startScreenInactivity(askPermission = false) {
  if (!('IdleDetector' in window) || idleController || view?.user.role !== 'agent') return;
  const controller = new AbortController();
  idleController = controller;
  try {
    const state = askPermission ? await IdleDetector.requestPermission() :
      (await navigator.permissions.query({ name: 'idle-detection' })).state;
    if (controller.signal.aborted) return;
    if (state !== 'granted') {
      if (askPermission) message('Allow idle detection in your browser to enable screen inactivity tracking.');
      return;
    }
    const detector = new IdleDetector();
    await detector.start({ threshold: 5 * 60_000, signal: controller.signal });
    if (controller.signal.aborted) return;
    idleDetector = detector;
    detector.addEventListener('change', syncScreenInactivity, { signal: controller.signal });
    document.querySelector('#enable-screen-inactivity')?.setAttribute('hidden', '');
    if (distanceTest) {
      document.querySelector('#test-activity')?.setAttribute('hidden', '');
      if (distanceRun) void laptopCheck(distanceRun);
      return;
    }
    updateShiftTimers(view.current);
    void syncScreenInactivity();
  } catch {
    if (askPermission) message('Screen inactivity could not start. Check idle detection in your browser settings.');
  } finally {
    if (!idleDetector && idleController === controller) idleController = undefined;
  }
}

async function request(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  });
  const value = await response.json();
  if (!response.ok) throw Object.assign(new Error(value.error), { status: response.status });
  return value;
}
function message(text) {
  notice.textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.textContent = ''; }, 7000);
}
const localPortal = ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
function shiftDownload() {
  const file = localPortal ? 'SFL-Shift-Local' : 'SFL-Shift';
  const title = localPortal ? 'SFL Shift Local' : 'SFL Shift';
  return `<div class="shift-download">
    <img src="/${file}-QR.png" width="164" height="164" alt="Scan to get the Android app or open the website">
    <a download href="/${file}.apk">Download ${title} for Android</a>
    <small>${localPortal ? 'Use the same Wi-Fi. If your phone does not trust this laptop’s certificate, transfer the APK from this laptop by USB instead.' : 'Scan for the latest Android app and attendance website.'}</small>
  </div>`;
}
function signIn(username = '', instruction = 'Use your individual attendance account.') {
  stopDistance();
  resetPatterns();
  idleController?.abort();
  idleController = idleDetector = undefined;
  view = undefined;
  if (panel.open) panel.close();
  content.replaceChildren();
  account.open = false;
  account.hidden = true;
  document.querySelector('.mast-tools').prepend(preferences);
  applyTheme();
  app.innerHTML = `<div class="login-layout"><section class="panel sign-in">
    <h1>Sign in</h1><p class="subtle">${esc(instruction)}</p>
    <form class="stack" data-api="sign-in">
      <label>Work email or existing username<input name="id" value="${esc(username)}" autocomplete="username"
        autocapitalize="none" spellcheck="false" required></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <div class="row"><button>Sign in</button><button type="button" class="secondary" data-auth-view="register">Register as an agent</button></div>
    </form></section>
    <aside class="panel phone-install" aria-labelledby="phone-title">
      <h2 id="phone-title">Get SFL on your phone</h2>
      ${shiftDownload()}
      <a href="https://sfl-portal.vercel.app/" target="_blank" rel="noopener">Open the live attendance website</a>
      <details><summary>Save the website to your home screen</summary>
      <p><strong>Android</strong> · Tap Install app in Chrome.<br>
      <strong>iPhone</strong> · In Safari, tap Share → Add to Home Screen.</p></details>
    </aside></div>`;
}
function register() {
  app.innerHTML = `<section class="panel sign-in">
    <h1>Register as an agent</h1><p class="subtle">Use your @sportsforlife.in email. Sign in after an admin approves your registration.</p>
    <form class="stack" data-api="register">
      <label>Full name<input name="name" autocomplete="name" maxlength="100" required></label>
      <label>Work email<input type="email" name="id" autocomplete="email" maxlength="81"
        autocapitalize="none" spellcheck="false" required></label>
      <label>City<select name="city">${option('Mumbai')}${option('Pune')}</select></label>
      <label>Password<input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="256" aria-describedby="registration-password" required></label>
      <small id="registration-password">Use at least 8 characters. Letters, numbers, and symbols are allowed.</small>
      <div class="row"><button>Register</button><button type="button" class="secondary" data-auth-view="sign-in">Back to sign in</button></div>
    </form></section>`;
}
function actionForm(action, label) {
  return '<form data-api="attendance"><input type="hidden" name="action" value="' + action + '"><button>' + label + '</button></form>';
}

function correctionTimes(record) {
  const timeValue = value => value == null ? '' :
    new Date(value + 330 * 60_000).toISOString().slice(11, 16);
  const input = (name, label, value, required = '') =>
    `<label>${label}<input type="time" name="${name}" value="${timeValue(value)}" ${required}></label>`;
  return `<div class="grid">${input('start', 'Login', record.start, 'required')}
    ${input('end', 'Logout', record.end)}</div>
    ${Object.entries(breakNames).map(([type, label]) => {
      const item = record.breaks.find(entry => entry.type === type);
      return `<div class="grid">${input(type + '-start', label + ' start', item?.start)}
        ${input(type + '-end', label + ' end', item?.end)}</div>`;
    }).join('')}`;
}

function correctionStatus(requests) {
  return requests.map(request => `<p role="status">${esc(request.day)} · ${esc(request.status)}</p>`).join('');
}

function landingHeading(user, status, now) {
  const hour = Number(indiaHour.format(now));
  const greeting = hour < 12 ? 'Good morning' : hour < 16 ? 'Good afternoon' :
    hour < 20 ? 'Good evening' : 'Good night';
  return {
    title: greeting + ', ' + user.name.trim().split(/\s+/)[0],
    date: headingDate.format(now) + ' · ' + times.format(now) + ' IST · ' + user.city,
    finalHour: hour === 18 && ['Not started', 'Working', 'On break'].includes(status)
  };
}

function shiftActivity(current) {
  const events = [];
  if (current.start != null) events.push({
    at: current.start, label: 'Shift login',
    alert: current.flags.includes('Late login') ? 'Late for shift' : ''
  });
  for (const item of current.breaks) {
    const name = breakNames[item.type] ?? 'Break';
    events.push({ at: item.start, label: name + ' started', kind: 'break' });
    if (item.end != null) events.push({ at: item.end, label: 'Resumed after ' + name.toLowerCase() });
  }
  for (const item of current.screenInactivity ?? []) {
    events.push({ at: item.start, label: 'Screen inactive', kind: 'idle' });
    if (item.end != null && item.end !== current.end && !current.breaks.some(b => b.start === item.end) &&
      !current.trackingGaps?.some(g => g.start === item.end)) {
      events.push({ at: item.end, label: 'Screen active' });
    }
  }
  for (const gap of current.trackingGaps ?? []) {
    events.push({ at: gap.start, label: 'Tracking interrupted', kind: 'gap' });
    if (gap.end !== current.end && gap.end <= current.screenTracking?.lastSeen) {
      events.push({ at: gap.end, label: 'Tracking resumed' });
    }
  }
  if (current.end != null) events.push({ at: current.end, label: 'Shift logout', kind: 'end',
    alert: current.flags.includes('Early logout') ? 'Early logout' : '' });
  return `<section class="shift-activity" aria-label="Daily activity timeline">
    <h3>Daily activity · IST</h3>
    ${events.length ? `<ol>${events.sort((left, right) => left.at - right.at).map(event => `<li>
      <time datetime="${new Date(event.at).toISOString()}">${time(event.at)}</time>
      <span class="event-label" data-kind="${event.kind ?? 'active'}">${esc(event.label)}</span>
      ${event.alert ? '<span class="attendance-alert">' + esc(event.alert) + '</span>' : ''}
    </li>`).join('')}</ol>` : '<p class="subtle">Your shift activity will appear after you log in for your shift.</p>'}
  </section>`;
}

function reviewDetails(row, employee = false) {
  const labels = { held: 'Held key', click: 'Repeated clicks', motion: 'Repeated pointer movements' };
  const away = (row.distanceReviews ?? []).map(item => `<div class="pattern-review">
    <strong class="attendance-alert">Time away · ${item.explanation ? 'Explanation received' : 'Needs review'}</strong>
    <p>${time(item.start)}–${time(item.end)} IST · The estimated distance between the phone and laptop exceeded 15 m for at least 5 minutes.${item.bluetoothConfirmed ? ' Bluetooth disconnected and laptop inactive.' : ''}</p>
    ${item.explanation ? '<p><strong>Employee explanation</strong><br>' + esc(item.explanation) + '</p>' :
      employee ? `<form class="stack" data-api="explain-activity">
        <input type="hidden" name="kind" value="distance">
        <input type="hidden" name="day" value="${esc(row.day)}">
        <input type="hidden" name="flaggedAt" value="${item.start}">
        <label>Explain this time away<textarea name="reason" maxlength="500" required></textarea></label>
        <button>Submit explanation</button></form>` : '<small>Awaiting explanation</small>'}
  </div>`).join('');
  return away + (row.activityReviews ?? []).map(item => `<div class="pattern-review">
    <span class="attendance-alert">Needs review</span>
    <p>${esc(labels[item.kind])} · ${time(item.start)}–${time(item.flaggedAt)} IST</p>
    ${item.explanation ? '<p><strong>Employee explanation</strong><br>' + esc(item.explanation) + '</p>' :
      employee ? `<form class="stack" data-api="explain-activity">
        <input type="hidden" name="day" value="${esc(row.day)}">
        <input type="hidden" name="flaggedAt" value="${item.flaggedAt}">
        <label>Add context for your manager<textarea name="reason" maxlength="500" required></textarea></label>
        <div><button>Submit explanation</button></div></form>` : '<small>Awaiting explanation</small>'}
  </div>`).join('');
}

let lastProgressUpdate = 0;
function agentDashboard(data) {
  lastProgressUpdate = performance.now();
  const { current, user, today, officeSite } = data;
  if (current.status !== 'Working' || distanceRun?.day !== today || !data.devices?.here) stopDistance();
  const heading = landingHeading(user, current.status, Date.now());
  const needsWorkMode = !current.workMode && current.disposition !== 'leave';
  let shiftAction = '';
  let breakAction = '';
  const showEmergencyLogout = current.emergencyLogout || (current.start != null && current.end == null &&
    (Date.now() < Date.parse(today + 'T19:00:00+05:30') || current.productiveMinutes < 480));
  if (current.status === 'On break') breakAction = actionForm('break-end', 'End break');
  if (current.workMode && (current.status === 'Not started' || current.status === 'off')) {
    shiftAction = actionForm('login', 'Log in for shift');
  }
  if (current.status === 'Working') {
    const choices = Object.entries(breakNames).filter(([type]) => !current.breaks.some(item => item.type === type));
    shiftAction = actionForm('logout', 'Log out for shift');
    if (choices.length) breakAction = `<form class="row" data-api="attendance">
      <input type="hidden" name="action" value="break-start">
      <label>Break type<select name="type">${choices.map(([type, label]) => option(type, label)).join('')}</select></label>
      <button class="secondary">Start break</button></form>`;
  }
  return `<div class="attendance-heading">
      <div>
        <h1 id="agent-greeting">${esc(heading.title)}</h1>
        <p class="subtle" id="agent-date">${esc(heading.date)}</p>
        <p class="final-hour" id="final-hour" ${heading.finalHour ? '' : 'hidden'}>Only one hour left. Let’s buckle up!</p>
      </div>
      ${shiftAction || showEmergencyLogout ? `<div class="shift-actions">
        ${shiftAction}
        ${showEmergencyLogout ? `<details class="logout-options">
          <summary aria-label="More logout options"></summary>
          <div class="logout-options-panel">
            <details id="emergency-logout">
              <summary>Emergency logout</summary>
              ${current.emergencyLogout ? `<p role="status">${{
                pending: 'Waiting for Roopesh to review your request.',
                approved: current.end == null ? 'Approved. Use Log out for shift when you leave.' : 'Emergency logout approved.',
                declined: 'Your request was declined. The normal logout rules apply.'
              }[current.emergencyLogout.status]}</p>` : `
                <form class="stack" data-api="emergency-logout">
                  <input type="hidden" name="day" value="${esc(today)}">
                  <label>Brief reason<textarea name="reason" maxlength="300" required></textarea></label>
                  <div><button class="secondary">Request emergency logout</button></div>
                </form>`}
            </details>
          </div>
        </details>` : ''}
      </div>` : ''}
    </div>
    ${needsWorkMode ? `<section class="panel work-choice" aria-labelledby="work-choice-title">
      <h2 id="work-choice-title">Where are you working today?</h2>
      <form class="row" data-api="work-mode">
        <input type="hidden" name="day" value="${esc(today)}">
        <button name="mode" value="office">Office</button>
        <button class="secondary" name="mode" value="home">Work from home</button>
      </form>
    </section>` : ''}
    <section class="panel hero"><div class="shift-brief"><h2>Today’s shift</h2>
      <span class="shift-hours">10:00 AM–7:00 PM</span>
      ${current.lunchSlot ? '<p class="subtle lunch-slot">Lunch slot · ' + esc(current.lunchSlot) + '</p>' : ''}</div>
      <div class="shift-sidebar">
        <div class="stats"><div class="stat status-stat"><small>Shift status</small><strong class="shift-state" data-status="${esc(current.status)}">${esc(current.status)}</strong></div>
        <div class="stat"><small>Productive time</small><strong id="productive">${duration(current.productiveMinutes)}</strong>
        ${current.productiveMinutes == null ? '' : `<progress id="productive-progress" aria-label="Productive time toward eight hours" max="480" value="${Math.min(480, current.productiveMinutes)}"></progress>`}</div>
        <div class="stat break-stat" id="break-stat" data-critical="${current.breakTimeCritical === true}">
          <small>Break time</small><strong id="break-time">${duration(current.breakMinutes)}</strong>
          <small id="break-time-note" role="status">${breakNote(current)}</small>
        </div>
        <div class="stat"><small>Screen inactivity</small>
          <strong id="screen-inactivity-time">${inactivityTime(current.inactivitySeconds)}</strong>
          <small id="screen-inactivity-status">${inactivityStatus(current)}</small>
          ${'IdleDetector' in window ? `<button id="enable-screen-inactivity" type="button" class="secondary"
            ${idleDetector ? 'hidden' : ''}>Enable inactivity tracking</button>` : ''}
          <details id="tracking-gaps" ${current.trackingGaps?.length ? '' : 'hidden'}>
            <summary id="tracking-gap-summary">${trackingGapSummary(current)}</summary>
            <ul id="tracking-gap-list">${trackingGapItems(current)}</ul>
          </details>
        </div></div>
        <div class="shift-locations">
          ${current.workMode ? `<div><small>Work location</small><strong>${workModeLabel(current.workMode)}</strong>
            ${current.workMode === 'office' && officeSite ?
              '<div>' + esc(officeSite.name) + '</div><small>' + esc(officeSite.address) + ' · ' + officeSite.radiusMetres + ' m radius for shift login</small>' :
              '<div>Home</div>'}</div>` : ''}
          <div><small>Login location</small><div>${locationLabel(current.loginLocation, current.start, current.workMode, officeSite)}</div></div>
          <div><small>Logout location</small><div>${locationLabel(current.logoutLocation, current.end, current.workMode, officeSite)}</div></div>
        </div>
        ${breakAction ? '<div class="row actions">' + breakAction + '</div>' : ''}
      </div>
      <div class="shift-detail">
        <div id="shift-notices" role="status">${shiftNotices(data)}</div><div id="device-health">${deviceHealth(data.health)}</div><div id="shift-progress">${shiftProgress(current)}</div>
        ${shiftActivity(current)}
      </div>
      <p class="subtle shift-note">Allow location access at login and logout. Office logouts outside the radius or without a location are flagged for review. Log out at 7:00 PM or later after completing 8 productive hours.</p>
    </section>
    ${current.flags.includes('Late login') ? `<section class="panel"><h2>Late login · ${time(current.start)}</h2>
      ${current.lateReason ? '<p>' + esc(current.lateReason) + '</p>' :
        `<form class="stack" data-api="late-reason"><input type="hidden" name="day" value="${esc(today)}">
        <label>Why did you start after 10:10 AM? Your manager can see this explanation.
        <textarea name="reason" maxlength="300" required></textarea></label><div><button>Submit reason</button></div></form>`}
    </section>` : ''}
    <section class="panel"><h2>Activity review</h2>
      <p class="subtle">While you work in this tab, 15 minutes of held keys or repetitive pointer activity can alert the admins. This does not reduce your hours. The detector ignores text fields and never records keys, typed content or screenshots.</p>
      ${data.shiftDistanceEnabled && current.status === 'Working' ? `<section class="panel"><h2>Phone distance check</h2>
        ${data.devices?.here ? `<p>Five continuous minutes of confirmed separation over 15 m count from the first reading. Overlapping idle time counts once. Checks pause during breaks and after logout. Keep this tab visible and SFL Shift enabled on your phone.</p>
        <button type="button" class="secondary" id="distance-toggle">${distanceRun ? 'Stop sharing' : 'Resume sharing'}</button>
        ${bluetoothControls()}` :
        '<p>To enable automatic checks, open the account menu and choose Pair devices.</p>'}
        <p role="status" id="distance-state">${esc(distanceRun?.text || '')}</p></section>` : ''}
      <div id="pattern-reviews" aria-live="polite">${agentReviews(current)}</div>
    </section>
    ${user.acknowledgedAt ? '' : `<section class="panel"><h2>Policy acknowledgement</h2>
    <form class="stack" data-api="acknowledge"><label class="check"><input type="checkbox" required>
    I have read and understood the Pre-Sales Attendance and Productivity Tracking Policy. I agree to follow it and understand that violations may lead to disciplinary action as per company policy.</label>
    <div><button>Acknowledge policy</button></div></form></section>`}`;
}

function pendingRegistrations(users) {
  return `<h2>Pending registrations (${users.length})</h2>
    ${users.length ? `<ul class="approval-list">${users.map(user => `<li>
      <div><strong>${esc(user.name)}</strong><br><small>${esc(user.id)} · ${esc(user.city)} · ${esc(stamp.format(user.registeredAt))} IST</small></div>
      <form data-api="approve-agent"><input type="hidden" name="id" value="${esc(user.id)}">
        <button aria-label="Approve ${esc(user.name)} (${esc(user.id)})">Approve</button>
      </form>
    </li>`).join('')}</ul>` : '<p class="subtle">No registrations awaiting approval.</p>'}`;
}

function emergencyLogoutRequests(data) {
  const names = new Map(data.agents.map(agent => [agent.id, agent.name]));
  return `<h2>Emergency logout requests (${data.emergencyLogoutRequests.length})</h2>
    ${data.emergencyLogoutRequests.length ? `<ul class="approval-list">${data.emergencyLogoutRequests.map(request => `<li>
      <div><strong>${esc(names.get(request.id) ?? request.id)}</strong>
        <br><small>${esc(stamp.format(request.requestedAt))} IST</small><p>${esc(request.reason)}</p></div>
      <form class="row" data-api="decide-emergency-logout">
        <input type="hidden" name="id" value="${esc(request.id)}">
        <input type="hidden" name="day" value="${esc(request.day)}">
        <button name="decision" value="approved">Approve</button>
        <button class="secondary" name="decision" value="declined">Decline</button>
      </form>
    </li>`).join('')}</ul>` : '<p class="subtle">No pending requests.</p>'}`;
}

function officeNetworkLabel(status) {
  if (status === 'needs-review') return '<br><span class="attendance-alert">Needs review · VPN or proxy</span>';
  if (status === 'office-verified') return '<br><small>Office network matched</small>';
  if (status === 'unverified') return '<br><small>Office network unverified</small>';
  return '';
}

function agentReviews(current) {
  const total = current.distanceAwaySeconds ? '<p><strong>Distance away today · ' +
    distanceDuration(current.distanceAwaySeconds) + ' · Additional deduction ' + distanceDuration(current.awayOnlySeconds) + '</strong></p>' : '';
  return total + reviewDetails(current, true);
}
function distanceClock(start) {
  return distanceDuration(Math.max(0, Math.floor((Date.now() - start) / 1000)));
}
function distanceDuration(seconds = 0) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, '0')).join(':');
}
function distanceCell(agent) {
  const state = agent.phoneDistance;
  const total = agent.distanceAwaySeconds || state ?
    '<small>Today · ' + distanceDuration(agent.distanceAwaySeconds) + '</small>' : '';
  if (!state) return total || (agent.health ? '' : '—');
  return `<div data-distance-expiry="${state.expires ?? ''}">
    <span class="${state.label === 'Time away' ? 'attendance-alert' : ''}">${esc(state.label)}</span>
    ${state.bluetooth ? '<br><small>Bluetooth · ' + esc(state.bluetooth) + '<br>Laptop · ' + esc(state.activity) + '</small>' : ''}
    ${state.start != null ? `<br><strong data-distance-start="${state.start}">${distanceClock(state.start)}</strong>` : ''}
    </div>${total}`;
}
function liveAttendance(agents, officeSite, trends) {
  // Treat confirmed separation as one live state across every dashboard view.
  agents = agents.map(agent => agent.phoneDistance?.label === 'Time away'
    ? { ...agent, status: 'Distance away' } : agent);
  const order = ['Working', 'Distance away', 'Screen inactivity', 'On break', 'Not started', 'Logged out', 'off', 'leave'];
  const statuses = {
    'Screen inactivity': 'Inactive', 'Not started': 'Not logged in',
    off: 'Rostered day off', leave: 'Approved leave'
  };
  const sorted = [...agents].sort((a, b) =>
    order.indexOf(a.status) - order.indexOf(b.status) || a.name.localeCompare(b.name));
  const counts = new Map();
  for (const { status } of agents) counts.set(status, (counts.get(status) ?? 0) + 1);
  const started = agents.filter(agent => agent.start != null);
  const average = started.length ? duration(Math.round(started.reduce((sum, agent) =>
    sum + agent.productiveMinutes, 0) / started.length)) : '—';
  const summary = [['Working', 'Working'], ['On break', 'On break'], ['Screen inactivity', 'Inactive'],
    ['Distance away', 'Distance away'], ['Not started', 'Not logged in'], ['leave', 'Approved leave'], ['off', 'Rostered off'], ['Logged out', 'Logged out']];
  return `<div class="board-heading"><h2 id="live-attendance-title">Today’s agents</h2>
    <span class="board-total">Total agents · ${agents.length} · Updates every 5 seconds</span></div>
    ${sorted.length ? `<dl class="board-summary" aria-label="Current shift status totals">
      ${summary.map(([status, label]) => `<div><dt><span class="board-dot" data-status="${status}"></span>${label}</dt>
        <dd>${counts.get(status) ?? 0}</dd></div>`).join('')}
      <div><dt>Disconnected</dt><dd>${agents.filter(a => a.health?.connection === 'Disconnected').length}</dd></div>
      <div><dt>WFH today</dt><dd>${agents.filter(a => a.workMode === 'home' && a.start != null).length}</dd></div>
      <div><dt>Avg. productive time</dt><dd>${average}</dd><small>Started shifts</small></div>
    </dl>${charts(agents,trends)}<div class="table-wrap board-table" role="region" aria-labelledby="live-attendance-title" tabindex="0">
      <table><thead><tr><th scope="col">Agent</th><th scope="col">Status</th><th scope="col">Phone distance</th><th scope="col">Work location</th><th scope="col">Login location</th><th scope="col">Logout location</th></tr></thead>
      <tbody>${sorted.map(agent => `<tr>
        <th scope="row"><span class="board-agent-name">${esc(agent.name)}</span>
          <small>${esc(agent.city)} · ${esc(agent.id)}</small></th>
        <td><span class="presence-status" data-status="${esc(agent.status)}">${esc(statuses[agent.status] ?? agent.status)}</span>
          ${agent.start != null ? '<br><small>Productive · ' + duration(agent.productiveMinutes) + '</small>' : ''}
          ${(agent.timing ?? []).map(flag => '<br><span class="attendance-alert">' + esc(flag) + '</span>').join('')}
          ${agent.timing?.includes('Late login') ? '<br><small>' + esc(agent.lateReason || 'Reason pending') + '</small>' : ''}
          ${reviewDetails(agent)}</td>
        <td>${distanceCell(agent)}${deviceHealth(agent.health)}</td>
        <td>${workModeLabel(agent.workMode)}${officeNetworkLabel(agent.officeNetwork)}</td>
        <td>${agent.workMode === 'home' && agent.start != null ? 'Home' :
          locationLabel(agent.loginLocation, agent.start, agent.workMode, officeSite)}</td>
        <td>${agent.workMode === 'home' && agent.end != null ? 'Home' :
          locationLabel(agent.logoutLocation, agent.end, agent.workMode, officeSite)}
          ${agent.workMode === 'office' && agent.end != null && !agent.logoutLocation?.withinOfficeRadius ?
            '<br><span class="attendance-alert">Review location</span>' : ''}</td>
      </tr>`).join('')}</tbody></table>
    </div>` : '<p class="subtle">Approved agents will appear here.</p>'}`;
}

const managerTabs = [
  ['overview', 'Overview'],
  ['registrations', 'Registrations', 'pendingAgents'],
  ['emergency', 'Emergency logout', 'emergencyLogoutRequests'],
  ['corrections', 'Correction requests', 'correctionRequests'],
  ['create-account', 'Create account'],
  ['trial', 'Trial and go-live'],
  ['roster', 'Roster and exceptions'],
  ['accounts', 'Agent accounts'],
  ['security', 'Security'],
  ['reports', 'Reports']
];

const seenManagerUpdates = new Map();

function refreshManagerNotifications() {
  for (const dot of app.querySelectorAll('[data-tab-notification]')) {
    const updates = dot.dataset.tabNotification;
    const storageKey = 'system1-seen-' + view.user.id + '-' + updates;
    const ids = view[updates].map(item =>
      JSON.stringify([item.id, item.day, item.registeredAt ?? item.requestedAt ?? item.proposal?.reportedAt]));
    if (!seenManagerUpdates.has(storageKey)) {
      try {
        seenManagerUpdates.set(storageKey, new Set(JSON.parse(localStorage.getItem(storageKey) ?? '[]')));
      } catch { seenManagerUpdates.set(storageKey, new Set()); }
    }
    const seen = seenManagerUpdates.get(storageKey);
    const unread = ids.some(id => !seen.has(id));
    const open = dot.parentElement.dataset.managerTab === managerTab;
    if (open && unread) {
      seenManagerUpdates.set(storageKey, new Set(ids));
      try { localStorage.setItem(storageKey, JSON.stringify(ids)); } catch {}
    }
    dot.hidden = open || !unread;
  }
}

function managerPanel(tab) {
  return `id="manager-panel-${tab}" role="tabpanel" aria-labelledby="manager-tab-${tab}"
    tabindex="0" ${tab === managerTab ? '' : 'hidden'}`;
}

function selectManagerTab(tab) {
  managerTab = tab.dataset.managerTab;
  for (const button of app.querySelectorAll('[data-manager-tab]')) {
    const selected = button === tab;
    button.setAttribute('aria-selected', String(selected));
    button.tabIndex = selected ? 0 : -1;
    document.getElementById(button.getAttribute('aria-controls')).hidden = !selected;
  }
  refreshManagerNotifications();
  tab.focus();
}

function managerDashboard(data) {
  const agents = data.agents.map(user => option(user.id, user.name + ' · ' + user.city)).join('');
  return `<div class="board-title"><h1>Team attendance</h1>
    <p class="subtle"><time datetime="${esc(data.today)}">${esc(headingDate.format(Date.parse(data.today + 'T12:00:00+05:30')))}</time>
      · Mumbai and Pune · India time</p></div>
    <div class="manager-tabs" role="tablist" aria-label="Attendance administration">
      ${managerTabs.map(([tab, label, updates]) => `<button type="button" role="tab"
        id="manager-tab-${tab}" aria-controls="manager-panel-${tab}" data-manager-tab="${tab}"
        aria-selected="${tab === managerTab}" tabindex="${tab === managerTab ? 0 : -1}">${label}
        ${updates ? `<span class="tab-notification" data-tab-notification="${updates}"
          role="img" aria-label="New updates" hidden></span>` : ''}
      </button>`).join('')}
    </div>
    <section class="panel" ${managerPanel('overview')}><div id="live-attendance">${liveAttendance(data.liveAgents, data.officeSite, data.trends)}</div></section>
    <section class="panel" ${managerPanel('registrations')}><div id="pending-registrations">${pendingRegistrations(data.pendingAgents)}</div></section>
    <section class="panel" ${managerPanel('emergency')}><div id="emergency-logout-requests">${emergencyLogoutRequests(data)}</div></section>
    <section class="panel" ${managerPanel('corrections')}><div id="correction-requests">${managerCorrections(data)}</div></section>
    <section class="panel" ${managerPanel('create-account')}><h2>Create account</h2>
      <form class="stack" data-api="agents">
        <label>Full name<input name="name" maxlength="100" required></label>
        <label>Work email for agents or username for management<input name="id" minlength="2" maxlength="81"
          autocapitalize="none" spellcheck="false" required></label>
        <label>City<select name="city">${option('Mumbai')}${option('Pune')}</select></label>
        <label>Access<select name="role">${option('agent', 'Agent')}${option('management', 'Management reporting')}</select></label>
        <label>Initial password<input name="password" type="password" minlength="8" maxlength="256" autocomplete="new-password" required></label>
        <div><button>Create account</button></div>
      </form></section>
    <section class="panel" ${managerPanel('trial')}><h2>Trial and go-live</h2>
      <form class="stack" data-api="trial">
        <label>Trial start<input name="start" type="date" value="${esc(data.trial.start)}" required></label>
        <label>Go-live date<input name="live" type="date" value="${esc(data.trial.live)}" required></label>
        <p class="subtle">Set go-live seven days after the trial starts.</p><div><button>Save dates</button></div>
      </form></section>
    <section class="panel" ${managerPanel('roster')}><h2>Roster, exceptions and corrections</h2>
      ${!agents ? '<p>Create an agent account to enter roster or review details.</p>' : `<form class="stack" data-api="review">
        <div class="grid">
          <label>Agent<select name="id">${agents}</select></label>
          <label>Date<input name="day" type="date" value="${data.today}" required></label>
          <label>Action<select name="action" id="review-action">
            ${[['off', 'Rostered day off'], ['working', 'Working day'], ['roster-week', 'Set weekly roster'], ['leave', 'Approved leave'],
              ['lunch-slot', 'Set lunch slot'], ['approve', 'Approve exception'], ['finding', 'Record violation'],
              ['correct', 'Correct times'], ['note', 'Document action taken']].map(entry => option(...entry)).join('')}
          </select></label>
        </div>
        <div id="review-fields"></div>
        <label>Review note<textarea name="note" maxlength="1000" required></textarea></label>
        <div><button>Save review</button></div>
      </form>`}
    </section>
    <section class="panel" ${managerPanel('accounts')}><h2>Agent accounts (${data.agents.length})</h2>
    ${data.agents.length ? data.agents.map(user => `<form class="row" data-api="remove-agent">
      <input type="hidden" name="id" value="${esc(user.id)}">
      <p><strong>${esc(user.name)}</strong> · ${esc(user.id)} · ${esc(user.city)}<br>
      <small>${user.acknowledgedAt ? 'Acknowledged ' + esc(stamp.format(user.acknowledgedAt)) : 'Acknowledgement pending'}</small></p>
      <button class="secondary" aria-label="Remove account for ${esc(user.id)}">Remove account</button>
    </form>`).join('') : '<p>No agent accounts yet.</p>'}
    </section>
    <section class="panel" ${managerPanel('security')}><div id="security-view">${securityView(data.security)}</div></section>
    <div ${managerPanel('reports')}>${report(data)}</div>`;
}

function managerCorrections(data) {
  const names = new Map(data.agents.map(agent => [agent.id, agent.name]));
  const rows = data.correctionRequests.map(({ id, day, reason, proposal }) => `<li>
    <div><strong>${esc(names.get(id) ?? id)}</strong> · ${esc(day)}
      <p>${esc(reason)}</p>
      <p>Proposed shift ${esc(proposal.start)}–${esc(proposal.end || 'open')} IST</p>
      ${proposal.breaks.map(item => `<div>${esc(breakNames[item.type])} · ${esc(item.start)}–${esc(item.end)}</div>`).join('')}
    </div>
    <form class="row" data-api="decide-correction">
      <input type="hidden" name="id" value="${esc(id)}">
      <input type="hidden" name="day" value="${esc(day)}">
      <button name="decision" value="approved">Approve</button>
      <button class="secondary" name="decision" value="declined">Decline</button>
    </form>
  </li>`).join('');
  return `<h2>Attendance correction requests (${data.correctionRequests.length})</h2>
    ${rows ? `<ul class="approval-list">${rows}</ul>` : '<p class="subtle">No pending requests.</p>'}`;
}

function report(data, inDialog = false) {
  const manager = data.user.role !== 'agent';
  const ids = new Map([...data.agents, ...(data.formerAgents ?? [])].map(user =>
    [user.id, user.role === 'former-agent' ? user.name + ' (former account)' : user.name]));
  const rows = data.rows;
  return `<section class="panel">${inDialog ? '' : '<h2>' + (manager ? 'Attendance report' : 'Attendance history') + '</h2>'}
    ${manager ? `<div class="row actions"><button class="secondary" data-period="day">Today</button>
      <button class="secondary" data-period="week">Previous week</button><button class="secondary" data-period="month">Previous month</button>
      <button class="secondary" data-export="week">Export previous week CSV</button>
      <button class="secondary" data-export="month">Export previous month CSV</button></div>` : ''}
    <form class="row actions" id="date-range">
      <label>From<input name="from" type="date" value="${esc(range.from || data.today.slice(0, 7) + '-01')}" required></label>
      <label>Through<input name="to" type="date" value="${esc(range.to || data.today)}" required></label>
      <button class="secondary">Apply dates</button>
    </form>
    ${rows.length ? `<div class="table-wrap actions" tabindex="0" role="region" aria-label="Attendance records">
    <table><thead><tr><th scope="col">Date</th>${manager ? '<th scope="col">Agent</th>' : ''}
    <th scope="col">Status</th><th scope="col">Work location</th><th scope="col">Login</th><th scope="col">Login location</th>
    <th scope="col">Logout</th><th scope="col">Logout location</th>
    <th scope="col">Productive</th><th scope="col">Distance away</th><th scope="col">Breaks</th><th scope="col">Review</th></tr></thead>
    <tbody>${rows.map(row => {
      const lateForShift = data.user.role === 'manager' && row.flags.includes('Late login');
      const reviewFlags = lateForShift ? row.flags.filter(flag => flag !== 'Late login') : row.flags;
      return `<tr><td>${row.day}${row.start == null ? '' : '<details><summary>Timeline</summary>' + shiftActivity(row) + '</details>'}</td>${manager ? '<td>' + esc(ids.get(row.id) ?? row.id) + '</td>' : ''}
      <td>${esc(row.status)}</td><td>${workModeLabel(row.workMode)}</td>
      <td>${time(row.start)}${lateForShift ? '<br><span class="attendance-alert">Late for shift</span>' : ''}
        ${row.lateReason ? '<br><small>' + esc(row.lateReason) + '</small>' : ''}</td>
      <td>${locationLabel(row.loginLocation, row.start, row.workMode, data.officeSite)}${officeNetworkLabel(row.officeNetwork)}</td>
      <td>${time(row.end)}${row.flags.includes('Early logout') ? '<br><span class="attendance-alert">Early logout</span>' : ''}</td><td>${locationLabel(row.logoutLocation, row.end, row.workMode, data.officeSite)}</td>
      <td>${row.disposition === 'leave' ? 'Excluded' : duration(row.productiveMinutes)}</td>
      <td>${row.distanceAwaySeconds ? distanceDuration(row.distanceAwaySeconds) : '—'}</td>
      <td>${row.breaks.length} · ${duration(row.breakMinutes)}${data.user.role === 'manager' && row.breakLimitExceeded ?
        '<br><span class="attendance-alert">Break limit exceeded</span>' : ''}${row.breaks.length ? `<details><summary>Times</summary>
        ${row.breaks.map(item => '<div>' + esc(breakNames[item.type]) + ' · ' + time(item.start) + '–' + time(item.end) + '</div>').join('')}</details>` : ''}
        ${row.inactivitySeconds ? '<br><small>Screen inactivity · ' + inactivityTime(row.inactivitySeconds) + '</small>' : ''}
        ${row.trackingGaps?.length ? `<details><summary>${trackingGapSummary(row)}</summary>
          <ul>${trackingGapItems(row)}</ul></details>` : ''}</td>
      <td>${reviewFlags.length ? esc(reviewFlags.join(', ')) : '—'}
      ${reviewDetails(row, !manager && row.day !== data.today)}
      ${row.emergencyLogoutStatus ? '<br><small>Emergency logout · ' + esc(row.emergencyLogoutStatus) + '</small>' : ''}
      ${row.trial ? '<br><small>Trial / pre-live</small>' : row.step ? '<br><small>' + steps[Math.min(row.step, 4) - 1] + '</small>' : ''}
      ${row.reviews?.length ? '<details><summary>Review notes</summary>' + row.reviews.map(review =>
        '<p><small>' + esc(stamp.format(review.at)) + '</small><br>' + esc(review.note) + '</p>').join('') + '</details>' : ''}</td>
    </tr>`;
    }).join('')}</tbody></table></div>` : '<p class="subtle actions">No attendance records for these dates.</p>'}
  </section>`;
}

function renderAccount(user) {
  account.hidden = false;
  const name = user.name.trim() || user.id;
  document.querySelector('#account-name').textContent = name.split(/\s+/)[0];
  document.querySelector('#avatar').textContent = name.slice(0, 1).toUpperCase();
  const agent = user.role === 'agent' && !distanceTest;
  account.querySelector('[data-panel="location"]').hidden = !agent;
  account.querySelector('[data-panel="correction"]').hidden = !agent && (user.role !== 'manager' || distanceTest);
  account.querySelector('[data-panel="history"]').hidden = distanceTest;
  account.querySelector('form').before(preferences);
  applyTheme();
}

function locationOptions({ current, today }) {
  const label = '<p>Today’s location · <strong>' + workModeLabel(current.workMode) + '</strong></p>';
  if (current.disposition === 'leave') return '<p>You’re on approved leave today.</p>';
  if (current.start != null || current.end != null) return label +
    '<p>You can change work location before shift login. Contact your manager to correct a recorded shift.</p>';
  return label + `<form class="stack" data-api="work-mode">
    <input type="hidden" name="day" value="${esc(today)}">
    ${current.workMode ? '<input type="hidden" name="previousMode" value="' + esc(current.workMode) + '">' : ''}
    ${current.workMode !== 'office' ? '<button name="mode" value="office">Switch to Office</button>' : ''}
    ${current.workMode !== 'home' ? '<button name="mode" value="home">Switch to Work from home</button>' : ''}
    <small>You can change this until you log in for your shift.</small>
  </form>`;
}

function correctionPanel({ current, today, correctionRequests }) {
  const status = correctionStatus(correctionRequests);
  if (current.correctedAt) return status + '<p>Today’s attendance has already been corrected.</p>';
  if (current.disposition === 'leave') return status + '<p>You’re on approved leave today.</p>';
  if (current.correctionRequest?.status === 'pending') return status + '<p>Your request is awaiting review.</p>';
  return status + `<form class="stack" data-api="request-correction">
    <input type="hidden" name="day" value="${esc(today)}">
    <p>Enter today’s actual shift and break times in IST. Include every break you took.</p>
    ${correctionTimes(current)}
    <label>Reason<textarea name="reason" maxlength="300" required></textarea></label>
    <div><button>Request correction</button></div>
  </form>`;
}

function pairingHelp() {

  return `<details class="pair-help">
    <summary><span aria-hidden="true">?</span> How to pair</summary>
    <div class="pair-guide">
      ${shiftDownload()}
      <strong>Website → Android phone</strong>
      <ol>
        <li>Install the app above on your Android phone.</li>
        <li>On your laptop, review the location consent and tick the box if you agree. Select <b>Start pairing</b>.</li>
        <li>Keep the waiting screen open. It shows your username and a one-time pairing code.</li>
      </ol>
      <strong>Android phone → Website</strong>
      <ol>
        <li>Open <b>${localPortal ? 'SFL Shift Local' : 'SFL Shift'}</b>. If you started on your phone, first open your laptop’s account menu and choose <b>Pair devices</b>.</li>
        <li>Within 10 minutes, enter the displayed username and one-time code. Tap <b>Pair and enable automatic checks</b>.</li>
        <li>Allow precise location and notifications. Check for <b>Phone paired</b> on the laptop.</li>
      </ol>
      <p><b>Still waiting?</b> Check both internet connections and your username. If the request expired, reopen Pair devices and start again.</p>
    </div>
  </details>`;
}

function deviceSetup(data) {
  const devices = data.devices ?? {};
  return `<form class="stack" data-api="register-device">
    <p>${devices.here ? 'This browser is registered.' : devices.registered ? 'A different browser is registered.' : 'Set up SFL Shift on your Android phone.'}
    </p>
    <input type="hidden" name="action" value="register">
    ${pairingHelp()}
    ${devices.registered ? '<p>Revoke the old pairing in Security or ask your manager before replacing it.</p>' : `<small>Start pairing to get a one-time code valid for 10 minutes.</small>
    <label class="check pair-consent">
      <input type="checkbox" name="consent" value="yes" required>
      <span><strong>I agree to automatic location checks</strong>
        During working shifts, my phone and laptop share their locations, even when my phone is locked.
        My manager can see my phone’s battery level, connection status, distance status and time away.
        Confirmed time away reduces productive time. I can stop sharing at any time.</span>
    </label>
    <button>Start pairing</button>`}
  </form>`;
}

function accountSettings(user) {
  return `<div class="stack"><div><strong>${esc(user.name)}</strong><br>${esc(user.id)}
    <br><small>${esc([user.city, user.role].filter(Boolean).join(' · '))}</small></div>
    <label>Theme on this device<select id="theme-choice">
      <option value="system">Use device setting</option><option value="light">Light</option><option value="dark">Dark</option>
    </select></label>
    ${user.role === 'manager' ? '<p>Two-factor authentication is active. Manage paired devices in the Security tab.</p>' : ''}</div>`;
}

function closeAccount() {
  account.open = false;
  account.querySelector('summary').focus();
}
account.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || button === themeToggle || button.form) return;
  const page = button.dataset.panel;
  closeAccount();
  if (!page) return;
  if (view.user.role === 'manager' && ['history','correction'].includes(page)) {
    selectManagerTab(document.querySelector('#manager-tab-' + (page === 'history' ? 'reports' : 'corrections')));
    return;
  }
  if (view.user.role === 'management' && page === 'history') {
    document.querySelector('#date-range').scrollIntoView();
    return;
  }
  panel.dataset.page = page;
  panelError.textContent = '';
  document.querySelector('#panel-title').textContent = button.textContent;
  if (page === 'settings') {
    content.innerHTML = accountSettings(view.user);
    content.querySelector('select').value = themePreference || 'system';
  } else if (page === 'devices') content.innerHTML = deviceSetup(view);
  else if (page === 'location') content.innerHTML = locationOptions(view);
  else if (page === 'correction') content.innerHTML = correctionPanel(view);
  else content.innerHTML = report(view, true);
  panel.showModal();
  panel.scrollTop = 0;
});
panel.addEventListener('close', () => {
  if (!panel.open) content.replaceChildren();
});
document.addEventListener('click', event => {
  if (!account.contains(event.target)) account.open = false;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && account.open) closeAccount();
});
account.addEventListener('focusout', event => {
  if (event.relatedTarget && !account.contains(event.relatedTarget)) account.open = false;
});

async function load() {
  resetPatterns();
  try {
    view = await request('dashboard?' + new URLSearchParams(range));
    renderAccount(view.user);
    if (distanceTest) {
      app.innerHTML = `<section class="panel sign-in stack">
        <h1>Phone distance test</h1>
        <p>Test for up to 30 minutes without changing attendance. This replaces an active distance check.</p>
        <p>Use Pair devices in the account menu first. Keep this tab visible, enable SFL Shift, then lock your phone.</p>
        <button type="button" id="distance-toggle">Start test</button>
        ${bluetoothControls()}
        <p role="status" id="distance-state">Ready to test</p>
        <small>Readings must show more than 15 metres of separation for 300 seconds after allowing for location accuracy.</small>
        <a href="/">Return to attendance</a></section>`;
      showRadio();
      void startScreenInactivity();
      return;
    }
    const heading = view.user.role === 'manager' ? managerDashboard(view) :
      view.user.role === 'agent' ? agentDashboard(view) : '<h1>Team attendance</h1>';
    const logoutOptionsOpen = app.querySelector('.logout-options')?.open;
    const emergencyOpen = app.querySelector('#emergency-logout')?.open;
    const gapsOpen = app.querySelector('#tracking-gaps')?.open;
    app.innerHTML = view.user.role === 'management' ? heading + report(view) : heading;
    if (panel.open && panel.dataset.page === 'history') content.innerHTML = report(view, true);
    if (view.user.role === 'manager') refreshManagerNotifications();
    if (logoutOptionsOpen) app.querySelector('.logout-options')?.setAttribute('open', '');
    if (emergencyOpen) app.querySelector('#emergency-logout')?.setAttribute('open', '');
    if (gapsOpen) app.querySelector('#tracking-gaps')?.setAttribute('open', '');
    if (view.user.role === 'agent') {
      if (view.shiftDistanceEnabled && view.devices?.here && view.current.status === 'Working' &&
          pausedShift !== view.current.start) startDistance();
      void startScreenInactivity();
      void syncScreenInactivity();
      showRadio();
    }
  } catch (error) {
    if (error.status === 401) signIn();
    else if (!view) signIn('', 'Attendance is temporarily unavailable. You can retry signing in when the service is back.');
    else { app.innerHTML = '<p>Attendance could not be loaded. Reload the page to retry.</p>'; message(error.message); }
  } finally { app.setAttribute('aria-busy', 'false'); }
}

document.addEventListener('change', event => {
  if (event.target.id === 'theme-choice') {
    themePreference = event.target.value === 'system' ? undefined : event.target.value;
    try {
      if (themePreference) localStorage.setItem('system1-theme', themePreference);
      else localStorage.removeItem('system1-theme');
    } catch {}
    applyTheme();
    return;
  }
  if (event.target.id !== 'review-action') return;
  const action = event.target.value;
  const target = document.querySelector('#review-fields');
  if (action === 'correct') {
    target.innerHTML = `<div class="stack"><div class="grid">
      <label>Login<input type="time" name="start" required></label>
      <label>Logout<input type="time" name="end"></label>
      <label>Reported at (India time)<input type="datetime-local" name="reportedAt" required></label>
      </div>${Object.entries(breakNames).map(([kind, label]) => `<div class="grid"><label>${label} start<input type="time" name="${kind}-start"></label>
      <label>${label} end<input type="time" name="${kind}-end"></label></div>`).join('')}</div>`;
  } else if (action === 'finding' || action === 'approve') {
    target.innerHTML = '<label>Policy flag<select name="value">' + (action === 'finding' ? findings : exceptions).map(item => option(item)).join('') + '</select></label>';
  } else if (action === 'lunch-slot') {
    target.innerHTML = '<label>Lunch start (India time)<input type="time" name="value" min="13:00" max="15:00" required></label>';
  } else if (action === 'roster-week') {
    target.innerHTML = '<p class="subtle">Select the weekly day off in the Date field. The roster runs Sunday through Saturday and retains approved leave.</p>';
  } else target.innerHTML = '';
});
function reportRange(period) {
  const date = new Date(view.today + 'T12:00:00Z');
  const iso = value => value.toISOString().slice(0, 10);
  if (period === 'day') return { from: view.today, to: view.today };
  if (period === 'week') {
    date.setUTCDate(date.getUTCDate() - date.getUTCDay() - 1);
    const to = iso(date);
    date.setUTCDate(date.getUTCDate() - 6);
    return { from: iso(date), to };
  }
  if (period === 'month') {
    date.setUTCDate(0);
    const to = iso(date);
    date.setUTCDate(1);
    return { from: iso(date), to };
  }
}

async function exportReport(period) {
  const dates = reportRange(period);
  const data = await request('dashboard?' + new URLSearchParams(dates));
  const values = [['Agent ID', 'Agent', 'City', 'From', 'Through', 'Productive minutes', 'Screen inactivity minutes',
    'Untracked minutes', 'Distance away minutes', 'Additional away deduction minutes',
    'Missed shifts', 'Approved exceptions', 'Actions taken']];
  const rowsByAgent = new Map();
  for (const row of data.rows) {
    if (!rowsByAgent.has(row.id)) rowsByAgent.set(row.id, []);
    rowsByAgent.get(row.id).push(row);
  }
  for (const agent of [...data.agents, ...(data.formerAgents ?? [])]) {
    const rows = rowsByAgent.get(agent.id) ?? [];
    const approvals = rows.flatMap(row => [
      ...(row.approvals ?? []),
      ...(row.emergencyLogoutStatus === 'approved' ? ['Emergency logout'] : [])
    ].map(item => row.day + ' ' + item));
    const actions = rows.flatMap(row => (row.reviews ?? [])
      .filter(review => ['note', 'finding', 'correct', 'correction-request'].includes(review.action))
      .map(review => row.day + ' ' + review.note));
    values.push([agent.id, agent.name, agent.city, dates.from, dates.to,
      rows.reduce((total, row) => total + (row.end == null ? 0 : row.productiveMinutes ?? 0), 0),
      Math.floor(rows.reduce((total, row) => total + (row.inactivitySeconds ?? 0), 0) / 60),
      Math.floor(rows.reduce((total, row) => total + (row.untrackedSeconds ?? 0), 0) / 60),
      Math.floor(rows.reduce((total, row) => total + (row.distanceAwaySeconds ?? 0), 0) / 60),
      Math.floor(rows.reduce((total, row) => total + (row.awayOnlySeconds ?? 0), 0) / 60),
      rows.filter(row => row.flags.includes('Missed attendance')).length,
      approvals.join('\n'), actions.join('\n')]);
  }
  const cell = value => {
    const text = String(value ?? '');
    const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  const csv = '\uFEFF' + values.map(row => row.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'attendance-' + dates.from + '-to-' + dates.to + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

document.addEventListener('keydown', event => {
  const tab = event.target.closest('[data-manager-tab]');
  if (!tab || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = [...tab.parentElement.querySelectorAll('[data-manager-tab]')];
  const index = tabs.indexOf(tab);
  const next = { Home: 0, End: tabs.length - 1, ArrowLeft: (index + tabs.length - 1) % tabs.length,
    ArrowRight: (index + 1) % tabs.length };
  event.preventDefault();
  selectManagerTab(tabs[next[event.key]]);
});

document.addEventListener('click', async event => {
  const tab = event.target.closest('[data-manager-tab]');
  if (tab) {
    selectManagerTab(tab);
    return;
  }
  if (event.target.id === 'connect-ble' && distanceRun) {
    try {
      await proximity.choose();
      showRadio('Checking the selected phone…');
      if (distanceRun) void laptopCheck(distanceRun);
    } catch (error) {
      showRadio(error.name === 'NotFoundError' ? 'No phone selected. Check that SFL Shift shows Bluetooth ready.' :
        'Bluetooth unavailable. Check browser permissions and both Bluetooth switches.');
    }
    return;
  }
  if (event.target.id === 'forget-ble' && distanceRun) {
    proximity.disable();
    showRadio();
    void laptopCheck(distanceRun);
    return;
  }
  if (event.target.id === 'test-activity') {
    await startScreenInactivity(true);
    return;
  }
  if (event.target.id === 'distance-toggle') {
    if (distanceRun) {
      pausedShift = view.current.start;
      stopDistance();
      event.target.textContent = distanceTest ? 'Start test' : 'Resume sharing';
      document.querySelector('#distance-state').textContent = 'Stopped';
    } else {
      pausedShift = undefined;
      startDistance();
    }
    return;
  }
  if (event.target.id === 'enable-screen-inactivity') {
    await startScreenInactivity(true);
    return;
  }
  const authView = event.target.dataset.authView;
  if (authView) {
    if (authView === 'register') register();
    else signIn();
    app.querySelector('input').focus();
    return;
  }
  if (event.target.dataset.export) {
    try { await exportReport(event.target.dataset.export); }
    catch (error) { message(error.message); }
    return;
  }
  const period = event.target.dataset.period;
  if (!period) return;
  range = reportRange(period);
  await load();
});
document.addEventListener('submit', async event => {
  const form = event.target;
  if (!form.dataset.api && form.id !== 'date-range') return;
  event.preventDefault();
  panelError.textContent = '';
  const data = Object.fromEntries(new FormData(form, event.submitter ?? undefined));
  if (form.dataset.api === 'explain-activity') data.flaggedAt = Number(data.flaggedAt);
  if (form.dataset.api === 'revoke-device' && !confirm('Revoke pairing for ' + data.id + '? The phone will stop sharing and other sessions will be signed out.')) return;
  if (form.dataset.api === 'remove-agent' && !confirm('Remove ' + data.id +
    '? They will be signed out. This email can be used for a new account. Past attendance will stay separate in reports.')) return;
  const buttons = [...form.querySelectorAll('button[type="submit"], button:not([type])')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    if (form.id === 'date-range') {
      if (data.from > data.to) throw new Error('The start date must be on or before the end date.');
      range = data;
    } else {
      if (form.dataset.api === 'sign-in') {
        try {
          localStorage.portalDevice ||= crypto.randomUUID();
          data.device = localStorage.portalDevice;
        } catch { /* Browser storage may be disabled. */ }
      }
      if (form.dataset.api === 'attendance' && ['login', 'logout'].includes(data.action)) {
        message('Getting your location…');
        try { data.location = await captureLocation(); }
        catch (error) {
          if (data.action !== 'logout' || view.current.workMode !== 'office' ||
              !confirm(error.message + ' Log out with an unverified location for manager review?')) throw error;
          data.locationUnavailable = true;
        }
      }
      if (data.action === 'correct' || form.dataset.api === 'request-correction') {
        if (data.reportedAt) data.reportedAt += ':00+05:30';
        data.breaks = Object.keys(breakNames).map(type => ({
          type, start: data[type + '-start'], end: data[type + '-end']
        })).filter(item => item.start || item.end).sort((a, b) => a.start.localeCompare(b.start));
      }
      const result = await request(form.dataset.api, data);
      if (form.dataset.api === 'revoke-device') message('Pairing revoked. The user can now sign in and pair again.');
      if (form.dataset.api === 'sign-in' && result.challenge) {
        const box=document.createElement('div');
        box.className='stack';
        box.innerHTML = result.setup ?
          '<strong>Set up manager two-factor authentication</strong><p>In your authenticator app, add a time-based account named SFL Manager. Enter this private setup key within 10 minutes.</p><code class="factor-key"></code>' : '';
        if (result.setup) {
          box.querySelector('code').textContent=result.setup;
          const nonce=document.createElement('input');
          nonce.type='hidden'; nonce.name='nonce'; nonce.value=result.nonce;
          box.append(nonce);
        }
        box.insertAdjacentHTML('beforeend','<label>Authenticator code'+(result.setup?'':' or recovery code')+'<input name="factor" autocomplete="one-time-code" maxlength="20" required></label><button type="button" class="secondary" data-auth-view="sign-in">Restart sign-in</button>');
        form.querySelector('[name=id]').readOnly=true;
        form.querySelector('.row').before(box);
        form.querySelector('[name=factor]').focus();
        return;
      }
      if (form.dataset.api === 'sign-in' && result.recoveryCodes) {
        app.innerHTML='<section class="panel sign-in stack"><h1>Save your recovery codes</h1><p>Keep these private in a password manager. Each code works once with your password. They will only appear here once.</p><pre></pre><button type="button">I saved my codes</button></section>';
        app.querySelector('pre').textContent=result.recoveryCodes.join('\n');
        app.querySelector('button').addEventListener('click',()=>load(),{once:true});
        return;
      }
      if (form.dataset.api === 'register-device') {
        if (!form.isConnected || !panel.open) return;
        if (result.requestId) {
          content.innerHTML = `<p>On your Android phone, open SFL Shift and enter this portal username.</p>
            <h2>${esc(result.id)}</h2><p>One-time code</p><h2 id="pair-secret">${esc(result.code)}</h2><p>Enter this code within 10 minutes, then tap <strong>Pair and enable automatic checks</strong>.</p>
            <p role="status" id="pair-status">Waiting for your phone…</p>${pairingHelp()}`;
          const status = content.querySelector('#pair-status');
          const secret = content.querySelector('#pair-secret');
          setTimeout(()=>secret.remove(), 600000);
          const checkPair = async () => {
            if (!panel.open || !status.isConnected) return;
            try {
              const state = await request('pair-status?request=' + encodeURIComponent(result.requestId));
              if (!panel.open || !status.isConnected) return;
              if (state.paired) {
                panel.close();
                await load();
                message('Phone paired. Distance checks start automatically during working shifts.');
                return;
              }
              if (!state.waiting) {
                content.querySelector('#pair-secret')?.remove();
                status.textContent = 'Pairing expired or cancelled. Reopen Pair devices to try again.';
                return;
              }
              status.textContent = 'Waiting for your phone…';
            } catch (error) {
              if (error.status === 401) return signIn();
              status.textContent = 'Connection interrupted. Checking again…';
            }
            setTimeout(checkPair, 4000);
          };
          setTimeout(checkPair, 3000);
          return;
        }

      }
      if (panel.contains(form)) panel.close();
      if (form.dataset.api === 'register') {
        signIn(result.id, 'Registration submitted. You can sign in once an admin approves your account.');
        app.querySelector('[name="password"]').focus();
        message('Registration sent for admin approval.');
        return;
      }
      if (['sign-in', 'sign-out'].includes(form.dataset.api)) {
        range = {};
        managerTab = 'overview';
      }
      if (form.dataset.api === 'attendance') message(result.warning || 'Attendance updated.');
      if (form.dataset.api === 'late-reason') message('Your late login reason was saved.');
      if (form.dataset.api === 'explain-activity') message('Explanation saved for your manager.');
      if (form.dataset.api === 'work-mode') message('Today’s work location: ' + workModeLabel(data.mode));
      if (form.dataset.api === 'approve-agent') message('Account approved. The agent can now sign in.');
      if (form.dataset.api === 'remove-agent') message('Account removed. The email can be reused. Past attendance remains in Reports.');
      if (form.dataset.api === 'emergency-logout') message('Emergency logout request sent to Roopesh.');
      if (form.dataset.api === 'decide-emergency-logout') message('Emergency logout request ' + data.decision + '.');
      if (form.dataset.api === 'request-correction') message('Correction request sent to Roopesh.');
      if (form.dataset.api === 'decide-correction') message('Correction request ' + data.decision + '.');
      if (['review', 'agents', 'trial', 'acknowledge'].includes(form.dataset.api)) message('Saved.');
    }
    await load();
  } catch (error) {
    if (form.dataset.api === 'register-device') form.reset();
    if (form.dataset.api === 'sign-in' && form.elements.factor) {
      form.elements.factor.value='';
      form.elements.factor.focus();
    }
    if (panel.open && panel.contains(form)) panelError.textContent = error.message;
    else message(error.message);
  }
  finally { buttons.forEach(button => { button.disabled = false; }); }
});
let polling = false;
async function refreshDashboard() {
  if (distanceTest) return;
  const approvals = document.querySelector('#pending-registrations');
  if (view?.user.role === 'manager' && approvals) {
    try {
      const data = await request('dashboard');
      if (!approvals.isConnected) return;
      const security = document.querySelector('#security-view');
      if (security && !security.querySelector('button:disabled') && JSON.stringify(data.security)!==JSON.stringify(view.security)) {
        view.security=data.security;
        security.innerHTML=securityView(data.security);
      }
      const live = document.querySelector('#live-attendance');
      if (live && (JSON.stringify(data.liveAgents) !== JSON.stringify(view.liveAgents) ||
          JSON.stringify(data.trends) !== JSON.stringify(view.trends))) {
        view.trends = data.trends;
        const offsets = [...live.querySelectorAll('.chart-columns')].map(el => el.scrollLeft);
        view.liveAgents = data.liveAgents;
        const offset = live.querySelector('.board-table')?.scrollLeft ?? 0;
        live.innerHTML = liveAttendance(data.liveAgents, data.officeSite, data.trends);
        live.querySelectorAll('.chart-columns').forEach((el,i) => el.scrollLeft = offsets[i] ?? 0);
        const table = live.querySelector('.board-table');
        if (table) table.scrollLeft = offset;
      }
      if (approvals.isConnected && JSON.stringify(data.pendingAgents) !== JSON.stringify(view.pendingAgents)) {
        view.pendingAgents = data.pendingAgents;
        approvals.innerHTML = pendingRegistrations(data.pendingAgents);
      }
      const requests = document.querySelector('#emergency-logout-requests');
      if (approvals.isConnected && requests &&
        JSON.stringify(data.emergencyLogoutRequests) !== JSON.stringify(view.emergencyLogoutRequests) &&
        !requests.querySelector('button:disabled')) {
        const previous = new Set(view.emergencyLogoutRequests.map(item => item.id + '/' + item.day));
        if (data.emergencyLogoutRequests.some(item => !previous.has(item.id + '/' + item.day))) {
          message('New emergency logout request. Open Emergency logout requests to review it.');
        }
        view.emergencyLogoutRequests = data.emergencyLogoutRequests;
        requests.innerHTML = emergencyLogoutRequests(data);
      }
      const corrections = document.querySelector('#correction-requests');
      if (corrections && !corrections.querySelector('button:disabled') &&
        JSON.stringify(data.correctionRequests) !== JSON.stringify(view.correctionRequests)) {
        view.correctionRequests = data.correctionRequests;
        corrections.innerHTML = managerCorrections(data);
      }
      refreshManagerNotifications();
    } catch (error) { if (error.status === 401) signIn(); }
    return;
  }
  if (view?.user.role !== 'agent' || !document.querySelector('#productive')) return;
  const heading = landingHeading(view.user, view.current.status, Date.now());
  document.querySelector('#agent-greeting').textContent = heading.title;
  document.querySelector('#agent-date').textContent = heading.date;
  document.querySelector('#final-hour').hidden = !heading.finalHour;
  try {
    const data = await request('dashboard');
    const notices = document.querySelector('#shift-notices');
    const health = document.querySelector('#device-health');
    if (notices && notices.innerHTML !== shiftNotices(data)) notices.innerHTML = shiftNotices(data);
    if (health) health.innerHTML = deviceHealth(data.health);
    const decision = data.current.emergencyLogout?.status;
    if (decision && decision !== 'pending' && decision !== view.current.emergencyLogout?.status) {
      message('Roopesh ' + decision + ' your emergency logout request.');
    }
    if (data.today !== view.today || data.current.status !== view.current.status ||
      data.current.emergencyLogout?.status !== view.current.emergencyLogout?.status ||
      data.current.correctionRequest?.status !== view.current.correctionRequest?.status ||
      data.current.workMode !== view.current.workMode || data.devices?.here !== view.devices?.here) return await load();
    const reviews = document.querySelector('#pattern-reviews');
    if (reviews && !reviews.contains(document.activeElement) && (JSON.stringify(data.current.activityReviews) !== JSON.stringify(view.current.activityReviews) ||
      JSON.stringify(data.current.distanceReviews) !== JSON.stringify(view.current.distanceReviews))) {
      const draftKey = form => (form.elements.kind?.value ?? 'activity') + form.elements.flaggedAt.value;
      const drafts = new Map([...reviews.querySelectorAll('form')].map(form =>
        [draftKey(form), form.elements.reason.value]));
      reviews.innerHTML = agentReviews(data.current);
      for (const form of reviews.querySelectorAll('form')) form.elements.reason.value = drafts.get(draftKey(form)) ?? '';
    }
    if (reviews?.contains(document.activeElement)) {
      data.current.activityReviews = view.current.activityReviews;
      data.current.distanceReviews = view.current.distanceReviews;
    }
    view.current = data.current;
    updateShiftTimers(data.current);
  } catch (error) { if (error.status === 401) signIn(); }
}
const inactivityTime = (seconds = 0) => Math.floor(seconds / 60) + 'm ' + seconds % 60 + 's';
const trackingGapSummary = current => 'Untracked time · ' + inactivityTime(current.untrackedSeconds);
const trackingGapItems = current => (current.trackingGaps ?? []).map(gap =>
  `<li>${gap.reason === 'closed' ? 'Portal tab closed or left' : 'Tracking interrupted'} ·
    ${time(gap.start)}–${time(gap.end)} IST</li>`).join('');

function inactivityStatus(current) {
  if (current.inactivityActive) return 'Tracking screen inactivity';
  if (idleDetector) return 'Starts at screen lock or after 5 minutes idle';
  return 'IdleDetector' in window ? 'Browser permission required' : 'Use a browser that supports idle detection';
}

function breakNote(current) {
  if (current.shiftProgress?.allowanceMs < 0 || current.breakMinutes > 60) return 'Over the 60 min limit';
  return current.breakWarningDue || current.breakMinutes >= 50 ? '50 min reached · 60 min daily limit' : 'of 60 min';
}

function updateShiftTimers(current) {
  const productive = document.querySelector('#productive');
  if (!productive) return;
  productive.textContent = duration(current.productiveMinutes);
  const summary = document.querySelector('#shift-progress');
  if (summary) {
    lastProgressUpdate = performance.now();
    summary.innerHTML = shiftProgress(current);
  }
  const timeline = document.querySelector('.hero .shift-activity');
  if (timeline) {
    const template = document.createElement('template');
    template.innerHTML = shiftActivity(current);
    const next = template.content.firstElementChild;
    if (!timeline.isEqualNode(next)) {
      const scroll = timeline.querySelector('ol')?.scrollTop ?? 0;
      timeline.replaceWith(next);
      if (scroll) next.querySelector('ol').scrollTop = scroll;
    }
  }
  document.querySelector('#break-time').textContent = duration(current.breakMinutes);
  document.querySelector('#break-stat').dataset.critical = String(current.breakTimeCritical);
  document.querySelector('#break-time-note').textContent = breakNote(current);
  document.querySelector('#screen-inactivity-time').textContent = inactivityTime(current.inactivitySeconds);
  document.querySelector('#screen-inactivity-status').textContent = inactivityStatus(current);
  const gaps = document.querySelector('#tracking-gaps');
  const gapList = document.querySelector('#tracking-gap-list');
  gaps.hidden = !current.trackingGaps?.length;
  document.querySelector('#tracking-gap-summary').textContent = trackingGapSummary(current);
  const items = trackingGapItems(current);
  if (gapList.innerHTML !== items) gapList.innerHTML = items;
  const progress = document.querySelector('#productive-progress');
  if (progress) progress.value = Math.min(480, current.productiveMinutes);
}

window.addEventListener('pagehide', () => {
  if (distanceTest) return;
  const current = view?.user.role === 'agent' && view.current;
  if (!idleDetector || !current || current.start == null || current.end != null) return;
  const payload = new Blob([JSON.stringify({ day: view.today, state: 'closed', tabId: trackingTabId })],
    { type: 'application/json' });
  navigator.sendBeacon('/api/screen-inactivity', payload);
});
window.addEventListener('pageshow', syncScreenInactivity);
setInterval(() => {
  for (const cell of document.querySelectorAll('[data-distance-expiry]')) {
    if (cell.dataset.distanceExpiry && Date.now() >= Number(cell.dataset.distanceExpiry)) {
      cell.textContent = 'No recent reading';
      cell.removeAttribute('data-distance-expiry');
    } else {
      const timer = cell.querySelector('[data-distance-start]');
      if (timer) timer.textContent = distanceClock(Number(timer.dataset.distanceStart));
    }
  }
  const left = document.querySelector('#work-left');
  if (left && !document.hidden && view?.current?.shiftProgress) {
    left.textContent = workCountdown(view.current, performance.now() - lastProgressUpdate);
  }
}, 1000);
setInterval(syncScreenInactivity, 15_000);
setInterval(async () => {
  if (polling || document.hidden) return;
  polling = true;
  try { await refreshDashboard(); }
  finally { polling = false; }
}, 5_000);
await load();

function deviceHealth(h) {
  if (!h) return '';
  return `<div class="health-strip"><strong>${esc(h.connection)}</strong>
    <small>GPS · ${esc(h.gps ?? 'Unavailable')} · Bluetooth · ${esc(h.bluetooth ?? 'Unavailable')}</small>
    <small>Phone battery · ${h.battery == null ? 'Unavailable' : h.battery + '%'}
    ${h.last ? ' · Last fix ' + time(h.last) + ' IST' : ''}</small></div>`;
}

function shiftNotices({current:c,health:h,today}) {
  const notices = [];
  const now = Date.now();
  const start = Date.parse(today + 'T10:00:00+05:30');
  if (c.disposition === 'working' && !c.start && now >= start-600000 && now < start)
    notices.push('Your shift starts at 10 AM IST.');
  const lunch = c.breaks.find(b => b.type === 'lunch' && b.end == null);
  if (lunch && now >= lunch.start + 35*60000 && now < lunch.start + 40*60000)
    notices.push('Lunch ends at ' + time(lunch.start + 40*60000) + ' IST.');
  if (h?.bluetooth === 'Disconnected') notices.push('Bluetooth interrupted. Check your phone connection.');
  if (h?.awayStart != null) notices.push('Distance-away timer started at ' + time(h.awayStart) + ' IST.');
  if (c.productiveMinutes >= 480 && c.end == null) notices.push('You have completed 8 productive hours. Check your logout requirements.');
  return notices.map(n => '<p class="attendance-alert">' + n + '</p>').join('');
}

function charts(agents, trends) {
  if (!trends) return '';
  const working = a => a.status === 'Working';
  const bar = (label,n,max,display=n) => `<div class="metric-line"><span>${esc(label)}</span>
    <progress aria-label="${esc(label)}" max="${max || 1}" value="${n}"></progress><b>${display}</b></div>`;
  const city = name => {
    const team = agents.filter(a => a.city?.toLowerCase() === name.toLowerCase());
    const n = team.filter(working).length;
    return bar(name,n,team.length,n+' / '+team.length);
  };
  const columns = (title,points,unit) => {
    const max = Math.max(1,...points.map(p => p.value ?? 0));
    return `<section><h4>${title}</h4><div class="chart-columns">${points.map(p => {
      const value = p.value == null ? '—' : p.value.toFixed(1);
      return `<div title="${p.label} · ${value} ${unit}"><small>${value}</small>
        <svg viewBox="0 0 10 60" preserveAspectRatio="none" aria-hidden="true"><rect x="1" width="8"
        y="${60-60*p.value/max}" height="${60*p.value/max}" rx="1"/></svg><small>${p.label}</small></div>`;
    }).join('')}</div></section>`;
  };
  const days = trends.daily.map(d => ({label:d.day.slice(8)+'/'+d.day.slice(5,7),
    value:d.completed ? d.minutes/d.completed/60 : null}));
  return `<div class="team-charts"><section><h4>Live attendance</h4>
    ${['Working','On break','Screen inactivity','Distance away','Not started'].map(s => bar(s,agents.filter(a => a.status === s).length,agents.length)).join('')}
    </section><section><h4>Available now · by city</h4>${city('Mumbai')}${city('Pune')}
      <small>Working agents excluding confirmed time away.</small></section>
    ${columns('Hourly availability · average agents working (IST)',trends.hours.map(h => ({
      label:String(h.hour).padStart(2,'0')+'h',value:h.available})), 'agents')}
    ${columns('Last 7 days · average productive hours',days.slice(-7),'hours')}
    ${columns('Last 30 days · average productive hours',days,'hours')}
    <small>Completed shifts only. A dash means no completed shifts. Dates use DD/MM.</small></div>`;
}

function securityView(security) {
  if (!security) return '';
  const format = value => value ? esc(stamp.format(value))+' IST' : '—';
  return `<h2>Paired devices</h2>
    <p>Revoke a lost or replaced device before issuing a new pairing code. Revoking closes the user’s other sessions.</p>
    ${security.devices.length ? security.devices.map(d=>`<form class="row" data-api="revoke-device">
      <input type="hidden" name="id" value="${esc(d.id)}">
      <p><strong>${esc(d.name)}</strong> · ${esc(d.id)}<br>
      <small>${d.pending?'Pairing pending':'Paired '+format(d.pairedAt)} · Last reading this shift ${format(d.last)}</small></p>
      <button class="secondary">Revoke pairing</button></form>`).join('') : '<p>No paired devices or pending requests.</p>'}
    <h2>Security history</h2>
    <small>Latest 150 events · Up to 5,000 retained</small>
    <div class="table-wrap"><table><thead><tr><th>When</th><th>Account</th><th>Action</th><th>Target</th></tr></thead>
    <tbody>${security.events.map(e=>`<tr><td>${format(e.at)}</td><td>${esc(e.actor)}</td><td>${esc(e.action)}</td><td>${esc(e.target)}</td></tr>`).join('')}</tbody></table></div>`;
}
