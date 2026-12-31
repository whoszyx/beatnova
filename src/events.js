// Listening events: what this profile actually did, on this device only.
//
// Local-first by design: events live in localStorage under the profile,
// never leave the device, and exist for one reason — home
// recommendations that reflect real listening instead of guesses.
// Settings > Your data can export or clear them at any time.
//
// Pure/testable; storage and clock are injected.

export const MAX_EVENTS = 2000;
export const EVENTS_FORMAT = 'beatnova-listening-data';
export const eventsKey = (profileId) => `beatnova.events.${profileId}`;

export const EVENT_TYPES = Object.freeze([
  'play_started', 'play_completed', 'skip', 'like', 'unlike',
  'search', 'playlist_add', 'artist_view',
]);

const DAY_MS = 24 * 60 * 60 * 1000;

// The playable minimum of a track: enough to show a card and press play,
// nothing that expires or bloats storage (no stream URLs, no full match).
function trackSnapshot(track) {
  if (!track?.id || track.provider === 'local') return null;
  const snapshot = {
    id: track.id,
    title: String(track.title ?? 'Unknown title'),
    artist: String(track.artist ?? ''),
    artistId: track.artistId ?? null,
    album: track.album ?? null,
    albumId: track.albumId ?? null,
    artwork: track.artwork ?? null,
    durationMs: track.durationMs ?? null,
    provider: track.provider ?? null,
    isPreview: false,
  };
  if (track.genre) snapshot.genre = String(track.genre);
  return snapshot;
}

function sanitizeEvent(input, now) {
  if (!input || !EVENT_TYPES.includes(input.type)) return null;
  const at = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : now;
  const event = { type: input.type, at };
  const track = trackSnapshot(input.track);
  if (track) event.track = track;
  if (typeof input.listenedMs === 'number' && Number.isFinite(input.listenedMs) && input.listenedMs >= 0) {
    event.listenedMs = Math.round(input.listenedMs);
  }
  if (input.query) event.query = String(input.query).trim().slice(0, 120);
  if (input.playlistId) event.playlistId = String(input.playlistId);
  if (input.playlistName) event.playlistName = String(input.playlistName).slice(0, 80);
  if (input.artistId) event.artistId = String(input.artistId);
  if (input.artistName) event.artistName = String(input.artistName).slice(0, 80);
  // A play/like/skip with no track, or a search with no query, says nothing.
  if (['play_started', 'play_completed', 'skip', 'like', 'unlike', 'playlist_add'].includes(event.type) && !track) return null;
  if (event.type === 'search' && !event.query) return null;
  if (event.type === 'artist_view' && !event.artistId && !event.artistName) return null;
  return event;
}

export class EventLog {
  constructor(storage, key, { now = Date.now, max = MAX_EVENTS } = {}) {
    this.storage = storage;
    this.key = key;
    this.now = now;
    this.max = max;
    this.events = [];
    try {
      const data = JSON.parse(storage?.getItem(key) ?? 'null');
      const list = Array.isArray(data) ? data : data?.events;
      this.events = (Array.isArray(list) ? list : [])
        .map((e) => sanitizeEvent(e, this.now()))
        .filter(Boolean)
        .slice(-this.max);
    } catch { /* corrupt storage: start empty, never brick the app */ }
  }

  get count() {
    return this.events.length;
  }

  /** Record one event. Returns the stored event, or null if unusable. */
  record(type, data = {}) {
    const event = sanitizeEvent({ ...data, type, at: data.at ?? this.now() }, this.now());
    if (!event) return null;
    this.events.push(event);
    if (this.events.length > this.max) this.events = this.events.slice(-this.max);
    this.save();
    return event;
  }

  save() {
    try {
      this.storage?.setItem(this.key, JSON.stringify({ format: EVENTS_FORMAT, version: 1, events: this.events }));
    } catch { /* storage full/blocked: keep running in-memory */ }
  }

  clear() {
    this.events = [];
    try { this.storage?.removeItem(this.key); } catch { /* already gone */ }
  }

  exportJSON() {
    return JSON.stringify({
      format: EVENTS_FORMAT,
      version: 1,
      exportedAt: new Date(this.now()).toISOString(),
      note: 'Listening data recorded on this device only. It was never sent anywhere.',
      events: this.events,
    }, null, 2);
  }
}

// ---- recommendations: pure ranking over the event log ----

const WEIGHTS = { play_completed: 3, like: 4, playlist_add: 2, play_started: 1, skip: -2, unlike: -4 };

function listenedRatio(event) {
  const total = event.track?.durationMs;
  if (!total || typeof event.listenedMs !== 'number') return 0;
  return Math.min(1, event.listenedMs / total);
}

/**
 * Everything Home needs, from events alone. Cold start (no events, or
 * nothing played yet) returns hasData false and empty lists, so Home
 * shows its normal shelves and never fakes personalization.
 */
export function summarize(events, { now = Date.now(), weekMs = 7 * DAY_MS, limit = 14 } = {}) {
  const list = (Array.isArray(events) ? events : []).filter((e) => e && EVENT_TYPES.includes(e.type));
  const empty = {
    hasData: false, continueListening: [], topTracks: [], topArtists: [],
    becauseArtist: null, recentAlbums: [], recentPlaylists: [],
  };
  const plays = list.filter((e) => e.track && e.type.startsWith('play_'));
  if (!plays.length) return empty;

  // Continue listening: latest state per track, newest first, where the
  // song was started but not finished (or barely heard).
  const latestByTrack = new Map();
  for (const event of list) {
    if (event.track && ['play_started', 'play_completed', 'skip'].includes(event.type)) {
      latestByTrack.set(event.track.id, event);
    }
  }
  const unfinished = [...latestByTrack.values()]
    .filter((e) => e.type !== 'play_completed' && listenedRatio(e) < 0.9)
    .sort((a, b) => b.at - a.at);
  const seenContinue = new Set();
  const continueListening = [];
  for (const event of [...unfinished, ...[...plays].reverse()]) {
    if (seenContinue.has(event.track.id)) continue;
    seenContinue.add(event.track.id);
    continueListening.push(event.track);
    if (continueListening.length >= limit) break;
  }

  // Top tracks / artists this week: completions and likes count most,
  // skips and unlikes count against. Older listening still feeds the
  // "because you listened" seed when this week is quiet.
  const score = (since) => {
    const tracks = new Map();
    const artists = new Map();
    for (const event of list) {
      if (!event.track || event.at < since) continue;
      const weight = (WEIGHTS[event.type] ?? 0) + (event.type === 'play_started' ? listenedRatio(event) : 0);
      if (!weight) continue;
      const t = tracks.get(event.track.id) ?? { track: event.track, points: 0, lastAt: 0 };
      t.points += weight;
      t.lastAt = Math.max(t.lastAt, event.at);
      t.track = event.track;
      tracks.set(event.track.id, t);
      if (event.track.artist) {
        const a = artists.get(event.track.artist) ?? {
          name: event.track.artist, artistId: event.track.artistId ?? null,
          artwork: event.track.artwork ?? null, points: 0, lastAt: 0,
        };
        a.points += weight;
        a.lastAt = Math.max(a.lastAt, event.at);
        if (!a.artistId && event.track.artistId) a.artistId = event.track.artistId;
        if (!a.artwork && event.track.artwork) a.artwork = event.track.artwork;
        artists.set(event.track.artist, a);
      }
    }
    const ranked = (map) => [...map.values()]
      .filter((e) => e.points > 0)
      .sort((a, b) => b.points - a.points || b.lastAt - a.lastAt);
    return { tracks: ranked(tracks), artists: ranked(artists) };
  };

  const week = score(now - weekMs);
  const allTime = week.artists.length ? week : score(0);
  const topTracks = week.tracks.slice(0, limit).map((e) => e.track);
  const topArtists = week.artists.slice(0, 10)
    .map(({ name, artistId, artwork }) => ({ id: artistId, name, artwork, subscribers: null }));
  const becauseArtist = allTime.artists[0]?.name ?? null;

  // Jump back in: albums and playlists touched most recently.
  const albums = new Map();
  const playlists = new Map();
  for (const event of list) {
    if (event.track?.albumId && event.type.startsWith('play_')) {
      albums.set(event.track.albumId, {
        id: event.track.albumId, name: event.track.album || 'Unknown album',
        artist: event.track.artist, artwork: event.track.artwork, at: event.at,
      });
    }
    if (event.type === 'playlist_add' && event.playlistId) {
      playlists.set(event.playlistId, { id: event.playlistId, name: event.playlistName || 'Playlist', at: event.at });
    }
  }
  const recentAlbums = [...albums.values()].sort((a, b) => b.at - a.at).slice(0, 10)
    .map(({ at, ...album }) => album);
  const recentPlaylists = [...playlists.values()].sort((a, b) => b.at - a.at).slice(0, 6)
    .map(({ at, ...playlist }) => playlist);

  return {
    hasData: true, continueListening, topTracks, topArtists,
    becauseArtist, recentAlbums, recentPlaylists,
  };
}
