// Discord Rich Presence payload + throttling (v0.6.4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildActivity, createRpcUpdater } from '../src/rpc.js';
import { normalizeSettings } from '../src/customize.js';

const track = {
  title: 'Live Sheck Wes', artist: 'Sheck Wes', album: 'MUDBOY',
  artwork: 'https://i.ytimg.com/vi/x/hq.jpg', durationMs: 147000,
};

test('playing activity: Listening type, title/artist, cover, progress timestamps', () => {
  const now = 1_700_000_000_000;
  const a = buildActivity({ track, playing: true, position: 93, duration: 147, now });
  assert.equal(a.type, 2);
  assert.equal(a.details, 'Live Sheck Wes');
  assert.equal(a.state, 'Sheck Wes');
  assert.equal(a.assets.large_image, track.artwork);
  assert.equal(a.assets.large_text, 'MUDBOY');
  assert.equal(a.timestamps.start, now / 1000 - 93);
  assert.equal(a.timestamps.end, now / 1000 - 93 + 147);
  assert.equal(a.buttons[0].label, 'Get Beatnova');
});

test('paused activity: no timestamps, Paused in state', () => {
  const a = buildActivity({ track, playing: false, position: 93, duration: 147 });
  assert.equal(a.timestamps, undefined);
  assert.match(a.state, /Paused/);
  assert.equal(a.assets.small_text, 'Paused');
});

test('no track or no title means clear', () => {
  assert.equal(buildActivity({ track: null, playing: true }), null);
  assert.equal(buildActivity({}), null);
});

test('missing artwork falls back to the beatnova asset key', () => {
  const a = buildActivity({ track: { ...track, artwork: '' }, playing: true, duration: 10 });
  assert.equal(a.assets.large_image, 'beatnova');
});

test('long titles/artists truncate to Discord 128-char cap', () => {
  const long = { ...track, title: 'x'.repeat(300), artist: 'y'.repeat(300) };
  const a = buildActivity({ track: long, playing: true, duration: 10 });
  assert.ok(a.details.length <= 128);
  assert.ok(a.state.length <= 128);
});

test('duration falls back to track durationMs', () => {
  const a = buildActivity({ track, playing: true, position: 0, now: 1_700_000_000_000 });
  assert.equal(a.timestamps.end - a.timestamps.start, 147);
});

test('updater throttles, dedupes, trailing-sends, force bypasses', () => {
  let clock = 0;
  const sent = [];
  const timers = [];
  const rpc = createRpcUpdater({
    send: (a) => sent.push(a),
    intervalMs: 2000,
    now: () => clock,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  const one = buildActivity({ track, playing: true, position: 0, duration: 147, now: 0 });
  rpc.update(one);
  assert.equal(sent.length, 1);
  rpc.update(one); // identical: deduped
  assert.equal(sent.length, 1);
  clock = 500;
  const paused = buildActivity({ track, playing: false });
  rpc.update(paused); // inside throttle window: queued
  assert.equal(sent.length, 1);
  assert.equal(timers.length, 1);
  clock = 2000;
  timers[0].fn(); // trailing send lands
  assert.equal(sent.length, 2);
  assert.equal(sent[1], paused);
  clock = 2100;
  rpc.clear(); // force: immediate even inside window
  assert.equal(sent.length, 3);
  assert.equal(sent[2], null);
});

test('updater coalesces pending updates to the latest only (v0.6.5)', () => {
  let clock = 0;
  const sent = [];
  const timers = [];
  const rpc = createRpcUpdater({
    send: (a) => sent.push(a),
    intervalMs: 2000,
    now: () => clock,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
  });
  const one = buildActivity({ track, playing: true, position: 0, duration: 147, now: 0 });
  assert.equal(rpc.update(one), 'sent');
  assert.equal(rpc.update(one), 'deduped');
  clock = 100;
  const paused = buildActivity({ track, playing: false });
  assert.equal(rpc.update(paused), 'queued');
  clock = 200;
  const other = buildActivity({ track: { ...track, title: 'Other Song' }, playing: true, duration: 10 });
  assert.equal(rpc.update(other), 'coalesced'); // paused dropped, never sent
  clock = 2000;
  timers[0].fn();
  assert.equal(sent.length, 2);
  assert.equal(sent[1], other); // only the newest pending update lands
});

test('discordRpc setting defaults on, off persists, junk defaults on', () => {
  assert.equal(normalizeSettings({}).discordRpc, true);
  assert.equal(normalizeSettings({ discordRpc: false }).discordRpc, false);
  assert.equal(normalizeSettings({ discordRpc: 'no' }).discordRpc, true);
});
