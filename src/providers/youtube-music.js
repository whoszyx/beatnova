// YouTube Music provider — full-song streaming via the unofficial
// Innertube API (youtubei.js), anonymous only, no login/cookies.
//
// Honest status (verified 2026-12-30): from a datacenter IP, YouTube
// answers Innertube search with HTTP 403 (bot check). On a normal home
// connection it generally works anonymously, but YouTube can require a
// PO token / login at any time, and YouTube Music is region-restricted.
// Beatnova is full-songs only: every failure here degrades to a clear
// error with retry, never to a 30-second preview. It must never crash
// the app or spin forever.
//
// CORS matrix (why fetch is pluggable):
// - Tauri desktop: the app's own Rust `ytm_fetch` command (no CORS, and
//   headers travel as plain JSON — see normalizeTauriRequest for why
//   plugin-http could not carry User-Agent/Origin/Referer/Cookie).
// - Web dev (Vite): requests rewritten to /ytm-proxy (see vite.config.js).
// - Deployed web: Innertube sends no CORS headers, so this provider
//   reports unavailable and the UI shows an honest error + retry.
// - Node (tests/scripts): direct fetch.
//
// ToS note: using YouTube Music through Innertube may violate YouTube's
// Terms of Service. Beatnova is not affiliated with YouTube or Google.
// This provider is isolated so it can be disabled or removed cleanly.

import { diagnostics } from '../diagnostics.js';

const VISITOR_KEY = 'beatnova.ytm.visitorData';
const SEARCH_CACHE_MS = 5 * 60 * 1000;
const STREAM_CACHE_MS = 30 * 60 * 1000; // stream URLs expire; stay conservative

export class YtmUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'YtmUnavailableError';
  }
}

function detectEnv() {
  if (typeof window === 'undefined') return 'node';
  if ('__TAURI_INTERNALS__' in window) return 'tauri';
  if (import.meta.env?.DEV) return 'dev-proxy';
  return 'web';
}

/** Where can this provider actually run? Exported for UI + tests. */
export function ytmAvailability(env = detectEnv()) {
  switch (env) {
    case 'tauri':
      return { available: true, mode: env, reason: 'Desktop app: direct connection, no CORS.' };
    case 'dev-proxy':
      return { available: true, mode: env, reason: 'Web dev: Innertube via Vite proxy.' };
    case 'node':
      return { available: true, mode: env, reason: 'Node: direct connection.' };
    default:
      return {
        available: false,
        mode: env,
        reason: 'Full songs via YouTube Music need the Beatnova desktop app (or local dev) — a deployed website is not allowed to reach YouTube Music.',
      };
  }
}

/** Turn raw Innertube/network failures into honest human messages. */
export function classifyYtmError(err) {
  if (/M_ID|decipher|player script/i.test(String(err?.message ?? err))) {
    return 'YouTube changed its player script and stream deciphering failed. Try again, or check Settings > Diagnostics.';
  }
  const msg = String(err?.message ?? err ?? '');
  if (err instanceof YtmUnavailableError) return msg;
  if (/403|bot|sign in to confirm|not a bot/i.test(msg)) {
    return 'YouTube blocked this connection with a bot check. Try again in a bit, or check Settings > Diagnostics for the exact stage that failed.';
  }
  if (/login|log in|sign in|age|private|unavailable in your country|region/i.test(msg)) {
    return 'YouTube Music refused this track anonymously (login, age, or region restriction).';
  }
  if (/failed to fetch|networkerror|cors|load failed/i.test(msg)) {
    return 'Could not reach YouTube Music (network/CORS). Full songs work in the desktop app; check Settings > Diagnostics.';
  }
  if (/po.?token|attestation/i.test(msg)) {
    return 'YouTube is demanding a proof-of-origin token from this connection. Try again later, or check Settings > Diagnostics.';
  }
  return `YouTube Music failed: ${msg || 'unknown error'}. Check Settings > Diagnostics for details.`;
}

function textOf(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  return value.text ?? value.toString?.() ?? '';
}

/**
 * Artist and album from a song row's second column, "Artist • Album • 4:56".
 * youtubei.js only fills artists/album when those names are links, and since
 * 2026-12-30 YouTube Music often sends them as plain text.
 */
export function columnFacts(item) {
  const parts = cleanText(item?.flex_columns?.[1]?.title).split('•').map((part) => part.trim())
    .filter((part) => part && !SUBTITLE_NOISE.test(part)
      && !/^\d+(:\d{2})+$/.test(part)
      && !/^[\d.,]+\s*[KMB]?\s+(views|plays)$/i.test(part)
      && !/^(19|20)\d{2}$/.test(part));
  return { artist: parts[0] ?? '', album: item?.item_type === 'song' ? parts[1] ?? '' : '' };
}

/**
 * Map a youtubei.js music Search result (or a plain array of items) to
 * Beatnova Tracks. Pure + exported for unit tests with fixtures.
 */
export function parseMusicSearchResults(result, { limit = 30 } = {}) {
  let items = [];
  if (Array.isArray(result)) items = result;
  else if (result?.songs?.contents) items = result.songs.contents;
  else if (Array.isArray(result?.contents)) {
    for (const shelf of result.contents) {
      if (Array.isArray(shelf?.contents)) items.push(...shelf.contents);
    }
  }
  const tracks = [];
  for (const item of items) {
    const videoId = item?.id;
    const title = textOf(item?.title) || textOf(item?.name);
    if (!videoId || !title) continue;
    if (item.item_type && !['song', 'video', 'non_music_track'].includes(item.item_type)) continue;
    const artists = (item.artists ?? item.authors ?? [])
      .map((a) => a?.name)
      .filter(Boolean);
    const facts = columnFacts(item);
    const thumbs = item.thumbnails ?? item.thumbnail?.contents ?? [];
    const artwork = thumbs.length
      ? [...thumbs].sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null
      : null;
    tracks.push({
      id: `ytmusic:${videoId}`,
      provider: 'ytmusic',
      title,
      artist: artists.join(', ') || facts.artist || 'Unknown artist',
      album: item.album?.name ?? facts.album,
      albumId: item.album?.id ?? null,
      artistId: (item.artists ?? item.authors ?? [])[0]?.channel_id ?? null,
      artwork,
      durationMs: item.duration?.seconds ? Math.round(item.duration.seconds * 1000) : null,
      streamUrl: null, // resolved lazily in getStreamUrl (URLs expire)
      isPreview: false,
      sourceUrl: `https://music.youtube.com/watch?v=${videoId}`,
    });
    if (tracks.length >= limit) break;
  }
  return tracks;
}

// ---------------------------------------------------------------------------
// Catalog browsing (grouped search, artist/album pages, explore, lyrics).
// Pure parsers below take youtubei.js result objects (or plain fixtures
// with the same fields) and return plain Beatnova shapes; the provider
// methods further down do the fetching. Parsing is defensive throughout:
// Text objects vs strings, thumbnail arrays vs MusicThumbnail.contents,
// and missing fields are all normal in Innertube responses.
// ---------------------------------------------------------------------------

/** Text object | string | {runs} -> trimmed plain string ('' if none). */
function cleanText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (typeof value.text === 'string' && value.text.trim()) return value.text.trim();
  if (Array.isArray(value.runs) && value.runs.length) {
    return value.runs.map((run) => run?.text ?? '').join('').trim();
  }
  if (typeof value.text === 'string') return value.text.trim();
  const asString = value.toString?.();
  return asString && asString !== '[object Object]' ? asString.trim() : '';
}

/** Largest thumbnail URL from any of the shapes youtubei.js uses. */
function artworkOf(source) {
  if (!source) return null;
  const candidates = Array.isArray(source)
    ? [source]
    : [source.thumbnails, source.foreground_thumbnail, source.thumbnail, source.background];
  for (const candidate of candidates) {
    const list = Array.isArray(candidate) ? candidate : candidate?.contents;
    if (Array.isArray(list) && list.length) {
      const best = [...list]
        .filter((thumb) => thumb?.url)
        .sort((a, b) => ((b.width ?? b.height ?? 0) - (a.width ?? a.height ?? 0)))[0];
      if (best?.url) return best.url;
    }
    if (typeof candidate?.url === 'string' && candidate.url) return candidate.url;
  }
  return null;
}

/** Accept an item array, a shelf ({contents}), or a search result. */
function unwrapItems(input, shelfKeys = []) {
  if (Array.isArray(input)) return input;
  for (const key of shelfKeys) {
    if (Array.isArray(input?.[key]?.contents)) return input[key].contents;
  }
  if (Array.isArray(input?.contents)) return input.contents;
  return [];
}

function subtitleParts(item) {
  return cleanText(item?.subtitle).split('•').map((part) => part.trim()).filter(Boolean);
}

const SUBTITLE_NOISE = /^(album|single|ep|playlist|song|video|artist|profile|podcast|station)$/i;

function artistNamesOf(item) {
  const listed = (item?.artists ?? item?.authors ?? [])
    .map((artist) => cleanText(artist?.name ?? artist))
    .filter(Boolean);
  if (listed.length) return listed;
  const author = cleanText(item?.author?.name);
  if (author) return [author];
  // TwoRowItem subtitle fallback: "Album • Adele • 2021", "Song • Artist".
  return subtitleParts(item).filter((part) =>
    !SUBTITLE_NOISE.test(part)
    && !/^(19|20)\d{2}$/.test(part)
    && !/views?$/i.test(part)
    && !/subscribers?$/i.test(part)
    && !/^\d[\d.,]*\s*(songs?|tracks?)$/i.test(part));
}

function parseYear(value) {
  const match = cleanText(value).match(/\b(?:19|20)\d{2}\b/);
  return match ? match[0] : null;
}

function parseSubscribers(item) {
  const direct = cleanText(item?.subscribers);
  if (/\d/.test(direct)) return direct;
  const match = cleanText(item?.subtitle)
    .match(/([\d][\d.,]*\s*[KMB]?\s+subscribers?)/i);
  return match ? match[1].trim() : null;
}

function dedupeById(list) {
  const seen = new Set();
  return list.filter((entry) => {
    if (!entry?.id || seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  });
}

/**
 * One youtubei.js item -> Beatnova Track (same shape as
 * parseMusicSearchResults), or null if it is not a playable song/video.
 * defaults fill artist/album/artwork the item itself may lack (album
 * track lists, artist top songs). allowUnknown is for album contents,
 * whose items can arrive typed 'unknown'/'endpoint'.
 */
function toTrack(item, defaults = {}, { allowUnknown = false } = {}) {
  const type = item?.item_type;
  const playable = !type || ['song', 'video', 'non_music_track'].includes(type)
    || (allowUnknown && ['unknown', 'endpoint'].includes(type));
  if (!playable) return null;
  const videoId = item?.id ?? item?.videoId ?? item?.endpoint?.payload?.videoId;
  const title = cleanText(item?.title) || cleanText(item?.name);
  if (!videoId || !title) return null;
  let durationMs = null;
  if (item?.duration?.seconds) durationMs = Math.round(item.duration.seconds * 1000);
  else {
    const durationText = cleanText(item?.duration?.text ?? item?.duration) || cleanText(item?.fixed_columns?.[0]?.title);
    const parts = durationText.match(/^(\d+):([0-5]\d)(?::([0-5]\d))?$/);
    if (parts) {
      const seconds = parts[3]
        ? Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3])
        : Number(parts[1]) * 60 + Number(parts[2]);
      durationMs = seconds * 1000;
    }
  }
  return {
    id: `ytmusic:${videoId}`,
    provider: 'ytmusic',
    title,
    artist: artistNamesOf(item).join(', ') || columnFacts(item).artist || defaults.artist || 'Unknown artist',
    artistId: (item?.artists ?? item?.authors ?? [])[0]?.channel_id ?? defaults.artistId ?? null,
    album: cleanText(item?.album?.name) || defaults.album || '',
    albumId: item?.album?.id ?? defaults.albumId ?? null,
    artwork: artworkOf(item) ?? defaults.artwork ?? null,
    durationMs,
    streamUrl: null, // resolved lazily in getStreamUrl (URLs expire)
    isPreview: false,
    sourceUrl: `https://music.youtube.com/watch?v=${videoId}`,
  };
}

function tracksFromItems(items, defaults = {}, options = {}) {
  const { limit = Infinity, ...trackOptions } = options;
  const tracks = [];
  for (const item of unwrapItems(items)) {
    const track = toTrack(item, defaults, trackOptions);
    if (track) tracks.push(track);
    if (tracks.length >= limit) break;
  }
  return dedupeById(tracks);
}

/**
 * Artist shelf/carousel items -> [{ id, name, artwork, subscribers }].
 * subscribers is a display string ("1.2M subscribers") or null.
 */
export function parseArtistItems(items, { limit = Infinity } = {}) {
  const artists = [];
  for (const item of unwrapItems(items, ['artists'])) {
    if (item?.item_type && !['artist', 'library_artist'].includes(item.item_type)) continue;
    const name = cleanText(item?.name) || cleanText(item?.title);
    if (!item?.id || !name) continue;
    artists.push({
      id: item.id,
      name,
      artwork: artworkOf(item),
      subscribers: parseSubscribers(item),
    });
    if (artists.length >= limit) break;
  }
  return dedupeById(artists);
}

/**
 * Album/single shelf/carousel items ->
 * [{ id, name, artwork, artist, year }]. artist is '' and year null
 * when the item does not carry them (artist-page singles often don't;
 * parseArtistPage fills the artist in).
 */
export function parseAlbumItems(items, { limit = Infinity } = {}) {
  const albums = [];
  for (const item of unwrapItems(items, ['albums'])) {
    if (item?.item_type && !['album', 'single', 'ep'].includes(item.item_type)) continue;
    const name = cleanText(item?.title) || cleanText(item?.name);
    if (!item?.id || !name) continue;
    albums.push({
      id: item.id,
      name,
      artwork: artworkOf(item),
      artist: artistNamesOf(item).join(', '),
      year: parseYear(item?.year) ?? parseYear(cleanText(item?.subtitle)),
    });
    if (albums.length >= limit) break;
  }
  return dedupeById(albums);
}

function normalizeName(value) {
  return cleanText(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Rank artists for a query: exact normalized name first, then
 * startsWith, then includes; original order breaks ties. Non-mutating.
 */
export function rankArtists(artists, query) {
  const needle = normalizeName(query);
  const list = Array.isArray(artists) ? [...artists] : [];
  if (!needle) return list;
  const bucket = (artist) => {
    const name = normalizeName(artist?.name);
    if (name === needle) return 0;
    if (name.startsWith(needle)) return 1;
    if (name.includes(needle)) return 2;
    return 3;
  };
  return list
    .map((artist, index) => ({ artist, index, rank: bucket(artist) }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map(({ artist }) => artist);
}

/**
 * yt.music.getArtist() result -> artist page shape. Sections are
 * classified by header-title heuristics (Top songs/Songs, Albums,
 * Singles/EPs); other sections (Videos, Playlists, Fans also like…)
 * are ignored, as are unrecognized ones.
 */
export function parseArtistPage(result, artistId) {
  const header = result?.header ?? {};
  const name = cleanText(header.title) || cleanText(header.name);
  const artwork = artworkOf(header);
  const page = {
    id: artistId ?? result?.id ?? null,
    name,
    description: cleanText(header.description) || cleanText(header.description?.description),
    artwork,
    subscribers: parseSubscribers(header),
    topTracks: [],
    albums: [],
    singles: [],
  };
  const sections = Array.isArray(result?.sections) ? result.sections : [];
  for (const section of sections) {
    const contents = Array.isArray(section?.contents) ? section.contents : [];
    if (!contents.length) continue;
    const title = (cleanText(section?.header?.title)
      || cleanText(section?.title)
      || cleanText(section?.header)).toLowerCase();
    if (/\bsingles?\b|\beps?\b/.test(title)) {
      page.singles.push(...parseAlbumItems(contents));
    } else if (/\balbums?\b/.test(title)) {
      page.albums.push(...parseAlbumItems(contents));
    } else if (/\bsongs?\b|\btop\b|\bpopular\b|\bhits?\b/.test(title)) {
      page.topTracks.push(...tracksFromItems(contents, { artist: name, artistId, artwork }));
    } else if (!title) {
      // Headerless section: infer from item types, else leave it out.
      const types = contents.map((item) => item?.item_type).filter(Boolean);
      if (types.length && types.every((type) => ['album', 'single', 'ep'].includes(type))) {
        page.albums.push(...parseAlbumItems(contents));
      } else if (types.length && types.every((type) => ['song', 'video'].includes(type))) {
        page.topTracks.push(...tracksFromItems(contents, { artist: name, artistId, artwork }));
      }
    }
  }
  page.topTracks = dedupeById(page.topTracks);
  page.albums = dedupeById(page.albums).map((album) => ({ ...album, artist: album.artist || name }));
  page.singles = dedupeById(page.singles).map((single) => ({ ...single, artist: single.artist || name }));
  return page;
}

/**
 * yt.music.getAlbum() result -> album page shape. Track artist, album
 * and artwork fall back to the header, which is where album track
 * lists usually keep them.
 */
export function parseAlbumPage(result, albumId) {
  const header = result?.header ?? {};
  const title = cleanText(header.title) || cleanText(header.name);
  const artist = cleanText(header.author?.name)
    || cleanText(header.strapline_text_one)
    || artistNamesOf(header).join(', ');
  const artwork = artworkOf(header) ?? artworkOf(result?.background) ?? artworkOf(result);
  return {
    id: albumId ?? result?.id ?? null,
    title,
    artist,
    artwork,
    year: parseYear(header.year)
      ?? parseYear(cleanText(header.subtitle))
      ?? parseYear(cleanText(header.second_subtitle)),
    tracks: tracksFromItems(
      result?.contents,
      { artist, album: title, albumId, artwork },
      { allowUnknown: true },
    ),
  };
}

/**
 * yt.music.getExplore() result -> [{ title, tracks }], keeping only
 * playable song/video items per section and dropping empty sections.
 */
export function parseExploreSections(result, { limitPerSection = 20 } = {}) {
  const sections = Array.isArray(result) ? result : (result?.sections ?? []);
  const parsed = [];
  for (const section of Array.isArray(sections) ? sections : []) {
    const tracks = tracksFromItems(section?.contents, {}, { limit: limitPerSection });
    if (!tracks.length) continue;
    const title = cleanText(section?.header?.title)
      || cleanText(section?.title)
      || cleanText(section?.header)
      || 'Trending';
    parsed.push({ title, tracks });
  }
  return parsed;
}

/** yt.music.getLyrics() shelf (or undefined) -> plain text or null. */
export function parseLyricsText(result) {
  if (typeof result === 'string') return result.trim() || null;
  return cleanText(result?.description) || null;
}

/**
 * Route a YouTube URL to its Vite dev proxy by HOST (see vite.config.js).
 * Returns the same-origin proxy path, or null if no proxy applies.
 * Exported for unit tests.
 *
 * Host routing matters: youtubei.js 18.3 fetches almost everything from
 * www.youtube.com — /sw.js_data and /youtubei/v1/config (session),
 * /iframe_api (player id) and /s/player/.../base.js (Player.create),
 * and /youtubei/v1/... for search/getInfo (HTTPClient PRODUCTION_1).
 * Only music.youtube.com URLs belong on /ytm-proxy. Routing by path
 * (the old /s/player check) sent /iframe_api to music.youtube.com,
 * which 404s there: "Failed to get player id" in the browser while
 * Node test:live passed. googlevideo/ytimg are deliberately NOT
 * proxied: audio plays via <audio> and artwork via <img>, neither
 * needs CORS, and proxying would break range streaming.
 */
export function routeDevProxyUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  let prefix = null;
  if (host === 'music.youtube.com') prefix = '/ytm-proxy';
  else if (host === 'suggestqueries-clients6.youtube.com') prefix = '/yt-suggest';
  else if (host === 'youtubei.googleapis.com') prefix = '/yt-api';
  else if (host === 'youtube.com' || host.endsWith('.youtube.com')) prefix = '/yt-player';
  if (!prefix) return null;
  return `${prefix}${parsed.pathname}${parsed.search}`;
}

/** Dev-only probe route for googlevideo (audio itself is never proxied). */
export function routeMediaProbeUrl(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (!/(^|\.)googlevideo\.com$/.test(parsed.hostname)) return null;
  return `/yt-media/${parsed.hostname}${parsed.pathname}${parsed.search}`;
}

// Headers browsers refuse to let fetch() set. youtubei.js sets several
// (Cookie + User-Agent + Referer on /sw.js_data, User-Agent on the
// player script); in Node they go out as-is, in the browser they would
// be silently stripped. Tunnel them to the dev proxy under x-proxy-*
// names; vite.config.js restores them on the upstream request.
const FORBIDDEN_HEADERS = ['cookie', 'user-agent', 'origin', 'referer'];

const DESKTOP_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * Normalize a fetch call for the desktop Rust transport.
 *
 * Root cause of the v0.6.0/v0.6.1 desktop preview bug, end to end:
 * youtubei.js only sets User-Agent/Origin when Platform.shim.server is
 * true (Node). In the Tauri webview it does not, because a browser fetch
 * would add them itself. But plugin-http does not send from the browser:
 * its JS runs init headers through `new Headers()` + `new Request()` in
 * WebView2, which silently strip forbidden headers (User-Agent, Origin,
 * Referer, Cookie), then reqwest in Rust sends no User-Agent at all.
 * YouTube bot-checked those anonymous-looking Innertube calls, search /
 * findFull failed, and the catalog fell back to 30-second previews.
 * Normalizing to a plain object (v0.6.1) changed nothing, because the
 * plugin re-wrapped it in Headers. So desktop requests now go through
 * the app's own Rust `ytm_fetch` command with headers as a plain JSON
 * array — nothing in the webview ever constructs Headers/Request from
 * them, and Rust sets them verbatim.
 *
 * Handles every shape youtubei.js (and our own code) produces: string /
 * URL / Request input, Headers / array / plain-object headers, and
 * string / URLSearchParams / ArrayBuffer / typed-array / Blob bodies.
 * Exported for tests.
 */
export async function normalizeTauriRequest(input, init) {
  const url = typeof input === 'string' || input instanceof URL
    ? String(input)
    : input?.url ?? String(input);
  const byLower = new Map();
  const collect = (source) => {
    if (!source) return;
    const entries = typeof source.entries === 'function' && !Array.isArray(source)
      ? source.entries()
      : Array.isArray(source) ? source : Object.entries(source);
    for (const [name, value] of entries) {
      if (value === undefined || value === null) continue;
      byLower.set(String(name).toLowerCase(), [String(name), String(value)]);
    }
  };
  collect(input?.headers);
  collect(init?.headers);
  const has = (name) => byLower.has(name);
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { /* keep empty */ }
  if (/(^|\.)youtube\.com$/.test(host) || host === 'youtubei.googleapis.com') {
    if (!has('user-agent')) byLower.set('user-agent', ['User-Agent', DESKTOP_USER_AGENT]);
    if (!has('origin')) byLower.set('origin', ['Origin', 'https://www.youtube.com']);
    if (!has('referer')) byLower.set('referer', ['Referer', 'https://www.youtube.com/']);
  }
  const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase();
  let rawBody = init?.body ?? undefined;
  if (rawBody === undefined && input?.clone && !['GET', 'HEAD'].includes(method)) {
    rawBody = await input.clone().text().catch(() => undefined) || undefined;
  }
  let body = null;
  let bodyBase64 = null;
  if (rawBody !== undefined && rawBody !== null && !['GET', 'HEAD'].includes(method)) {
    if (typeof rawBody === 'string') body = rawBody;
    else if (rawBody instanceof URLSearchParams) {
      body = rawBody.toString();
      if (!has('content-type')) byLower.set('content-type', ['Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8']);
    } else if (rawBody instanceof ArrayBuffer || ArrayBuffer.isView(rawBody)) {
      const bytes = rawBody instanceof ArrayBuffer
        ? new Uint8Array(rawBody)
        : new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength);
      bodyBase64 = bytesToBase64(bytes);
    } else if (typeof Blob !== 'undefined' && rawBody instanceof Blob) {
      bodyBase64 = bytesToBase64(new Uint8Array(await rawBody.arrayBuffer()));
      if (rawBody.type && !has('content-type')) byLower.set('content-type', ['Content-Type', rawBody.type]);
    } else {
      throw new Error(`Unsupported request body type for desktop transport: ${rawBody?.constructor?.name ?? typeof rawBody}`);
    }
  }
  const headers = [...byLower.values()];
  const probe = /(^|\.)googlevideo\.com$/.test(host)
    || headers.some(([name]) => name.toLowerCase() === 'range');
  return { url, init: { method, headers, body, bodyBase64, probe } };
}

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Stage label for diagnostics, from a request URL (no query: ids stay out). */
export function diagnosticStage(url, probe = false) {
  let parsed;
  try { parsed = new URL(url); } catch { return 'request'; }
  if (probe || /(^|\.)googlevideo\.com$/.test(parsed.hostname)) return 'stream-probe';
  if (parsed.pathname.includes('/sw.js_data')) return 'visitor-session';
  if (parsed.pathname.includes('/youtubei/v1/player')) return 'player';
  if (parsed.pathname.includes('/youtubei/v1/search')) return 'search';
  if (parsed.pathname.includes('/youtubei/v1/browse')) return 'browse';
  if (parsed.pathname.includes('/youtubei/v1/next')) return 'next';
  if (parsed.pathname.includes('/youtubei/v1/config')) return 'innertube-config';
  if (parsed.pathname.includes('/s/player/') || parsed.pathname.includes('iframe_api')) return 'player-script';
  return `request ${parsed.hostname}${parsed.pathname}`;
}

/**
 * Rebuild a fetch Response from the Rust transport result. Exported for
 * tests. Null-body statuses and probe results carry no body.
 */
export function tauriResponse({ status, statusText = '', url = '', headers = [], body = '' }) {
  const nullBody = [101, 103, 204, 205, 304].includes(status) || body === '' || body === null;
  const response = new Response(nullBody ? null : body, { status, statusText, headers });
  try { Object.defineProperty(response, 'url', { value: url }); } catch { /* read-only in some engines */ }
  return response;
}

async function makeFetch(mode) {
  if (mode === 'tauri') {
    const { invoke } = await import('@tauri-apps/api/core');
    return async (input, init) => {
      const { url, init: req } = await normalizeTauriRequest(input, init);
      const stage = diagnosticStage(url, req.probe);
      try {
        const result = await invoke('ytm_fetch', {
          method: req.method, url, headers: req.headers,
          body: req.body, bodyBase64: req.bodyBase64, probe: req.probe,
        });
        diagnostics.record(stage, result.status < 400, `${req.method} HTTP ${result.status}`);
        return tauriResponse(result);
      } catch (err) {
        diagnostics.record(stage, false, `${req.method} ${err?.message ?? err}`);
        throw err;
      }
    };
  }
  if (mode === 'dev-proxy') {
    return async (input, init) => {
      const url = typeof input === 'string' || input instanceof URL
        ? String(input)
        : input?.url ?? String(input);
      const proxied = routeDevProxyUrl(url);
      if (!proxied) return fetch(input, init);
      // HTTPClient passes a Request object plus an init without method;
      // rewriting to a string URL must carry method/body/headers over
      // from the Request or POSTs become body-less GETs.
      const headers = new Headers(init?.headers ?? input?.headers ?? undefined);
      for (const name of FORBIDDEN_HEADERS) {
        const value = headers.get(name);
        if (value) {
          headers.set(`x-proxy-${name}`, value);
          headers.delete(name);
        }
      }
      const { credentials: _dropped, ...restInit } = init ?? {};
      const method = init?.method ?? input?.method ?? 'GET';
      let body = init?.body ?? undefined;
      if (body === undefined && input?.clone && !['GET', 'HEAD'].includes(method)) {
        body = await input.clone().text().catch(() => undefined) || undefined;
      }
      return fetch(proxied, { ...restInit, method, headers, body });
    };
  }
  return (...args) => fetch(...args);
}

/**
 * JavaScript evaluator for youtubei.js deciphering (v18+).
 * youtubei.js ships no interpreter: Platform.shim.eval throws
 * "you must provide your own JavaScript evaluator" until we install one.
 * Documented pattern (ytjs.dev guide): the extracted player script in
 * data.output already ends with `return process(n, sp, s)` and yields
 * { sig, n }, so evaluating it as a function body is the whole job.
 * Works in browser, Tauri webview (CSP is null), and Node alike.
 * Exported for unit tests.
 */
export async function evaluatePlayerScript(data) {
  return new Function(data.output)();
}

let innertubePromise = null;
async function getInnertube(mode, { fresh = false, visitorData = null } = {}) {
  if (fresh) innertubePromise = null;
  if (!innertubePromise) {
    innertubePromise = (async () => {
      const { Innertube, Platform } = await import('youtubei.js');
      Platform.shim.eval = evaluatePlayerScript;
      const yt = await Innertube.create({
        fetch: await makeFetch(mode),
        lang: 'en',
        ...(visitorData ? { visitor_data: visitorData } : {}),
      });
      // Persist the session's real visitorData (Metrolist/InnerTubeX
      // treat it as load-bearing: without it /player answers
      // LOGIN_REQUIRED for many tracks).
      storeVisitorData(yt.session?.context?.client?.visitorData);
      return yt;
    })();
    // Don't cache a rejected session forever.
    innertubePromise.catch(() => { innertubePromise = null; });
  }
  return innertubePromise;
}

const searchCache = new Map();
const streamCache = new Map();
const catalogCache = new Map(); // grouped search / pages / trending / lyrics

function catalogCached(key) {
  const cached = catalogCache.get(key);
  return cached && Date.now() - cached.at < SEARCH_CACHE_MS ? cached.value : undefined;
}

function catalogStore(key, value) {
  catalogCache.set(key, { at: Date.now(), value });
  return value;
}

/** Never spin forever on a hung Innertube request. */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out — check your connection`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function assertPlayable(info) {
  const status = info.playability_status?.status;
  if (status && status !== 'OK') {
    throw new Error(info.playability_status?.reason || `Playability: ${status}`);
  }
}


// ---------------------------------------------------------------------------
// Metrolist-style stream resolution (behavior reference only; no GPL code).
//
// What Metrolist/InnerTubeX and similar players do, and what we now match:
// 1. visitorData is load-bearing. Fetch it once from /sw.js_data, persist
//    it, and send it in context.client.visitorData + X-Goog-Visitor-Id on
//    every /player request. Without it many tracks answer LOGIN_REQUIRED.
// 2. Lead with tokenless clients that never emit an n-signature, so no
//    player-script deciphering is needed at all: VISIONOS first (full
//    adaptive audio), IOS_PRODUCER as backup (only muxed itag 18, 360p
//    MP4 with ~96 kbps AAC, but needs no PO token/session). ANDROID_VR
//    dropped to last: YouTube now wants a PO token for it, so its URLs
//    resolve fine and then 403 at the CDN.
// 3. A /player "OK" does not mean the URL plays (PO-token / bad-session
//    buckets 403 at googlevideo, sometimes after ~1 MB). Probe every
//    candidate URL with an open-ended Range request before handing it to
//    <audio>; on 403 fall through to the next client, and if the whole
//    chain is refused, replace the visitor session once and retry.
// Client definitions: VISIONOS from youtubei.js 18.3 Constants.CLIENTS;
// IOS_PRODUCER (absent from youtubei.js) from yt-dlp's public
// INNERTUBE_CLIENTS definition:
// https://github.com/yt-dlp/yt-dlp/commit/7940e14e3fdda9b6030053bc5800060e0e416ce1
// ---------------------------------------------------------------------------

export const STREAM_CLIENT_ORDER = [
  'VISIONOS', 'IOS_PRODUCER', 'WEB_REMIX', 'iOS', 'ANDROID', 'ANDROID_VR',
];

const DIRECT_CLIENTS = {
  VISIONOS: {
    clientName: 'VISIONOS', clientVersion: '1.02', clientId: '101',
    deviceMake: 'Apple', deviceModel: 'RealityDevice17,1',
    osName: 'visionOS', osVersion: '26.5.23O471',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15',
  },
  IOS_PRODUCER: {
    clientName: 'IOS_PRODUCER', clientVersion: '0.147.945', clientId: '92',
    deviceMake: 'Apple', deviceModel: 'iPhone16,2',
    osName: 'iPhone', osVersion: '18.3.2.22D82',
    userAgent: 'com.google.ios.youtubeproducer/0.147.945 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
  },
};

let memoryVisitorData = null;

export function loadVisitorData(storage = globalThis.localStorage) {
  try {
    return storage?.getItem(VISITOR_KEY) || memoryVisitorData;
  } catch {
    return memoryVisitorData;
  }
}

export function storeVisitorData(value, storage = globalThis.localStorage) {
  if (!value || typeof value !== 'string') return;
  memoryVisitorData = value;
  try { storage?.setItem(VISITOR_KEY, value); } catch { /* memory only */ }
}

export function clearVisitorData(storage = globalThis.localStorage) {
  memoryVisitorData = null;
  try { storage?.removeItem(VISITOR_KEY); } catch { /* ignore */ }
}

/** Extract visitorData (device_info[13]) from a /sw.js_data body. */
export function parseSwJsVisitorData(text) {
  if (!text?.startsWith(")]}'")) return null;
  try {
    const data = JSON.parse(text.substring(5));
    const deviceInfo = data?.[0]?.[2]?.[0]?.[0];
    return typeof deviceInfo?.[13] === 'string' ? deviceInfo[13] : null;
  } catch {
    return null;
  }
}

async function fetchVisitorData(fetchImpl) {
  const res = await withTimeout(fetchImpl('https://www.youtube.com/sw.js_data', {
    headers: {
      Accept: '*/*',
      'Accept-Language': 'en-US',
      Referer: 'https://www.youtube.com/sw.js',
      'User-Agent': DIRECT_CLIENTS.VISIONOS.userAgent,
    },
  }), 20000, 'YouTube visitor session');
  if (!res.ok) throw new Error(`visitor session HTTP ${res.status}`);
  const visitorData = parseSwJsVisitorData(await res.text());
  if (!visitorData) throw new Error('visitor session missing visitorData');
  storeVisitorData(visitorData);
  return visitorData;
}

async function ensureVisitorData(fetchImpl, { refresh = false } = {}) {
  if (!refresh) {
    const stored = loadVisitorData();
    if (stored) return stored;
  } else {
    clearVisitorData();
  }
  return fetchVisitorData(fetchImpl);
}

/** Direct InnerTube /player request for a tokenless client. Exported for tests. */
export function buildPlayerRequest(clientName, videoId, visitorData) {
  const client = DIRECT_CLIENTS[clientName];
  if (!client) throw new Error(`Unknown direct client ${clientName}`);
  return {
    url: 'https://www.youtube.com/youtubei/v1/player?prettyPrint=false',
    init: {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-YouTube-Client-Name': client.clientId,
        'X-YouTube-Client-Version': client.clientVersion,
        ...(visitorData ? { 'X-Goog-Visitor-Id': visitorData } : {}),
        'User-Agent': client.userAgent,
        Origin: 'https://www.youtube.com',
        Referer: 'https://www.youtube.com/',
      },
      body: JSON.stringify({
        context: {
          client: {
            clientName: client.clientName,
            clientVersion: client.clientVersion,
            deviceMake: client.deviceMake,
            deviceModel: client.deviceModel,
            osName: client.osName,
            osVersion: client.osVersion,
            userAgent: client.userAgent,
            hl: 'en',
            gl: 'US',
            ...(visitorData ? { visitorData } : {}),
          },
        },
        videoId,
        playbackContext: {
          contentPlaybackContext: { html5Preference: 'HTML5_PREF_WANTS' },
        },
        racyCheckOk: true,
        contentCheckOk: true,
      }),
    },
  };
}

/**
 * Pick a direct-URL audio format from a raw /player response. Ciphered
 * formats are skipped (tokenless clients should not emit them); muxed
 * formats (IOS_PRODUCER itag 18) are accepted as the backup they are.
 * Exported for tests.
 */
export function pickDirectAudioFormat(playerResponse) {
  const status = playerResponse?.playabilityStatus?.status;
  if (status && status !== 'OK') {
    const reason = playerResponse.playabilityStatus.reason || status;
    const err = new Error(`${status}: ${reason}`);
    err.playabilityStatus = status;
    throw err;
  }
  const streaming = playerResponse?.streamingData ?? {};
  const formats = [...(streaming.adaptiveFormats ?? []), ...(streaming.formats ?? [])]
    .filter((f) => f?.url && !f.signatureCipher && !f.cipher);
  const audioOnly = formats.filter((f) => /^audio\//.test(f.mimeType ?? ''));
  const pool = audioOnly.length ? audioOnly : formats;
  pool.sort((a, b) => (b.bitrate ?? b.averageBitrate ?? 0) - (a.bitrate ?? a.averageBitrate ?? 0));
  const format = pool[0];
  if (!format) throw new Error('No direct audio format in player response');
  return {
    url: format.url,
    itag: format.itag ?? null,
    mimeType: format.mimeType ?? null,
    bitrate: format.bitrate ?? format.averageBitrate ?? null,
    muxed: audioOnly.length === 0,
  };
}

/**
 * Probe a googlevideo URL before handing it to <audio>. Open-ended
 * Range (bytes=0-): short ranges can pass even in a PO-token-blocked
 * session that 403s the rest of the file. Body is cancelled as soon as
 * headers land, so this stays cheap. Exported for tests.
 */
export async function probeStreamUrl(url, { fetchImpl, mode } = {}) {
  const target = mode === 'dev-proxy' ? routeMediaProbeUrl(url) ?? url : url;
  const doFetch = mode === 'dev-proxy' ? fetch : (fetchImpl ?? fetch);
  const res = await withTimeout(doFetch(target, {
    headers: { Range: 'bytes=0-' },
  }), 20000, 'Stream probe');
  try { await res.body?.cancel?.(); } catch { /* already closed */ }
  if (res.status === 200 || res.status === 206) return { ok: true, status: res.status };
  return { ok: false, status: res.status };
}

/**
 * Run stream candidates in order, probing each resolved URL and falling
 * through on failure. Candidates: [{ client, resolve(): {url, ...} }].
 * Exported for tests with mocked resolvers/probes.
 */
export async function resolveStreamCandidates(candidates, probe) {
  const failures = [];
  for (const { client, resolve } of candidates) {
    try {
      const result = await resolve();
      if (!result?.url) throw new Error('No playable audio format returned');
      const verdict = await probe(result.url);
      if (!verdict.ok) {
        const err = new Error(`CDN probe HTTP ${verdict.status} (URL resolved but not served — PO token / bad session)`);
        err.probeStatus = verdict.status;
        throw err;
      }
      console.info(`[Beatnova/YTM] ${client}: OK${result.itag ? ` itag ${result.itag}` : ''}${result.muxed ? ' (muxed)' : ''}, probe ${verdict.status}`);
      diagnostics.record(`stream:${client}`, true, `itag ${result.itag ?? '?'}${result.muxed ? ' muxed' : ''}, probe ${verdict.status}`);
      return { ...result, client };
    } catch (err) {
      console.info(`[Beatnova/YTM] ${client}: failed — ${err?.message ?? err}`);
      diagnostics.record(`stream:${client}`, false, String(err?.message ?? err));
      failures.push({ client, error: err });
    }
  }
  const summary = failures.map((f) => `${f.client}: ${f.error?.message ?? f.error}`).join(' | ');
  const err = new Error(`All stream clients failed (${summary})`);
  err.failures = failures;
  err.loginRequired = failures.some((f) => f.error?.playabilityStatus === 'LOGIN_REQUIRED'
    || /LOGIN_REQUIRED|sign in to confirm/i.test(String(f.error?.message ?? '')));
  err.probeRefused = failures.some((f) => f.error?.probeStatus === 403);
  err.definitive = failures.length > 0 && failures.every((f) =>
    ['UNPLAYABLE', 'ERROR'].includes(f.error?.playabilityStatus));
  throw err;
}

export const youtubeMusicProvider = {
  id: 'ytmusic',
  name: 'YouTube Music',
  description: 'Full songs from the YouTube Music catalog (anonymous, unofficial).',
  isPreviewProvider: false,

  availability() {
    return ytmAvailability();
  },

  async search(query, { limit = 30, signal } = {}) {
    const { available, mode, reason } = ytmAvailability();
    if (!available) throw new YtmUnavailableError(reason);
    const cacheKey = `${query.trim().toLowerCase()}|${limit}`;
    const cached = searchCache.get(cacheKey);
    if (cached && Date.now() - cached.at < SEARCH_CACHE_MS) return cached.tracks;
    try {
      const yt = await withTimeout(getInnertube(mode), 20000, 'YouTube Music connection');
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const result = await withTimeout(yt.music.search(query, { type: 'song' }), 20000, 'YouTube Music search');
      const tracks = parseMusicSearchResults(result, { limit });
      diagnostics.record('search', true, `${tracks.length} full songs`);
      searchCache.set(cacheKey, { at: Date.now(), tracks });
      return tracks;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      throw new Error(classifyYtmError(err));
    }
  },

  async homeSection(seed, { limit = 18, signal } = {}) {
    return this.search(seed, { limit, signal });
  },

  /**
   * Grouped search: artists (ranked, exact name first), albums and
   * songs from parallel type-filtered searches. Partial failure still
   * returns the groups that answered; total failure throws classified.
   * Empty query -> empty groups, like search().
   */
  async searchGrouped(query, { limit = 20 } = {}) {
    const empty = { artists: [], albums: [], songs: [] };
    if (!String(query ?? '').trim()) return empty;
    const { available, mode, reason } = ytmAvailability();
    if (!available) throw new YtmUnavailableError(reason);
    const cacheKey = `grouped|${query.trim().toLowerCase()}|${limit}`;
    const cached = catalogCached(cacheKey);
    if (cached) return cached;
    let yt;
    try {
      yt = await withTimeout(getInnertube(mode), 20000, 'YouTube Music connection');
    } catch (err) {
      throw new Error(classifyYtmError(err));
    }
    const shelfItems = (result, key, types) => {
      if (Array.isArray(result?.[key]?.contents)) return result[key].contents;
      // Filtered shelves are not always titled the way the getters
      // expect; fall back to scanning every shelf by item type.
      const items = [];
      for (const shelf of Array.isArray(result?.contents) ? result.contents : []) {
        for (const item of Array.isArray(shelf?.contents) ? shelf.contents : []) {
          if (types.includes(item?.item_type)) items.push(item);
        }
      }
      return items;
    };
    const [artistResult, albumResult, songResult] = await Promise.allSettled([
      withTimeout(yt.music.search(query, { type: 'artist' }), 20000, 'YouTube Music artist search'),
      withTimeout(yt.music.search(query, { type: 'album' }), 20000, 'YouTube Music album search'),
      withTimeout(yt.music.search(query, { type: 'song' }), 20000, 'YouTube Music search'),
    ]);
    const settled = [artistResult, albumResult, songResult];
    if (settled.every((result) => result.status === 'rejected')) {
      throw new Error(classifyYtmError(settled[0].reason));
    }
    const grouped = {
      artists: artistResult.status === 'fulfilled'
        ? rankArtists(
          parseArtistItems(shelfItems(artistResult.value, 'artists', ['artist', 'library_artist']), { limit }),
          query,
        )
        : [],
      albums: albumResult.status === 'fulfilled'
        ? parseAlbumItems(shelfItems(albumResult.value, 'albums', ['album']), { limit })
        : [],
      songs: songResult.status === 'fulfilled'
        ? parseMusicSearchResults(songResult.value, { limit })
        : [],
    };
    // Only cache a complete answer; a partial one may be a transient
    // failure and should not stick for the whole cache window.
    if (settled.every((result) => result.status === 'fulfilled')) {
      catalogStore(cacheKey, grouped);
    }
    return grouped;
  },

  /**
   * Artist page: { id, name, description, artwork, subscribers,
   * topTracks, albums, singles }. Throws YtmUnavailableError when the
   * provider is disabled/unavailable (an empty page would be a lie).
   */
  async getArtistPage(artistId) {
    if (!String(artistId ?? '').trim()) throw new Error('Artist id is required');
    const { available, mode, reason } = ytmAvailability();
    if (!available) throw new YtmUnavailableError(reason);
    const cacheKey = `artist|${artistId}`;
    const cached = catalogCached(cacheKey);
    if (cached) return cached;
    try {
      const yt = await withTimeout(getInnertube(mode), 20000, 'YouTube Music connection');
      const result = await withTimeout(
        yt.music.getArtist(artistId), 20000, 'YouTube Music artist lookup');
      const page = parseArtistPage(result, artistId);
      // The Top songs shelf is often just 5 tracks; top it up from the
      // full songs list when it is sparse. Best-effort only.
      if (page.topTracks.length < 5 && typeof result?.getAllSongs === 'function') {
        try {
          const shelf = await withTimeout(result.getAllSongs(), 20000, 'YouTube Music artist songs');
          const extra = tracksFromItems(shelf?.contents ?? shelf, {
            artist: page.name,
            artwork: page.artwork,
          });
          page.topTracks = dedupeById([...page.topTracks, ...extra]).slice(0, 20);
        } catch (err) {
          console.info(`[Beatnova/YTM] artist top songs top-up failed — ${err?.message ?? err}`);
        }
      }
      return catalogStore(cacheKey, page);
    } catch (err) {
      throw new Error(classifyYtmError(err));
    }
  },

  /**
   * Album page: { id, title, artist, artwork, year, tracks } with
   * playable Beatnova tracks. Same guard behavior as getArtistPage.
   */
  async getAlbumPage(albumId) {
    if (!String(albumId ?? '').trim()) throw new Error('Album id is required');
    const { available, mode, reason } = ytmAvailability();
    if (!available) throw new YtmUnavailableError(reason);
    const cacheKey = `album|${albumId}`;
    const cached = catalogCached(cacheKey);
    if (cached) return cached;
    try {
      const yt = await withTimeout(getInnertube(mode), 20000, 'YouTube Music connection');
      const result = await withTimeout(
        yt.music.getAlbum(albumId), 20000, 'YouTube Music album lookup');
      return catalogStore(cacheKey, parseAlbumPage(result, albumId));
    } catch (err) {
      throw new Error(classifyYtmError(err));
    }
  },

  /**
   * Trending/explore sections: [{ title, tracks }]. Tries the real
   * Explore page first; if it yields no playable sections (it is
   * often albums/playlists only, or region-gated), falls back to
   * curated searches. Disabled -> []; total failure throws classified.
   */
  async getTrending() {
    const { available, mode, reason } = ytmAvailability();
    if (!available) throw new YtmUnavailableError(reason);
    const cached = catalogCached('trending');
    if (cached) return cached;
    let exploreError = null;
    try {
      const yt = await withTimeout(getInnertube(mode), 20000, 'YouTube Music connection');
      const result = await withTimeout(yt.music.getExplore(), 20000, 'YouTube Music explore');
      const sections = parseExploreSections(result);
      if (sections.length) return catalogStore('trending', sections);
    } catch (err) {
      exploreError = err;
      console.info(`[Beatnova/YTM] explore failed — ${err?.message ?? err} (falling back to curated searches)`);
    }
    const seeds = [
      ['Moroccan music trending', 'Moroccan trending'],
      ['Arabic hits', 'Arabic hits'],
      ['global top hits', 'Global top hits'],
      ['hip hop trending', 'Hip hop trending'],
    ];
    const results = await Promise.allSettled(
      seeds.map(([seed]) => this.search(seed, { limit: 12 })),
    );
    const sections = results
      .map((result, index) => ({
        title: seeds[index][1],
        tracks: result.status === 'fulfilled' ? result.value : [],
      }))
      .filter((section) => section.tracks.length);
    if (sections.length) return catalogStore('trending', sections);
    const fallbackError = results.find((result) => result.status === 'rejected')?.reason;
    throw new Error(classifyYtmError(
      exploreError ?? fallbackError ?? new Error('YouTube Music returned no trending sections'),
    ));
  },

  /**
   * Plain lyrics text for a video id (raw or ytmusic:-prefixed), or
   * null when YouTube Music has none.
   */
  async getLyricsText(videoId) {
    const id = String(videoId ?? '').replace(/^ytmusic:/, '').trim();
    if (!id) return null;
    const { available, mode, reason } = ytmAvailability();
    if (!available) throw new YtmUnavailableError(reason);
    const cacheKey = `lyrics|${id}`;
    const cached = catalogCached(cacheKey);
    if (cached !== undefined) return cached;
    try {
      const yt = await withTimeout(getInnertube(mode), 20000, 'YouTube Music connection');
      const result = await withTimeout(
        yt.music.getLyrics(id), 20000, 'YouTube Music lyrics lookup');
      return catalogStore(cacheKey, parseLyricsText(result));
    } catch (err) {
      throw new Error(classifyYtmError(err));
    }
  },

  // Set by getStreamUrl: { client, itag, muxed } of the winning client,
  // so scripts/ytm-live.mjs (and curious users) can see which path played.
  lastResolution: null,

  async getStreamUrl(track, { forceRefresh = false } = {}) {
    const videoId = String(track.id).replace(/^ytmusic:/, '');
    const cached = streamCache.get(videoId);
    if (!forceRefresh && cached && Date.now() - cached.at < STREAM_CACHE_MS) {
      this.lastResolution = cached.resolution ?? null;
      return cached.url;
    }
    const { available, mode, reason } = ytmAvailability();
    if (!available) throw new YtmUnavailableError(reason);
    const fetchImpl = await makeFetch(mode);
    const probe = (url) => probeStreamUrl(url, { fetchImpl, mode });

    const buildCandidates = (visitorData) => [
      // Tokenless, n-signature-free clients first (Metrolist order).
      ...Object.keys(DIRECT_CLIENTS).map((client) => ({
        client,
        resolve: async () => {
          const { url, init } = buildPlayerRequest(client, videoId, visitorData);
          const res = await withTimeout(fetchImpl(url, init), 20000, `${client} player request`);
          if (!res.ok) throw new Error(`${client} player HTTP ${res.status}`);
          return pickDirectAudioFormat(await res.json());
        },
      })),
      // Music client + decipher (Node-proven; browser decipher can throw
      // inside YouTube's player script, hence not first anymore).
      {
        client: 'WEB_REMIX',
        resolve: async () => {
          const yt = await withTimeout(
            getInnertube(mode, { visitorData }), 20000, 'YouTube Music connection');
          const info = await withTimeout(yt.music.getInfo(videoId), 20000, 'YouTube Music track lookup');
          assertPlayable(info);
          const format = info.chooseFormat({ type: 'audio', quality: 'best' });
          try {
            return { url: await format.decipher(yt.session.player), itag: format.itag ?? null };
          } catch (err) {
            if (format.url) return { url: format.url, itag: format.itag ?? null };
            throw err;
          }
        },
      },
      // Remaining youtubei.js clients; ANDROID_VR last (PO-token CDN 403s
      // are caught by the probe and fall through).
      ...['IOS', 'ANDROID', 'ANDROID_VR'].map((client) => ({
        client,
        resolve: async () => {
          const yt = await withTimeout(
            getInnertube(mode, { visitorData }), 20000, 'YouTube Music connection');
          const info = await withTimeout(
            yt.getBasicInfo(videoId, { client }), 20000, `YouTube Music track lookup (${client})`);
          assertPlayable(info);
          const format = info.chooseFormat({ type: 'audio', quality: 'best' });
          if (format.url && !format.signature_cipher && !format.cipher) {
            return { url: format.url, itag: format.itag ?? null };
          }
          try {
            return { url: await format.decipher(yt.session.player), itag: format.itag ?? null };
          } catch (err) {
            if (format.url) return { url: format.url, itag: format.itag ?? null };
            throw err;
          }
        },
      })),
    ];

    let visitorData = null;
    try {
      visitorData = await ensureVisitorData(fetchImpl);
    } catch (err) {
      diagnostics.record('visitor-session', false, String(err?.message ?? err));
      console.info(`[Beatnova/YTM] visitor session: failed — ${err?.message ?? err} (continuing without)`);
    }

    for (let round = 0; round < 2; round++) {
      try {
        const result = await resolveStreamCandidates(buildCandidates(visitorData), probe);
        const resolution = { client: result.client, itag: result.itag ?? null, muxed: !!result.muxed };
        streamCache.set(videoId, { at: Date.now(), url: result.url, resolution });
        this.lastResolution = resolution;
        return result.url;
      } catch (err) {
        streamCache.delete(videoId);
        // Bad-session bucket: LOGIN_REQUIRED or CDN-refused URLs. Replace
        // the visitor session once and retry the whole chain (a cached bad
        // visitorData otherwise breaks playback permanently). Definitive
        // UNPLAYABLE/ERROR answers don't get a second round.
        const sessionProblem = err.loginRequired || err.probeRefused;
        if (round === 0 && sessionProblem && !err.definitive) {
          console.info('[Beatnova/YTM] session refused — refreshing visitorData and retrying once');
          try {
            visitorData = await ensureVisitorData(fetchImpl, { refresh: true });
            await getInnertube(mode, { fresh: true, visitorData }).catch(() => null);
            continue;
          } catch (refreshErr) {
            console.info(`[Beatnova/YTM] visitor refresh failed — ${refreshErr?.message ?? refreshErr}`);
          }
        }
        throw new Error(classifyYtmError(err));
      }
    }
    throw new Error(classifyYtmError(new Error('stream resolution exhausted')));
  },
};
