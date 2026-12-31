// Desktop full-playback regression (v0.6.2): Innertube requests must
// reach Rust with method + browser identity headers intact. plugin-http
// could not do that (WebView2 strips forbidden headers from Headers /
// Request, reqwest sends no User-Agent, YouTube bot-checks the calls),
// so headers now travel as a plain JSON array to the ytm_fetch command.
// These tests pin the normalization for every input/body/header shape,
// the response reconstruction, diagnostics, and the Tauri config that
// deciphering depends on (CSP must allow eval for the player script).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  normalizeTauriRequest, tauriResponse, diagnosticStage, ytmAvailability,
} from '../src/providers/youtube-music.js';
import { createCatalog } from '../src/catalog.js';
import { createDiagnostics } from '../src/diagnostics.js';
import { trackRow } from '../src/ui/components.js';

const headerMap = (headers) => Object.fromEntries(headers.map(([n, v]) => [n.toLowerCase(), v]));

test('desktop (tauri) env reports full songs available, web does not', () => {
  assert.equal(ytmAvailability('tauri').available, true);
  assert.equal(ytmAvailability('web').available, false);
  assert.match(ytmAvailability('web').reason, /desktop app/);
});

test('normalize: Request + init (youtubei.js shape) keeps method/body/identity', async () => {
  const request = new Request('https://www.youtube.com/youtubei/v1/search?prettyPrint=false', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{"context":{}}',
  });
  const { url, init } = await normalizeTauriRequest(request, {
    body: '{"context":{"client":{}}}',
    headers: new Headers({
      'Content-Type': 'application/json',
      'X-Goog-Visitor-Id': 'visitor123',
      'User-Agent': 'com.google.ios.youtube/19.0',
      Cookie: 'PREF=tz=UTC',
    }),
  });
  assert.match(url, /youtubei\/v1\/search/);
  assert.equal(init.method, 'POST');
  assert.equal(init.body, '{"context":{"client":{}}}');
  assert.equal(init.bodyBase64, null);
  const headers = headerMap(init.headers);
  assert.equal(headers['x-goog-visitor-id'], 'visitor123');
  // Caller-set identity wins; forbidden headers survive as JSON pairs.
  assert.equal(headers['user-agent'], 'com.google.ios.youtube/19.0');
  assert.equal(headers.cookie, 'PREF=tz=UTC');
  assert.equal(headers.origin, 'https://www.youtube.com');
  assert.equal(headers.referer, 'https://www.youtube.com/');
  assert.equal(init.probe, false);
});

test('normalize: plain youtube call gains browser identity', async () => {
  const { init } = await normalizeTauriRequest('https://www.youtube.com/sw.js_data', {
    headers: { Accept: '*/*' },
  });
  assert.equal(init.method, 'GET');
  assert.equal(init.body, null);
  const headers = headerMap(init.headers);
  assert.match(headers['user-agent'], /Chrome\//);
  assert.equal(headers.origin, 'https://www.youtube.com');
  assert.equal(headers.referer, 'https://www.youtube.com/');
});

test('normalize: URL input, array headers, URLSearchParams body', async () => {
  const { url, init } = await normalizeTauriRequest(
    new URL('https://music.youtube.com/youtubei/v1/browse'),
    {
      method: 'post',
      headers: [['X-Test', '1'], ['x-test', '2']],
      body: new URLSearchParams({ a: 'b c' }),
    },
  );
  assert.equal(url, 'https://music.youtube.com/youtubei/v1/browse');
  assert.equal(init.method, 'POST');
  assert.equal(init.body, 'a=b+c');
  const headers = headerMap(init.headers);
  assert.equal(headers['x-test'], '2'); // last wins, case-insensitive
  assert.match(headers['content-type'], /x-www-form-urlencoded/);
});

test('normalize: binary bodies travel base64, GET bodies are dropped', async () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 255]);
  const { init } = await normalizeTauriRequest('https://www.youtube.com/youtubei/v1/player', {
    method: 'POST', body: bytes,
  });
  assert.equal(init.body, null);
  assert.deepEqual([...Buffer.from(init.bodyBase64, 'base64')], [...bytes]);
  const get = await normalizeTauriRequest('https://www.youtube.com/', { body: 'nope' });
  assert.equal(get.init.body, null);
});

test('normalize: googlevideo and Range requests are probes', async () => {
  const probe = await normalizeTauriRequest('https://rr1---sn-x.googlevideo.com/videoplayback?expire=1', {
    headers: { Range: 'bytes=0-' },
  });
  assert.equal(probe.init.probe, true);
  assert.equal(headerMap(probe.init.headers).range, 'bytes=0-');
  // No youtube identity forced onto the CDN host.
  assert.equal(headerMap(probe.init.headers).origin, undefined);
});

test('tauriResponse rebuilds status, headers, url and body readers', async () => {
  const res = tauriResponse({
    status: 200, statusText: 'OK', url: 'https://www.youtube.com/youtubei/v1/search',
    headers: [['content-type', 'application/json']], body: '{"ok":true}',
  });
  assert.equal(res.ok, true);
  assert.equal(res.url, 'https://www.youtube.com/youtubei/v1/search');
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.deepEqual(await res.json(), { ok: true });
  const probe = tauriResponse({ status: 206, statusText: 'Partial Content', url: 'https://x.googlevideo.com/v', headers: [], body: '' });
  assert.equal(probe.status, 206);
  assert.equal(await probe.text(), '');
});

test('diagnosticStage labels stages without leaking ids', () => {
  assert.equal(diagnosticStage('https://www.youtube.com/sw.js_data'), 'visitor-session');
  assert.equal(diagnosticStage('https://www.youtube.com/youtubei/v1/search?prettyPrint=false'), 'search');
  assert.equal(diagnosticStage('https://www.youtube.com/youtubei/v1/player'), 'player');
  assert.equal(diagnosticStage('https://rr.googlevideo.com/videoplayback?sig=secret'), 'stream-probe');
});

test('diagnostics store: record, cap, format, redact, persist', () => {
  const backing = new Map();
  const storage = {
    getItem: (k) => backing.get(k) ?? null,
    setItem: (k, v) => backing.set(k, v),
    removeItem: (k) => backing.delete(k),
  };
  const diag = createDiagnostics(storage, { now: () => 1700000000000, max: 3 });
  diag.record('search', true, '5 full songs');
  diag.record('stream:VISIONOS', false, 'LOGIN_REQUIRED https://rr.googlevideo.com/videoplayback?sig=secret');
  diag.record('stream:IOS_PRODUCER', true, 'itag 18, probe 206');
  diag.record('playback', true, 'started');
  assert.equal(diag.list().length, 3); // capped, oldest dropped
  const text = diag.format({ version: '0.6.2', env: 'tauri' });
  assert.match(text, /Beatnova diagnostics v0\.6\.2 \(tauri\)/);
  assert.match(text, /FAIL stream:VISIONOS/);
  assert.doesNotMatch(text, /sig=secret/); // stream URLs never in the log
  const reloaded = createDiagnostics(storage, { now: () => 1700000000000 });
  assert.equal(reloaded.list().length, 3);
  reloaded.clear();
  assert.equal(createDiagnostics(storage).list().length, 0);
});

test('catalog rests after failure, then retries; never substitutes previews', async () => {
  let now = 1000;
  let fail = true;
  const catalog = createCatalog({
    now: () => now,
    ytm: {
      availability: () => ({ available: true, mode: 'tauri' }),
      search: async () => {
        if (fail) throw new Error('403 bot check');
        return [{ id: 'ytmusic:1', provider: 'ytmusic', title: 'Song', artist: 'X', isPreview: false }];
      },
    },
  });
  await assert.rejects(catalog.songs('test'), /bot check/);
  assert.equal(catalog.fullReachable(), false);
  await assert.rejects(catalog.songs('test'), /bot check/); // fast fail while resting
  fail = false;
  // Explicit retry (force) goes through even while resting.
  assert.equal((await catalog.songs('test', { force: true }))[0].id, 'ytmusic:1');
  assert.equal(catalog.fullReachable(), true);
  now += 60 * 1000;
  assert.equal(catalog.fullReachable(), true);
});

test('track rows show real duration and no Preview tag', () => {
  const track = {
    id: 'ytmusic:1', title: 'Song', artist: 'Artist', album: 'Album',
    durationMs: 214000, isPreview: false, artwork: null,
  };
  const ctx = { store: { isLiked: () => false }, list: () => 'list1' };
  const row = trackRow(ctx, track, 0, 'list1');
  assert.match(row, /3:34/);
  assert.doesNotMatch(row, /Preview|0:30/);
});

test('tauri config: CSP allows player-script eval, capabilities scope youtube hosts', async () => {
  const conf = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const csp = conf.app.security.csp;
  // youtubei.js deciphering evaluates YouTube's player script with
  // new Function; a CSP without 'unsafe-eval' would break WEB_REMIX.
  assert.ok(csp === null || /unsafe-eval/.test(csp), `CSP must allow eval, got ${csp}`);
  const caps = JSON.parse(await readFile(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  const urls = caps.permissions.flatMap((p) => (p.allow ?? []).map((a) => a.url));
  for (const needed of ['*.youtube.com', '*.googlevideo.com', '*.ytimg.com', 'youtubei.googleapis.com']) {
    assert.ok(urls.some((u) => u.includes(needed)), `capability scope missing ${needed}`);
  }
});
