// Internet Archive audio provider.
//
// The Advanced Search and metadata endpoints are public and do not require an
// API key. Files are resolved lazily so a search only downloads catalog data.
// Items remain linked to their archive page and keep the source's licensing and
// attribution visible to the user.

const SEARCH_ENDPOINT = 'https://archive.org/advancedsearch.php';
const METADATA_ENDPOINT = 'https://archive.org/metadata';

function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

export function parseInternetArchiveResults(json) {
  const docs = Array.isArray(json?.response?.docs) ? json.response.docs : [];
  return docs
    .filter((item) => item && text(item.identifier))
    .map((item) => {
      const identifier = text(item.identifier);
      const creator = Array.isArray(item.creator) ? item.creator[0] : item.creator;
      const collection = Array.isArray(item.collection) ? item.collection[0] : item.collection;
      return {
        id: `archive:${identifier}`,
        provider: 'archive',
        title: text(item.title, identifier),
        artist: text(creator, 'Internet Archive'),
        album: text(collection, 'Internet Archive'),
        artwork: null,
        durationMs: null,
        streamUrl: null,
        isPreview: false,
        sourceUrl: `https://archive.org/details/${encodeURIComponent(identifier)}`,
        archiveIdentifier: identifier,
      };
    });
}

export function selectArchiveAudioFile(metadata) {
  const files = Array.isArray(metadata?.files) ? metadata.files : [];
  return files
    .filter((file) => file && typeof file.name === 'string')
    .filter((file) => /\b(?:mp3|ogg|flac|wav|m4a)\b/i.test(String(file.format ?? file.name)))
    .sort((a, b) => Number(a.size ?? Number.MAX_SAFE_INTEGER) - Number(b.size ?? Number.MAX_SAFE_INTEGER))[0] ?? null;
}

export const archiveProvider = {
  id: 'archive',
  name: 'Internet Archive',
  description: 'Search public audio in the Internet Archive.',
  isPreviewProvider: false,

  async search(query, { limit = 30, signal } = {}) {
    const params = new URLSearchParams({
      q: `mediatype:audio AND (title:(${query}) OR creator:(${query}))`,
      fl: 'identifier,title,creator,collection',
      rows: String(limit),
      output: 'json',
    });
    const res = await fetch(`${SEARCH_ENDPOINT}?${params}`, { signal });
    if (!res.ok) throw new Error(`Internet Archive search failed (${res.status})`);
    return parseInternetArchiveResults(await res.json());
  },

  async homeSection(seed, { limit = 18, signal } = {}) {
    return this.search(seed, { limit, signal });
  },

  async getStreamUrl(track) {
    if (track.streamUrl) return track.streamUrl;
    const identifier = track.archiveIdentifier ?? track.id?.replace(/^archive:/, '');
    if (!identifier) return null;
    const res = await fetch(`${METADATA_ENDPOINT}/${encodeURIComponent(identifier)}`);
    if (!res.ok) throw new Error(`Internet Archive metadata failed (${res.status})`);
    const file = selectArchiveAudioFile(await res.json());
    return file ? `https://archive.org/download/${encodeURIComponent(identifier)}/${file.name.split('/').map(encodeURIComponent).join('/')}` : null;
  },
};
