import { serveLocalPhone } from './local-phone.js';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { openStore, credentials } from './models/store.js';
import { api } from './routes/api.js';
import { checkActiveShifts, deliverAdminMail, enqueueDailyAttendance, enqueueWeeklyAttendance, localMailConfig } from './services/admin-mail.js';
import { officeNetworkCheck } from './services/office-network.js';

const store = openStore(process.env.ATTENDANCE_DB || fileURLToPath(new URL('../data/system1.sqlite', import.meta.url)));
const adminMail = localMailConfig(process.env);
let checkOfficeNetwork;
try {
  checkOfficeNetwork = officeNetworkCheck(process.env);
} catch (error) {
  console.error('Office network checks disabled. ' + error.message);
}
if (!store.read().users.length) {
  const password = process.env.MANAGER_PASSWORD;
  if (!password || password.length < 12) {
    console.error('Set MANAGER_PASSWORD to at least 12 characters for first startup.');
    process.exit(1);
  }
  store.update(state => {
    if (!state.users.length) state.users.push({
      id: 'manager', name: 'Roopesh', role: 'manager', city: '', ...credentials(password)
    });
  });
}

let localPhone;
const assets = {
  '/get-shift.html': ['get-shift.html','text/html'],
  '/SFL-Shift.apk': ['SFL-Shift.apk','application/vnd.android.package-archive'],
  '/SFL-Shift-QR.png': ['SFL-Shift-QR.png','image/png'],
  '/SFL-Portal-QR.png': ['SFL-Portal-QR.png', 'image/png'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json'],
  '/src/install.js': ['src/install.js', 'text/javascript'],
  '/icon-180.png': ['icon-180.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/': ['index.html', 'text/html'],
  '/src/app.js': ['src/app.js', 'text/javascript'],
  '/src/proximity.js': ['src/proximity.js', 'text/javascript'],
  '/src/shift-progress.js': ['src/shift-progress.js', 'text/javascript'],
  '/src/activity-patterns.js': ['src/activity-patterns.js', 'text/javascript'],
  '/src/styles.css': ['src/styles.css', 'text/css']
};
const server = createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Permissions-Policy', 'geolocation=(self), idle-detection=(self)');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  res.setHeader('Cache-Control', 'no-store');
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url, store, adminMail, checkOfficeNetwork);
    if (req.method === 'GET' && ['/SFL-Shift-Local-QR.png','/SFL-Shift-Local.apk'].includes(url.pathname)) {
      if (!localPhone?.phone.listening || !localPhone.installer.listening) return res.writeHead(503).end();
      const bytes = await readFile(new URL('../data/android-private'+url.pathname, import.meta.url));
      return res.writeHead(200,{'Content-Type':url.pathname.endsWith('.apk') ? 'application/vnd.android.package-archive' : 'image/png'}).end(bytes);
    }
    const asset = req.method === 'GET' && Object.hasOwn(assets, url.pathname) && assets[url.pathname];
    if (!asset) return res.writeHead(404).end();
    const bytes = await readFile(new URL('../../frontend/' + asset[0], import.meta.url));
    res.setHeader('X-System-1', 'ready');
    res.writeHead(200, { 'Content-Type': asset[1].startsWith('image/') || asset[1].includes('package-archive') ? asset[1] : asset[1] + '; charset=utf-8' }).end(bytes);
  } catch (error) {
    if (!error.status) console.error(error);
    res.writeHead(error.status ?? 500, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ error: error.status ? error.message : 'The request could not be completed.' }));
  }
});

server.listen(Number(process.env.PORT || 3000), process.env.HOST || '127.0.0.1', () => {
  try { localPhone = serveLocalPhone(store, adminMail); }
  catch (err) { console.error('Local phone service unavailable', err.message); }
  console.log('SFL-portal is listening at http://' + server.address().address + ':' + server.address().port);
  if (adminMail) {
    console.log('Attendance email provider: ' + (adminMail.provider ?? 'resend'));
    let sendingMail = false;
    let nextWeeklyCheck = 0;
    setInterval(async () => {
      if (sendingMail) return;
      sendingMail = true;
      try {
        const now = Date.now();
        if (now >= nextWeeklyCheck) {
          await enqueueDailyAttendance(store, adminMail, now);
          await enqueueWeeklyAttendance(store, adminMail, now);
          nextWeeklyCheck = now + 60_000;
        }
        await checkActiveShifts(store, adminMail);
        await deliverAdminMail(store, adminMail);
      } catch (error) {
        console.error(error);
      } finally {
        sendingMail = false;
      }
    }, 5_000).unref();
  } else {
    console.log('Attendance email is off. Configure a sender in .env.local.');
  }
});
