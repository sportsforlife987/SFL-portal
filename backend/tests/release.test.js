import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

test('production installation page links the published signed artifact and portal', () => {
  const read = file => readFileSync(new URL('../../frontend/'+file,import.meta.url));
  const page = read('get-shift.html').toString();
  assert.ok(page.includes('href="https://sfl-portal.vercel.app/"'));
  assert.ok(page.includes('href="SFL-Shift.apk"'));
  assert.ok(page.includes(createHash('sha256').update(read('SFL-Shift.apk')).digest('hex')));
  assert.doesNotMatch(page,/Shift Local|192\.168\.|\{\{/);
  assert.ok(read('SFL-Shift-QR.png').equals(read('SFL-Portal-QR.png')));
});
