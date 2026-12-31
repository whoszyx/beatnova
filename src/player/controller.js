// Playback controller: audio element + queue + everything around a song
// (full-version lookup, retries, fades, sleep timer, media keys).
// No DOM rendering here; the UI listens through `hooks`.

import { PlaybackGuard, isAutoplayBlock } from './playback-guard.js';
import { diagnostics } from '../diagnostics.js';

/** Hard cap on stream resolution: loading must never spin forever. */
export const LOAD_TIMEOUT_MS = 20_000;
/** Hard cap on audio.play() settling once the stream URL is set. */
export const PLAY_TIMEOUT_MS = 15_000;

/** Race a promise against a deadline; rejects with a labelled error. */
export function withLoadTimeout(promise, ms, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out — check your connection and try again.`);
      err.timedOut = true;
      reject(err);
    }, ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Load generation guard: every new load/cancel invalidates older
 * in-flight resolves, so touching play/skip/seek during loading can
 * never let a stale resolve hijack the player or crash it.
 */
export class LoadGate {
  #current = 0;
  next() { this.#current += 1; return this.#current; }
  invalidate() { this.#current += 1; }
  isCurrent(token) { return token === this.#current; }
}

export function createPlayer({ audio, queue, catalog, getStore, getSettings, toast, hooks }) {
  const guard = new PlaybackGuard();
  const gate = new LoadGate();
  let loadedId = null; // track the audio element currently holds
  let loading = false;
  let retriedId = null;
  let gain = 1;
  let sleep = null; // null | 'track' | { until }
  let source = null; // { key, label } of what started the queue
  let extending = false;

  const isPlaying = () => !audio.paused && !audio.ended;

  function applyVolume() {
    audio.volume = Math.min(1, Math.max(0, getStore().volume * gain));
  }

  function setLoading(value) {
    loading = value;
    hooks.state();
  }

  async function resolve(track, forceRefresh) {
    // Full songs only: catalog.streamUrl resolves the YouTube Music
    // stream (bridging tracks saved by older versions by title+artist)
    // or throws. There is no preview to fall back to.
    const url = await catalog.streamUrl(track, { forceRefresh });
    if (!url) throw new Error('Could not open that song.');
    return { url };
  }

  /** Load the current queue entry and play it. */
  async function load({ forceRefresh = false } = {}) {
    const track = queue.current;
    if (!track) return;
    const token = gate.next();
    audio.pause();
    loadedId = null;
    loading = true;
    hooks.track();
    hooks.state();
    diagnostics.record('stream:resolve', true, `start ${track.title ?? track.id}`);
    let resolved;
    try {
      resolved = await withLoadTimeout(resolve(track, forceRefresh), LOAD_TIMEOUT_MS, 'Loading that song');
    } catch (err) {
      if (!gate.isCurrent(token)) return; // superseded: stay silent
      diagnostics.record(err?.timedOut ? 'stream:timeout' : 'stream:resolve', false, String(err?.message ?? err));
      fail(err?.message);
      return;
    }
    if (!gate.isCurrent(token)) return; // another song was picked meanwhile
    diagnostics.record('stream:resolve', true, `ok ${track.title ?? track.id}`);
    gain = getSettings().fade ? 0 : 1;
    applyVolume();
    audio.src = resolved.url;
    audio.defaultPlaybackRate = getSettings().speed;
    audio.playbackRate = getSettings().speed;
    loadedId = track.id;
    try {
      await withLoadTimeout(audio.play(), PLAY_TIMEOUT_MS, 'Starting playback');
      if (!gate.isCurrent(token)) return;
      guard.reset();
      getStore().addRecent(track);
      hooks.event?.('play_started', track);
      updateMediaSession();
      hooks.recent();
    } catch (err) {
      if (!gate.isCurrent(token)) return;
      if (err?.timedOut) {
        // Stream set but never started: stop the spinner, say so,
        // leave the track loaded so pressing play retries instantly.
        diagnostics.record('stream:timeout', false, String(err.message));
        toast('That song is taking too long to start. Press play to retry, or pick another song.');
      } else if (isAutoplayBlock(err)) {
        // Stream errors arrive on the audio 'error' event, handled below.
        toast('Your browser paused playback. Press play again.');
      }
    }
    if (gate.isCurrent(token)) { loading = false; hooks.track(); hooks.state(); }
  }

  function fail(message) {
    loading = false;
    const maySkip = guard.recordFailure();
    if (maySkip && queue.index < queue.length - 1) {
      toast('Could not play that song. Skipping to the next one.');
      next({ auto: true });
      return;
    }
    audio.pause();
    toast(message || 'Playback keeps failing. Check your connection or pick another song.');
    hooks.track();
    hooks.state();
  }

  // A song left behind unfinished is a skip; how far in matters, so the
  // listening log gets the position it was left at.
  function noteSkip() {
    const track = queue.current;
    if (track && loadedId === track.id) {
      hooks.event?.('skip', track, { listenedMs: Math.round(audio.currentTime * 1000) });
    }
  }

  function play(tracks, startAt = 0, from = null) {
    if (!tracks?.length) return;
    if (queue.current && tracks[startAt]?.id !== queue.current.id) noteSkip();
    guard.reset();
    source = from;
    queue.set(tracks, startAt);
    hooks.queue();
    load();
  }

  function toggle() {
    if (!queue.current) return;
    if (isPlaying()) { audio.pause(); return; }
    if (loading) {
      // Touching play during loading cancels the load instead of
      // being ignored: the pending resolve is invalidated, the
      // spinner stops, and the UI stays responsive no matter what
      // the network is doing.
      gate.invalidate();
      loading = false;
      audio.pause();
      diagnostics.record('stream:resolve', false, 'cancelled by listener during loading');
      hooks.track();
      hooks.state();
      return;
    }
    if (loadedId === queue.current.id && !audio.error) audio.play().catch(() => {});
    else { guard.reset(); load(); }
  }

  async function next({ auto = false } = {}) {
    if (auto && sleep === 'track') {
      setSleep(null);
      toast('Sleep timer finished. Good night.');
      hooks.state();
      return;
    }
    const last = queue.current;
    if (!auto) noteSkip();
    if (queue.next({ auto })) { hooks.queue(); load(); return; }
    if (getSettings().autoplay && last && !extending) {
      extending = true;
      const more = await catalog.similar(last, new Set(queue.items.map((t) => t.id))).catch(() => []);
      extending = false;
      if (queue.current !== last) return; // the listener chose something else
      if (more.length) {
        more.forEach((t) => queue.add(t));
        queue.next();
        hooks.queue();
        load();
        return;
      }
    }
    audio.pause();
    if (Number.isFinite(audio.duration)) audio.currentTime = 0;
    hooks.state();
  }

  function prev() {
    if (audio.currentTime > 3 || queue.index <= 0) { seek(0); return; }
    noteSkip();
    queue.prev();
    hooks.queue();
    load();
  }

  function jump(pos) {
    if (pos < 0 || pos >= queue.length) return;
    if (pos !== queue.index) noteSkip();
    guard.reset();
    queue.index = pos;
    hooks.queue();
    load();
  }

  function removeAt(pos) {
    const wasCurrent = pos === queue.index;
    queue.removeAt(pos);
    if (wasCurrent) {
      if (queue.current) load();
      else stop();
    }
    hooks.queue();
  }

  function stop() {
    gate.invalidate();
    loading = false;
    loadedId = null;
    source = null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    queue.clear();
    hooks.track();
    hooks.queue();
  }

  function duration() {
    if (loadedId && Number.isFinite(audio.duration) && audio.duration > 0) return audio.duration;
    const track = queue.current;
    if (!track) return 0;
    return (track.durationMs ?? 0) / 1000;
  }

  function seek(seconds) {
    if (!loadedId || !Number.isFinite(audio.duration)) return;
    audio.currentTime = Math.min(audio.duration, Math.max(0, seconds));
    hooks.time();
    hooks.seek?.();
  }

  function setVolume(value) {
    audio.muted = false;
    getStore().setVolume(value);
    applyVolume();
    hooks.volume();
  }

  function setSleep(value) {
    sleep = typeof value === 'number' ? { until: Date.now() + value * 60000 } : value;
    hooks.state();
  }

  // One slow tick covers fades and the sleep timer.
  setInterval(() => {
    if (sleep?.until && Date.now() >= sleep.until) {
      sleep = null;
      audio.pause();
      toast('Sleep timer finished. Good night.');
      hooks.state();
    }
    const fade = getSettings().fade;
    let wanted = 1;
    if (fade && isPlaying() && Number.isFinite(audio.duration)) {
      const span = Math.min(fade, audio.duration / 4);
      wanted = Math.min(1, audio.currentTime / span + 0.05, (audio.duration - audio.currentTime) / span);
    }
    if (Math.abs(wanted - gain) > 0.005) { gain = Math.max(0, wanted); applyVolume(); }
  }, 80);

  function updateMediaSession() {
    if (!('mediaSession' in navigator) || !queue.current) return;
    const track = queue.current;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || 'Beatnova',
      artwork: track.artwork ? [{ src: track.artwork }] : [],
    });
  }
  if ('mediaSession' in navigator) {
    const on = (action, handler) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* not supported here */ }
    };
    on('play', toggle);
    on('pause', () => audio.pause());
    on('nexttrack', () => next());
    on('previoustrack', prev);
    on('seekto', (e) => seek(e.seekTime));
  }

  audio.addEventListener('play', hooks.state);
  audio.addEventListener('playing', () => { if (loading) setLoading(false); });
  audio.addEventListener('pause', hooks.state);
  audio.addEventListener('timeupdate', hooks.time);
  audio.addEventListener('durationchange', hooks.time);
  audio.addEventListener('ended', () => {
    if (queue.current) {
      hooks.event?.('play_completed', queue.current, {
        listenedMs: Math.round((Number.isFinite(audio.duration) ? audio.duration : audio.currentTime) * 1000),
      });
    }
    next({ auto: true });
  });
  audio.addEventListener('error', () => {
    const track = queue.current;
    if (!track || !audio.getAttribute('src')) return;
    const usesFull = true; // every track is a full YouTube Music stream
    // Stream URLs expire: refetch once before giving up on the song.
    if (usesFull && retriedId !== track.id) {
      retriedId = track.id;
      load({ forceRefresh: true });
      return;
    }
    fail();
  });

  return {
    audio, queue, play, toggle, next, prev, jump, removeAt, stop, seek, duration, setVolume, setSleep, applyVolume,
    isPlaying,
    get loading() { return loading; },
    get sleep() { return sleep; },
    get source() { return source; },
    position: () => (loadedId ? audio.currentTime : 0),
    /** Line up songs without starting, so Play resumes where you left off. */
    prime(tracks, from) {
      if (!tracks.length) return;
      queue.set(tracks, 0);
      source = from;
      hooks.track();
      hooks.queue();
    },
    toggleMute() { audio.muted = !audio.muted; hooks.volume(); },
    setSpeed(speed) { audio.defaultPlaybackRate = speed; audio.playbackRate = speed; },
  };
}
