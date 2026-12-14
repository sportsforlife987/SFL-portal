import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

export function credentials(password) {
  const salt = randomBytes(16).toString('hex');
  return { salt, hash: scryptSync(password, salt, 64).toString('hex') };
}

export function matches(password, user) {
  return timingSafeEqual(scryptSync(password, user.salt, 64), Buffer.from(user.hash, 'hex'));
}

export function openStore(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 5000; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY, json TEXT NOT NULL)');
  db.prepare('INSERT OR IGNORE INTO state VALUES (1, ?)').run(JSON.stringify({
    users: [], records: {}, sessions: {}, trial: { start: '', live: '' }
  }));
  const read = () => JSON.parse(db.prepare('SELECT json FROM state WHERE id = 1').get().json);
  return {
    read,
    update(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const state = read();
        const result = fn(state);
        db.prepare('UPDATE state SET json = ? WHERE id = 1').run(JSON.stringify(state));
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}
