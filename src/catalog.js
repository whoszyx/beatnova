// Catalog: one place the UI asks for music.
//
// Full songs only. Everything — search, home shelves, charts, genres,
// artist/album pages, recommendations — comes from YouTube Music, and
// every track returned plays in full. There is no preview provider and
// no 30-second fallback: if YouTube Music cannot answer, callers get an
// honest error (the UI shows it with a Try again button) instead of a
// clip dressed up as a song. Tracks saved by older versions from the
// removed preview catalog are bridged by title+artist lookup on play.

import { youtubeMusicProvider } from './providers/youtube-music.js';
import { diagnostics } from './diagnostics.js';

const mix = (id, title, artists) => ({ id, title, artists });
const query = (id, title, q) => ({ id, title, query: q });

// Genres: home shelves and the Explore tiles. Artist mixes interleave
// full songs per artist; the rest are YouTube Music searches.
export const GENRES = Object.freeze([
  mix('moroccan', 'Moroccan', ['Saad Lamjarred', 'ElGrande Toto', 'Dystinct', 'Manal', 'Hatim Ammor', 'Inkonnu']),
  mix('rai', 'Raï', ['Khaled', 'Cheb Mami', 'Soolking', 'Cheb Bilal', 'Faudel', 'Cheb Hasni']),
  mix('arabic', 'Arabic', ['Amr Diab', 'Nancy Ajram', 'Elissa', 'Sherine', 'Cairokee', 'Wegz']),
  query('pop', 'Pop', 'pop hits'),
  query('hiphop', 'Hip-hop', 'hip hop hits'),
  query('frenchrap', 'French rap', 'rap français'),
  mix('afrobeats', 'Afrobeats', ['Burna Boy', 'Wizkid', 'Rema', 'Tems', 'Ayra Starr', 'Asake']),
  query('rnb', 'R&B and soul', 'r&b soul hits'),
  mix('chill', 'Chill', ['Nujabes', 'Kupla', 'idealism', 'jinsang', 'Tomppabeats', 'potsu']),
  query('electronic', 'Electronic', 'electronic dance hits'),
  query('dance', 'Dance', 'dance hits'),
  query('rock', 'Rock', 'rock hits'),
  query('alternative', 'Alternative', 'alternative hits'),
  query('latin', 'Latin', 'latin hits'),
  query('country', 'Country', 'country hits'),
  query('jazz', 'Jazz', 'jazz classics'),
  query('classical', 'Classical', 'classical music'),
  query('soundtrack', 'Soundtracks', 'movie soundtracks'),
]);
export const DEFAULT_SHELVES = Object.freeze(['moroccan', 'pop', 'hiphop', 'chill', 'afrobeats']);
export const getGenre = (id) => GENRES.find((g) => g.id === id) ?? null;

export const COUNTRIES = Object.freeze({
  us: 'United States', gb: 'United Kingdom', fr: 'France', es: 'Spain', de: 'Germany', it: 'Italy',
  nl: 'Netherlands', be: 'Belgium', ca: 'Canada', br: 'Brazil', mx: 'Mexico', eg: 'Egypt',
  sa: 'Saudi Arabia', ae: 'United Arab Emirates', tr: 'Türkiye', jp: 'Japan', au: 'Australia',
  ma: 'Morocco', dz: 'Algeria', tn: 'Tunisia',
});

/** Take one from each list in turn, so a mix is not six songs per artist. */
export function interleave(lists) {
  const out = [];
  const seen = new Set();
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i += 1) {
    for (const list of lists) {
      const track = list[i];
      if (track && !seen.has(track.id)) { seen.add(track.id); out.push(track); }
    }
  }
  return out;
}

const words = (s) => String(s ?? '')
  .toLowerCase()
  .normalize('NFD').replace(/\p{M}/gu, '')
  .replace(/[’'`]/g, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim();
const baseTitle = (s) => words(String(s ?? '')
  .replace(/[([](feat|ft|with|from)\b[^)\]]*[)\]]/gi, '')
  .replace(/\s(feat|ft)\.?\s.*$/i, ''));
// "A x B" is a collaboration, but "X Ambassadors" is a name.
const mainArtist = (s) => words(String(s ?? '').split(/,|&|\bfeat\b|\bft\b|\sx\s/i)[0]) || words(s);

/** Pick the candidate that is the same song by the same artist, or null. */
export function matchFull(track, candidates) {
  const title = baseTitle(track.title);
  const artist = mainArtist(track.artist);
  if (!title || !artist) return null;
  return (candidates ?? []).find((c) => {
    if (c.isPreview || baseTitle(c.title) !== title) return false;
    const other = words(c.artist);
    return other.includes(artist) || artist.includes(mainArtist(c.artist));
  }) ?? null;
}

const LOOKUP_LIMIT_MS = 25000;
const REST_MS = 30 * 1000;

export function createCatalog({ ytm = youtubeMusicProvider, now = Date.now, limitMs = LOOKUP_LIMIT_MS } = {}) {
  const legacyMatches = new Map();
  const fullAvailable = () => ytm.availability().available;

  // After a YouTube failure, rest briefly so a home page full of shelves
  // does not fire a dozen doomed requests at once. Unlike the old
  // preview fallback, resting never substitutes other content: calls
  // fail fast with the same honest error until the rest expires, and an
  // explicit retry (force) always goes through.
  let restUntil = 0;
  let lastError = null;
  const reachable = () => fullAvailable() && now() >= restUntil;
  const askYtm = async (request, { force = false } = {}) => {
    if (!fullAvailable()) throw new Error(ytm.availability().reason);
    if (!force && now() < restUntil) throw lastError ?? new Error('YouTube Music is not answering right now. Try again.');
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('YouTube Music is not answering right now. Try again.')), limitMs);
    });
    try {
      const result = await Promise.race([request(), limit]);
      restUntil = 0;
      lastError = null;
      return result;
    } catch (err) {
      restUntil = now() + REST_MS;
      lastError = err instanceof Error ? err : new Error(String(err));
      diagnostics.record('catalog', false, lastError.message);
      throw lastError;
    } finally {
      clearTimeout(timer);
    }
  };

  const api = {
    fullAvailable,
    fullReachable: () => reachable(),
    ytmStatus: () => ytm.availability(),

    /** Full songs only. Throws honestly when YouTube Music cannot answer. */
    async songs(queryText, { limit = 20, force = false } = {}) {
      const tracks = await askYtm(() => ytm.search(queryText, { limit }), { force });
      return tracks.filter((t) => !t.isPreview);
    },

    async search(queryText, { force = false } = {}) {
      const found = await askYtm(() => ytm.searchGrouped(queryText), { force });
      return {
        songs: (found.songs ?? []).filter((t) => !t.isPreview),
        artists: found.artists ?? [],
        albums: found.albums ?? [],
      };
    },

    async genre(id, { limit = 30 } = {}) {
      const genre = getGenre(id);
      if (!genre) throw new Error('That genre does not exist.');
      if (genre.query) {
        const tracks = await api.songs(genre.query, { limit });
        if (!tracks.length) throw new Error('Could not load this genre. Check your connection and try again.');
        return tracks;
      }
      const lists = await Promise.all(genre.artists.map((name) => api.songs(name, { limit: 6 }).catch(() => [])));
      const tracks = interleave(lists).slice(0, limit);
      if (!tracks.length) throw new Error('Could not load this mix. Check your connection and try again.');
      return tracks;
    },

    /** Top songs: YouTube Music explore/trending, country search as backup. */
    async chart(country = 'us', { limit = 50 } = {}) {
      const sections = await askYtm(() => ytm.getTrending()).catch(() => []);
      const fromExplore = interleave(sections.map((s) => (s.tracks ?? []).filter((t) => !t.isPreview))).slice(0, limit);
      if (fromExplore.length >= 10) return fromExplore;
      const name = COUNTRIES[country] ?? 'global';
      const tracks = await api.songs(`top songs ${name}`, { limit, force: true });
      const merged = interleave([fromExplore, tracks]).slice(0, limit);
      if (!merged.length) throw new Error('Could not load the chart. Check your connection and try again.');
      return merged;
    },

    async videos() {
      const sections = await askYtm(() => ytm.getTrending());
      return sections
        .map((s) => ({ ...s, tracks: (s.tracks ?? []).filter((t) => !t.isPreview) }))
        .filter((s) => s.tracks.length);
    },

    artist(id) {
      if (/^itunes-(artist|album):/.test(String(id ?? ''))) {
        return Promise.reject(new Error('That artist was saved from the old preview catalog. Search the artist name to open the full page.'));
      }
      return askYtm(() => ytm.getArtistPage(id));
    },
    album(id) {
      if (/^itunes-(artist|album):/.test(String(id ?? ''))) {
        return Promise.reject(new Error('That album was saved from the old preview catalog. Search the album name to open the full page.'));
      }
      return askYtm(() => ytm.getAlbumPage(id));
    },

    /**
     * Bridge for tracks saved by older versions (preview catalog ids):
     * find the same recording on YouTube Music so it plays in full.
     * Returns the track itself when it is already a full track.
     */
    async findFull(track) {
      if (!track) return null;
      if (track.provider === 'ytmusic' || String(track.id).startsWith('ytmusic:')) return track;
      if (track.full) return track.full;
      if (legacyMatches.has(track.id)) return legacyMatches.get(track.id);
      const candidates = await askYtm(
        () => ytm.search(`${track.title} ${mainArtist(track.artist)}`, { limit: 8 }),
        { force: true },
      );
      const match = matchFull(track, candidates);
      legacyMatches.set(track.id, match);
      return match;
    },

    async streamUrl(track, options) {
      const full = track.provider === 'ytmusic' || String(track.id).startsWith('ytmusic:')
        ? track
        : await api.findFull(track);
      if (!full) {
        throw new Error(`Could not find the full version of “${track.title}” on YouTube Music.`);
      }
      return ytm.getStreamUrl(full, options);
    },

    /** What to play when the queue runs out: more from the same artist. */
    async similar(track, excludeIds = new Set()) {
      const fresh = (tracks) => tracks.filter((t) => !excludeIds.has(t.id) && !t.isPreview);
      let tracks = [];
      if (track.artistId && !String(track.artistId).startsWith('itunes')) {
        tracks = fresh(await api.artist(track.artistId).then((p) => p.topTracks).catch(() => []));
      }
      if (tracks.length < 3) tracks = fresh(await api.songs(mainArtist(track.artist)).catch(() => []));
      if (tracks.length < 3) tracks = fresh(await api.chart('us').catch(() => []));
      return tracks.slice(0, 10);
    },

    async lyricsText(track) {
      const id = track.provider === 'ytmusic' ? track.id : track.full?.id ?? null;
      return id && fullAvailable() ? ytm.getLyricsText(id).catch(() => null) : null;
    },
  };
  return api;
}
