// Full tracks only. Each provider implements the interface in docs/providers.md.

import { youtubeMusicProvider } from './youtube-music.js';
import { audiusProvider } from './audius.js';
import { archiveProvider } from './archive.js';

export const providers = [youtubeMusicProvider, audiusProvider, archiveProvider];

export function getProvider(id) {
  return providers.find((p) => p.id === id) ?? null;
}

/** Dedupe full tracks by id, order preserved. Pure + exported for tests. */
export function mergeTracks(tracks) {
  const seen = new Set();
  return tracks.filter((t) => {
    if (t.isPreview || seen.has(t.id)) return false;
    seen.add(t.id);
    return true;
  });
}

/** Search every provider; one failing provider never sinks the others. */
export async function searchAll(query, { signal, _providers = providers } = {}) {
  const settled = await Promise.allSettled(
    _providers.map((p) => p.search(query, { signal })),
  );
  const tracks = [];
  const errors = [];
  settled.forEach((result, i) => {
    if (result.status === 'fulfilled') tracks.push(...result.value);
    else if (result.reason?.name !== 'AbortError') {
      errors.push({ provider: _providers[i].id, message: String(result.reason?.message ?? result.reason) });
    }
  });
  return { tracks: mergeTracks(tracks), errors };
}
