import { test } from 'node:test';
import assert from 'node:assert/strict';
import { providerRead } from '../src/provider-read.ts';

test('shares only pending reads for the same provider resource', async t => {
  const calls = [];
  const original = globalThis.window;
  globalThis.window = {
    __TAURI_INTERNALS__: {
      invoke(command, args) {
        return new Promise((resolve, reject) => calls.push({ command, args, resolve, reject }));
      },
    },
  };
  t.after(() => { globalThis.window = original; });

  const command = 'collaboration_runs';
  const scope = { path: '/repository', remote: 'origin' };
  const request = providerRead(command, scope);
  assert.equal(providerRead(command, { ...scope }), request);
  const filtered = providerRead(command, { ...scope, commit: 'a'.repeat(40) });
  assert.notEqual(filtered, request);
  assert.equal(calls.length, 2);

  calls[0].resolve(['run']);
  calls[1].reject(new Error('Provider unavailable'));
  assert.deepEqual(await request, ['run']);
  await assert.rejects(filtered, /Provider unavailable/);

  const next = providerRead(command, scope);
  const retry = providerRead(command, { ...scope, commit: 'a'.repeat(40) });
  assert.notEqual(next, request);
  assert.notEqual(retry, filtered);
  assert.equal(calls.length, 4);
  calls[2].resolve([]);
  calls[3].resolve([]);
  await Promise.all([next, retry]);
});
