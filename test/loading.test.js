// Loading hang/crash guards (v0.6.5): stream resolution and
// audio.play() are deadline-capped, and stale resolves can never
// hijack the player after the listener touches something.
import test from 'node:test';
import assert from 'node:assert/strict';
import { withLoadTimeout, LoadGate, LOAD_TIMEOUT_MS, PLAY_TIMEOUT_MS } from '../src/player/controller.js';

test('load timeouts are finite and labelled', () => {
  assert.ok(LOAD_TIMEOUT_MS > 0 && LOAD_TIMEOUT_MS <= 30_000);
  assert.ok(PLAY_TIMEOUT_MS > 0 && PLAY_TIMEOUT_MS <= 30_000);
});

test('withLoadTimeout resolves fast promises untouched', async () => {
  assert.equal(await withLoadTimeout(Promise.resolve('url'), 1000, 'Loading'), 'url');
});

test('withLoadTimeout rejects a hung resolve instead of spinning forever', async () => {
  const hung = new Promise(() => {}); // never settles, like a dead pipe/network
  await assert.rejects(
    withLoadTimeout(hung, 20, 'Loading that song'),
    (err) => err.timedOut === true && /timed out/.test(err.message),
  );
});

test('withLoadTimeout passes through real errors', async () => {
  await assert.rejects(
    withLoadTimeout(Promise.reject(new Error('LOGIN_REQUIRED')), 1000, 'Loading'),
    /LOGIN_REQUIRED/,
  );
});

test('LoadGate: only the newest load is current', () => {
  const gate = new LoadGate();
  const first = gate.next();
  assert.ok(gate.isCurrent(first));
  const second = gate.next(); // listener picked another song
  assert.ok(!gate.isCurrent(first)); // stale resolve must stay silent
  assert.ok(gate.isCurrent(second));
});

test('LoadGate: invalidate cancels an in-flight load (touch during loading)', () => {
  const gate = new LoadGate();
  const token = gate.next();
  gate.invalidate();
  assert.ok(!gate.isCurrent(token));
  const retry = gate.next();
  assert.ok(gate.isCurrent(retry));
});
