import pg from 'pg';
import { attachDatabasePool, ipAddress, waitUntil } from '@vercel/functions';
import { api } from '../backend/src/routes/api.js';
import { credentials } from '../backend/src/models/store.js';
import { openPostgresStore } from '../backend/src/models/postgres-store.js';
import { checkActiveShifts, deliverAdminMail, enqueueDailyAttendance, enqueueWeeklyAttendance, mailConfig } from '../backend/src/services/admin-mail.js';
import { officeNetworkCheck } from '../backend/src/services/office-network.js';

const mail = process.env.VERCEL_ENV === 'production' ? mailConfig(process.env) : null;
const checkNetwork = officeNetworkCheck(process.env);
let pool;
let storePromise;

function storeForDeployment() {
  if (!pool) {
    if (!process.env.DATABASE_URL) {
      throw Object.assign(new Error('Set DATABASE_URL before deploying SFL-portal.'), { code: 'DATABASE_URL_MISSING' });
    }
    const databaseUrl = new URL(process.env.DATABASE_URL);
    const ca = process.env.DATABASE_CA_CERT;
    if (ca) {
      // pg derives TLS options from these URL parameters in preference to the ssl object.
      for (const key of ['ssl', 'sslmode', 'sslcert', 'sslkey', 'sslrootcert']) {
        databaseUrl.searchParams.delete(key);
      }
    }
    pool = new pg.Pool({
      connectionString: databaseUrl.toString(),
      ...(ca && { ssl: { ca, rejectUnauthorized: true } }),
      max: 4,
      connectionTimeoutMillis: 5_000
    });
    attachDatabasePool(pool);
  }
  storePromise ??= openPostgresStore(pool, () => {
    const password = process.env.MANAGER_PASSWORD;
    if (!password || password.length < 12) {
      throw Object.assign(new Error('Set MANAGER_PASSWORD to at least 12 characters for the first deployment.'), {
        code: 'MANAGER_PASSWORD_MISSING_OR_SHORT'
      });
    }
    return [{ id: 'manager', name: 'Roopesh', role: 'manager', city: '', ...credentials(password) }];
  }).catch(error => {
    storePromise = undefined;
    throw error;
  });
  return storePromise;
}

async function deliverMail(store, maximum, deadline = Infinity) {
  for (let index = 0; index < maximum && Date.now() < deadline; index++) {
    if (!await deliverAdminMail(store, mail)) break;
  }
}

async function handler(request) {
  const url = new URL(request.url);
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  try {
    if (url.pathname === '/api/mail-cron') {
      const deadline = Date.now() + 35000;
      const secret = process.env.CRON_SECRET;
      if (request.method !== 'GET' || !secret || request.headers.get('authorization') !== 'Bearer ' + secret) {
        return new Response(null, { status: 401, headers });
      }
      if (!mail) return new Response('Production email is not configured.', { status: 503, headers });
      const store = await storeForDeployment();
      await enqueueDailyAttendance(store, mail);
      await enqueueWeeklyAttendance(store, mail);
      await checkActiveShifts(store, mail);
      await deliverMail(store, mail.provider === 'gmail' ? 50 : 4, deadline);
      return new Response(null, { status: 204, headers });
    }
    const store = await storeForDeployment();
    const req = {
      method: request.method,
      headers: { ...Object.fromEntries(request.headers), host: url.host },
      socket: { remoteAddress: ipAddress(request) },
      async *[Symbol.asyncIterator]() {
        const decoder = new TextDecoder();
        if (request.body) {
          for await (const chunk of request.body) yield decoder.decode(chunk, { stream: true });
          yield decoder.decode();
        }
      }
    };
    let response;
    const res = {
      setHeader(name, value) { headers.set(name, value); },
      writeHead(status, values = {}) {
        for (const [name, value] of Object.entries(values)) headers.set(name, value);
        return { end(body) { response = new Response(body, { status, headers }); } };
      }
    };
    const operation = api(req, res, url, store, mail, checkNetwork, { secureCookies: true });
    if (mail && req.method === 'POST' && !['/api/phone-distance', '/api/device-distance', '/api/register-device'].includes(url.pathname)) {
      waitUntil(operation.then(() => deliverMail(store, 2)).catch(error => console.error('Mail task failed.', error.code)));
    }
    await operation;
    return response;
  } catch (error) {
    if (!error.status) console.error('SFL-portal request failed.', error.code ?? error.name);
    headers.set('Content-Type', 'application/json');
    return new Response(JSON.stringify({ error: error.status ? error.message : 'The request could not be completed.' }),
      { status: error.status ?? 500, headers });
  }
}

export default { fetch: handler };
