import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseMusicSearchResults,
  columnFacts,
  classifyYtmError,
  ytmAvailability,
  YtmUnavailableError,
  evaluatePlayerScript,
  routeDevProxyUrl,
} from '../src/providers/youtube-music.js';
import { mergeTracks, searchAll, providers, getProvider } from '../src/providers/index.js';

// Real-shape fixture mirroring youtubei.js MusicResponsiveListItem fields
// (id/title/artists/album/duration/thumbnails/item_type).
const searchFixture = {
  songs: {
    contents: [
      {
        id: 'kJQP7kiw5Fk',
        item_type: 'song',
        title: 'Despacito',
        artists: [{ name: 'Luis Fonsi' }, { name: 'Daddy Yankee' }],
        album: { name: 'Vida' },
        duration: { text: '4:42', seconds: 282 },
        thumbnails: [
          { url: 'https://i.ytimg.com/vi/kJQP7kiw5Fk/small.jpg', width: 60, height: 60 },
          { url: 'https://i.ytimg.com/vi/kJQP7kiw5Fk/big.jpg', width: 400, height: 400 },
        ],
      },
      { id: 'artistChannelId', item_type: 'artist', title: 'Luis Fonsi' }, // dropped
      { item_type: 'song', title: 'No id' }, // dropped
      {
        id: 'abc123',
        item_type: 'video',
        title: 'LM3ALLEM',
        authors: [{ name: 'Saad Lamjarred' }],
        duration: { text: '3:58', seconds: 238 },
        thumbnails: [],
      },
    ],
  },
};

test('YTM parser maps songs to full tracks, drops non-songs', () => {
  const tracks = parseMusicSearchResults(searchFixture);
  assert.equal(tracks.length, 2);
  const [first] = tracks;
  assert.equal(first.id, 'ytmusic:kJQP7kiw5Fk');
  assert.equal(first.provider, 'ytmusic');
  assert.equal(first.title, 'Despacito');
  assert.equal(first.artist, 'Luis Fonsi, Daddy Yankee');
  assert.equal(first.album, 'Vida');
  assert.equal(first.durationMs, 282000);
  assert.equal(first.isPreview, false);
  assert.equal(first.streamUrl, null); // resolved lazily, URLs expire
  assert.match(first.artwork, /big\.jpg/);
  assert.match(first.sourceUrl, /music\.youtube\.com\/watch\?v=kJQP7kiw5Fk/);
  assert.equal(tracks[1].artist, 'Saad Lamjarred');
  assert.equal(tracks[1].artwork, null);
});

test('YTM parser survives junk input', () => {
  assert.deepEqual(parseMusicSearchResults(null), []);
  assert.deepEqual(parseMusicSearchResults({}), []);
  assert.deepEqual(parseMusicSearchResults({ contents: 'nope' }), []);
});

test('error classification gives honest human messages', () => {
  assert.match(classifyYtmError(new Error('Request failed with status code 403')), /bot check/);
  assert.match(classifyYtmError(new Error('Sign in to confirm you are not a bot')), /bot check/);
  assert.match(classifyYtmError(new Error('This video is unavailable in your country')), /region/);
  assert.match(classifyYtmError(new TypeError('Failed to fetch')), /desktop app/);
  assert.match(classifyYtmError(new YtmUnavailableError('desktop only')), /desktop only/);
});

test('availability matrix: desktop/dev/node yes, deployed web no', () => {
  assert.equal(ytmAvailability('tauri').available, true);
  assert.equal(ytmAvailability('dev-proxy').available, true);
  assert.equal(ytmAvailability('node').available, true);
  const web = ytmAvailability('web');
  assert.equal(web.available, false);
  assert.match(web.reason, /desktop app/);
});

test('registry lists YouTube Music, Audius and Internet Archive', () => {
  assert.deepEqual(providers.map((p) => p.id), ['ytmusic', 'audius', 'archive']);
  assert.equal(getProvider('ytmusic').name, 'YouTube Music');
  assert.equal(getProvider('archive').name, 'Internet Archive');
  assert.equal(getProvider('archive').isPreviewProvider, false);
  assert.equal(getProvider('itunes'), null);
});

test('merge: previews are dropped entirely, full tracks deduped', () => {
  const merged = mergeTracks([
    { id: 'itunes:1', provider: 'itunes', title: 'Despacito', artist: 'Luis Fonsi', isPreview: true },
    { id: 'ytmusic:x', provider: 'ytmusic', title: 'Despacito', artist: 'Luis Fonsi', isPreview: false },
    { id: 'itunes:2', provider: 'itunes', title: 'Other', artist: 'Someone', isPreview: true },
    { id: 'ytmusic:x', provider: 'ytmusic', title: 'Despacito', artist: 'Luis Fonsi', isPreview: false },
  ]);
  assert.deepEqual(merged.map((t) => t.id), ['ytmusic:x']);
});

test('searchAll reports YTM failure honestly, no preview substitute', async () => {
  const fakeYtm = {
    id: 'ytmusic',
    async search() { throw new Error('YouTube blocked this connection with a bot check'); },
  };
  const { tracks, errors } = await searchAll('song', { _providers: [fakeYtm] });
  assert.equal(tracks.length, 0);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].provider, 'ytmusic');
  assert.match(errors[0].message, /bot check/);
});

test('evaluator shim runs extracted player script and returns {sig, n}', async () => {
  // Mirrors youtubei.js v18 output shape: exportedVars IIFE + appended
  // `return process(n, sp, s)` from Player.decipher.
  const output = `
    const exportedVars = (function() {
      function nsigFunction(url, sp, s) {
        const params = new URLSearchParams(new URL(url).search);
        return {
          get(key) {
            if (key === 'n') return encodeURIComponent(params.get('n').split('').reverse().join(''));
            if (key === sp) return encodeURIComponent(s.split('').reverse().join(''));
            return null;
          }
        };
      }
      return { nsigFunction };
    })();
    function process(n = "", sp = "", s = "") {
      const urlCtor = exportedVars.nsigFunction(
        "https://ytjs.googlevideo.com/videoplayback?n=" + encodeURIComponent(n), sp, s);
      const sigResult = urlCtor.get(sp);
      const nResult = urlCtor.get('n');
      return {
        sig: sigResult ? decodeURIComponent(sigResult) : undefined,
        n: nResult ? decodeURIComponent(nResult) : undefined
      };
    }
    return process("abc123", "sig", "xyz789");
  `;
  const result = await evaluatePlayerScript({ output, exported: ['nsigFunction'] });
  assert.deepEqual(result, { sig: '987zyx', n: '321cba' });
});

test('dev proxy routing is by host (player id regression)', () => {
  // youtubei.js Player.create: player id from www /iframe_api — the
  // old path-based routing sent this to music.youtube.com and the
  // browser failed with "Failed to get player id".
  assert.equal(routeDevProxyUrl('https://www.youtube.com/iframe_api'), '/yt-player/iframe_api');
  assert.equal(
    routeDevProxyUrl('https://www.youtube.com/s/player/abc123/player_es6.vflset/en_US/base.js'),
    '/yt-player/s/player/abc123/player_es6.vflset/en_US/base.js',
  );
  // Session + Innertube API also live on www, query string preserved.
  assert.equal(routeDevProxyUrl('https://www.youtube.com/sw.js_data'), '/yt-player/sw.js_data');
  assert.equal(
    routeDevProxyUrl('https://www.youtube.com/youtubei/v1/search?prettyPrint=false&alt=json'),
    '/yt-player/youtubei/v1/search?prettyPrint=false&alt=json',
  );
  assert.equal(
    routeDevProxyUrl('https://music.youtube.com/youtubei/v1/search?alt=json'),
    '/ytm-proxy/youtubei/v1/search?alt=json',
  );
  assert.equal(
    routeDevProxyUrl('https://youtubei.googleapis.com/youtubei/v1/search'),
    '/yt-api/youtubei/v1/search',
  );
  assert.equal(
    routeDevProxyUrl('https://suggestqueries-clients6.youtube.com/complete/search?q=x'),
    '/yt-suggest/complete/search?q=x',
  );
  // Media/artwork hosts play via <audio>/<img> — never proxied.
  assert.equal(routeDevProxyUrl('https://rr4---sn-x.googlevideo.com/videoplayback?n=1'), null);
  assert.equal(routeDevProxyUrl('https://i.ytimg.com/vi/abc/big.jpg'), null);
  assert.equal(routeDevProxyUrl('https://itunes.apple.com/search?term=x'), null);
  assert.equal(routeDevProxyUrl('not a url'), null);
});

import {
  STREAM_CLIENT_ORDER,
  buildPlayerRequest,
  pickDirectAudioFormat,
  parseSwJsVisitorData,
  loadVisitorData,
  storeVisitorData,
  clearVisitorData,
  probeStreamUrl,
  resolveStreamCandidates,
  routeMediaProbeUrl,
} from '../src/providers/youtube-music.js';

test('stream client order is Metrolist-style: tokenless first, ANDROID_VR last', () => {
  assert.deepEqual(STREAM_CLIENT_ORDER.slice(0, 2), ['VISIONOS', 'IOS_PRODUCER']);
  assert.equal(STREAM_CLIENT_ORDER.at(-1), 'ANDROID_VR');
  assert.ok(STREAM_CLIENT_ORDER.indexOf('WEB_REMIX') > STREAM_CLIENT_ORDER.indexOf('IOS_PRODUCER'));
});

test('direct player request carries visitorData in context + header', () => {
  const { url, init } = buildPlayerRequest('IOS_PRODUCER', 'abc123', 'VISITOR_XYZ');
  assert.match(url, /youtubei\/v1\/player/);
  assert.equal(init.headers['X-YouTube-Client-Name'], '92');
  assert.equal(init.headers['X-Goog-Visitor-Id'], 'VISITOR_XYZ');
  const body = JSON.parse(init.body);
  assert.equal(body.videoId, 'abc123');
  assert.equal(body.context.client.clientName, 'IOS_PRODUCER');
  assert.equal(body.context.client.visitorData, 'VISITOR_XYZ');
  const vision = buildPlayerRequest('VISIONOS', 'abc123', null);
  assert.equal(vision.init.headers['X-YouTube-Client-Name'], '101');
  assert.equal('X-Goog-Visitor-Id' in vision.init.headers, false);
});

test('pickDirectAudioFormat: best direct audio, cipher skipped, muxed backup', () => {
  const picked = pickDirectAudioFormat({
    playabilityStatus: { status: 'OK' },
    streamingData: {
      adaptiveFormats: [
        { itag: 140, mimeType: 'audio/mp4', bitrate: 128000, url: 'https://gv/140' },
        { itag: 251, mimeType: 'audio/webm', bitrate: 160000, signatureCipher: 's=...' },
        { itag: 249, mimeType: 'audio/webm', bitrate: 50000, url: 'https://gv/249' },
      ],
      formats: [{ itag: 18, mimeType: 'video/mp4', bitrate: 500000, url: 'https://gv/18' }],
    },
  });
  assert.equal(picked.itag, 140);
  assert.equal(picked.muxed, false);
  const muxed = pickDirectAudioFormat({
    playabilityStatus: { status: 'OK' },
    streamingData: { formats: [{ itag: 18, mimeType: 'video/mp4', bitrate: 500000, url: 'https://gv/18' }] },
  });
  assert.equal(muxed.itag, 18);
  assert.equal(muxed.muxed, true);
  assert.throws(
    () => pickDirectAudioFormat({ playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in' } }),
    (err) => err.playabilityStatus === 'LOGIN_REQUIRED',
  );
});

test('visitorData persists via storage, clears, parses sw.js_data shape', () => {
  const map = new Map();
  const storage = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  };
  clearVisitorData(storage);
  storeVisitorData('VISITOR_ABC', storage);
  assert.equal(loadVisitorData(storage), 'VISITOR_ABC');
  clearVisitorData(storage);
  assert.equal(loadVisitorData(storage), null);
  const deviceInfo = Array(20).fill(null);
  deviceInfo[13] = 'VISITOR_FROM_SW';
  const body = ")]}'\n" + JSON.stringify([[null, null, [[[deviceInfo], 'key']]]]);
  // data[0][2] is ytcfg; ytcfg[0][0] is device_info in youtubei.js parsing.
  const body2 = ")]}'\n" + JSON.stringify([[null, null, [[deviceInfo], 'key']]]);
  assert.equal(parseSwJsVisitorData(body2), 'VISITOR_FROM_SW');
  assert.equal(parseSwJsVisitorData('nope'), null);
  assert.equal(parseSwJsVisitorData(body), null);
});

test('probe uses open-ended range and reports CDN refusal', async () => {
  let seenRange;
  const okFetch = async (url, init) => {
    seenRange = init.headers.Range;
    return { status: 206, body: { cancel: async () => {} } };
  };
  assert.deepEqual(await probeStreamUrl('https://rr1.googlevideo.com/v', { fetchImpl: okFetch, mode: 'node' }),
    { ok: true, status: 206 });
  assert.equal(seenRange, 'bytes=0-');
  const refused = await probeStreamUrl('https://rr1.googlevideo.com/v', {
    fetchImpl: async () => ({ status: 403, body: { cancel: async () => {} } }),
    mode: 'node',
  });
  assert.deepEqual(refused, { ok: false, status: 403 });
  assert.equal(routeMediaProbeUrl('https://rr1---sn.googlevideo.com/videoplayback?x=1'),
    '/yt-media/rr1---sn.googlevideo.com/videoplayback?x=1');
  assert.equal(routeMediaProbeUrl('https://evil.example.com/videoplayback'), null);
});

test('candidate chain falls through on probe 403, flags session problems', async () => {
  const candidates = [
    { client: 'VISIONOS', resolve: async () => ({ url: 'https://gv/dead', itag: 140 }) },
    { client: 'IOS_PRODUCER', resolve: async () => ({ url: 'https://gv/live', itag: 18, muxed: true }) },
  ];
  const probe = async (url) => url.endsWith('dead') ? { ok: false, status: 403 } : { ok: true, status: 206 };
  const result = await resolveStreamCandidates(candidates, probe);
  assert.equal(result.client, 'IOS_PRODUCER');
  await assert.rejects(
    resolveStreamCandidates(candidates, async () => ({ ok: false, status: 403 })),
    (err) => err.probeRefused === true && /VISIONOS/.test(err.message),
  );
  await assert.rejects(
    resolveStreamCandidates([
      { client: 'VISIONOS', resolve: async () => { const e = new Error('LOGIN_REQUIRED: Sign in'); e.playabilityStatus = 'LOGIN_REQUIRED'; throw e; } },
    ], probe),
    (err) => err.loginRequired === true,
  );
});

test('plain-text song rows still give artist and album', () => {
  const row = (text, item_type = 'song') => ({ id: 'v1', item_type, title: 'Fade Into You', flex_columns: [{ title: { text: 'Fade Into You' } }, { title: { text } }] });
  assert.deepEqual(columnFacts(row('Mazzy Star • So Tonight That I Might See • 4:56')), { artist: 'Mazzy Star', album: 'So Tonight That I Might See' });
  assert.deepEqual(columnFacts(row('Video • Mazzy Star • 12M views • 4:56', 'video')), { artist: 'Mazzy Star', album: '' });
  assert.deepEqual(columnFacts(row('Song • 1975 Band • 1:02:03')), { artist: '1975 Band', album: '' });
  assert.deepEqual(columnFacts({}), { artist: '', album: '' });
  assert.equal(parseMusicSearchResults([row('Mazzy Star • LP • 4:56')])[0].artist, 'Mazzy Star');
  // Linked names still win.
  assert.equal(parseMusicSearchResults([{ ...row('A • B • 1:00'), artists: [{ name: 'Linked' }] }])[0].artist, 'Linked');
});
