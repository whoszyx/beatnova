// Discord Rich Presence (desktop only): shows "Listening to Beatnova"
// on the user's Discord profile while a song plays, like Spotify's
// card — title, artist, cover and a progress bar Discord draws from
// the timestamps we send. The Rust side (src-tauri/src/rpc.rs) talks
// to the Discord desktop app over its local IPC pipe; if Discord is
// closed everything here is a silent no-op and playback never waits
// on it. Fire-and-forget end to end (v0.6.5): the invoke is never
// awaited in the play path, and the Rust commands only enqueue into
// a coalescing queue — pipe IO happens on a background thread with
// timeouts, so a hung Discord can never freeze the window.

import { diagnostics } from './diagnostics.js';

export const RPC_BUTTON = Object.freeze({
  label: 'Get Beatnova',
  url: 'https://github.com/whoszyx/beatnova/releases',
});

// Discord caps details/state/asset text at 128 characters.
const trunc = (value, max = 128) => {
  const text = String(value ?? '').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * Build the activity payload for one moment of playback, or null when
 * there is nothing to show (no track). Pure: `now` is epoch ms.
 * Playing sends start/end timestamps so Discord renders progress;
 * paused sends none, so the bar cannot keep moving on its own.
 */
export function buildActivity({ track, playing, position = 0, duration = 0, now = Date.now() } = {}) {
  if (!track?.title) return null;
  const pos = Math.max(0, Number(position) || 0);
  const dur = Math.max(0, Number(duration) || (track.durationMs ?? 0) / 1000 || 0);
  const activity = {
    type: 2, // Listening
    details: trunc(track.title),
    state: trunc(playing ? track.artist : `${track.artist || 'Beatnova'} · Paused`),
    assets: {
      // Cover art URL when we have one; otherwise the "beatnova" art
      // asset uploaded in the Discord developer portal (docs/desktop.md).
      large_image: /^https:\/\//.test(track.artwork ?? '') ? track.artwork : 'beatnova',
      large_text: trunc(track.album || 'Beatnova'),
      small_text: playing ? 'Playing' : 'Paused',
    },
    buttons: [{ ...RPC_BUTTON }],
    instance: false,
  };
  if (playing && dur > 0) {
    const start = Math.round(now / 1000 - pos);
    activity.timestamps = { start, end: start + Math.round(dur) };
  }
  return activity;
}

/**
 * Throttled sender. `send(activityOrNull)` does the actual invoke;
 * updates are capped at one per `intervalMs` (Discord rate-limits
 * presence), with a trailing send so the last state always lands.
 * `force` (seek, toggle off, track end) bypasses the cap.
 */
export function createRpcUpdater({ send, intervalMs = 2000, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
  let lastSentAt = -Infinity;
  let lastKey = null;
  let pending = null;
  let timer = null;

  const keyOf = (activity) => (activity ? JSON.stringify({ ...activity, timestamps: undefined }) : 'null');

  function flush(activity) {
    lastSentAt = now();
    lastKey = keyOf(activity);
    pending = null;
    try { send(activity); } catch { /* presence must never break playback */ }
  }

  // Returns what happened ('sent' | 'queued' | 'coalesced' |
  // 'deduped') so tests/diagnostics can see drops. Only the newest
  // pending update survives the throttle window — older ones are
  // coalesced away, never queued up behind a slow Discord.
  function update(activity, { force = false } = {}) {
    // Same song/state and timestamps already ticking on Discord's
    // side: nothing new to say unless forced (a seek moved them).
    if (!force && keyOf(activity) === lastKey && !pending) return 'deduped';
    const wait = intervalMs - (now() - lastSentAt);
    if (force || wait <= 0) {
      if (timer) { clearTimer(timer); timer = null; }
      flush(activity);
      return 'sent';
    }
    const coalesced = pending !== null;
    pending = activity;
    if (!timer) {
      timer = setTimer(() => { timer = null; if (pending) flush(pending); }, wait);
    }
    return coalesced ? 'coalesced' : 'queued';
  }

  return { update, clear: () => update(null, { force: true }) };
}

/**
 * Desktop sender: fire-and-forget. Deliberately NOT async and never
 * awaited anywhere — the play path must not wait on Discord, the
 * invoke, or even the dynamic import. Every failure is swallowed
 * (and noted in diagnostics); presence is optional decoration.
 */
export function invokeRpc(activity) {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return;
  diagnostics.record('rpc:enqueue', true, activity ? `set ${activity.details ?? ''}` : 'clear');
  import('@tauri-apps/api/core')
    .then(({ invoke }) => (activity ? invoke('rpc_set', { activity }) : invoke('rpc_clear')))
    .catch((err) => {
      // Discord closed / not installed / pipe busy: presence is optional.
      diagnostics.record('rpc:invoke', false, String(err?.message ?? err));
    });
}
