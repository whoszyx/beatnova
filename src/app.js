// Beatnova app: vanilla JS, no framework. State, routing and painting live
// here; pages are in src/views, controls in src/actions.js, sound in
// src/player.

import { Queue } from './player/queue.js';
import { createPlayer } from './player/controller.js';
import { Store } from './store.js';
import { EventLog, eventsKey } from './events.js';
import { Profiles, libraryKey } from './profiles.js';
import { AUTH_CONFIG, isProviderConfigured } from './config/auth.js';
import { AUTH_PROVIDERS, buildAuthUrl, parseAuthCallback, fetchProfile, makeState } from './auth.js';
import { loadSettings, saveSettings, applySettings, resolveTheme, toggledTheme } from './customize.js';
import { fetchLrclibLyrics, activeLineIndex } from './lyrics.js';
import { createCatalog } from './catalog.js';
import { createActions, createSubmits, createInputs } from './actions.js';
import { $, $$, esc, fmtTime } from './ui/html.js';
import { icon } from './ui/icons.js';
import { waveMask } from './ui/waveform.js';
import { toast, closeMenu } from './ui/overlays.js';
import { shell, panel, stage, nowPlaying, profileButton, lyrics as lyricsHtml } from './views/shell.js';
import { home } from './views/home.js';
import { search, charts, genre } from './views/explore.js';
import { liked, playlist, history as historyPage, album, artist, library, libraryList, tableRows } from './views/collection.js';
import { settings as settingsPage } from './views/settings.js';
import { auth } from './views/auth.js';
import { buildActivity, createRpcUpdater, invokeRpc } from './rpc.js';

const VIEWS = { home, search, charts, genre, liked, playlist, history: historyPage, album, artist, library, settings: settingsPage };
const LIBRARY_VIEWS = new Set(['liked', 'playlist', 'history', 'library']);
const TITLES = { home: 'Home', search: 'Explore', charts: 'Charts', liked: 'Liked songs', history: 'Recently played', library: 'Your library', settings: 'Settings' };

export function parseRoute(hash) {
  const [name, ...rest] = String(hash ?? '').replace(/^#\/?/, '').split('/');
  let id = rest.join('/');
  try { id = decodeURIComponent(id); } catch { /* keep it as typed */ }
  return Object.hasOwn(VIEWS, name) ? { name, id } : { name: 'home', id: '' };
}

export function startApp(root) {
  const storage = window.localStorage;
  const lightQuery = window.matchMedia('(prefers-color-scheme: light)');
  const stillQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const freshTable = () => ({ filter: '', sort: 'added', source: [], meta: {} });

  const ctx = {
    store: new Store(storage, 'beatnova.signed-out'),
    events: new EventLog(storage, eventsKey('signed-out')),
    settings: loadSettings(storage),
    profiles: new Profiles(storage),
    catalog: createCatalog(),
    authProviders: AUTH_PROVIDERS.filter((p) => isProviderConfigured(AUTH_CONFIG, p)),
    isDesktop: '__TAURI_INTERNALS__' in window,
    route: { name: 'home', id: '' },
    state: { panel: null, libFilter: null, searchFilter: 'all', table: freshTable(), lyrics: null, authCreate: false, authError: '', authDesktop: null, authUrl: '' },
    motionOk: () => ctx.settings.motion && !stillQuery.matches,
  };
  const applyLook = () => {
    applySettings(ctx.settings, document.documentElement, { prefersLight: lightQuery.matches });
    const label = `Switch to ${resolveTheme(ctx.settings.theme, lightQuery.matches) === 'dark' ? 'White' : 'Black'} theme`;
    $$('[data-act="toggle-theme"]', root).forEach((el) => { el.setAttribute('aria-label', label); el.title = label; });
    $$('[data-act="setting"][data-key="theme"]', root).forEach((el) =>
      el.setAttribute('aria-pressed', String(el.dataset.value === ctx.settings.theme)));
  };
  applyLook();
  lightQuery.addEventListener('change', applyLook);

  // Discord Rich Presence: desktop only, throttled, silent if Discord
  // is closed. Presence follows the loaded track; no track = cleared.
  const rpc = createRpcUpdater({ send: invokeRpc });
  const rpcUpdate = (force = false) => {
    if (!ctx.isDesktop) return;
    if (!ctx.settings.discordRpc) { rpc.clear(); return; }
    const track = ctx.player?.queue.current;
    rpc.update(track ? buildActivity({
      track, playing: ctx.player.isPlaying(),
      position: ctx.player.position(), duration: ctx.player.duration(),
    }) : null, { force });
  };

  const audio = new Audio();
  audio.preload = 'auto';
  ctx.player = createPlayer({
    audio, queue: new Queue(), catalog: ctx.catalog, toast,
    getStore: () => ctx.store,
    getSettings: () => ctx.settings,
    hooks: {
      track: () => { paintTrack(); sync(); loadLyrics(); rpcUpdate(true); },
      state: () => { sync(); rpcUpdate(); },
      seek: () => rpcUpdate(true),
      time: () => paintTime(),
      queue: () => paintPanel(),
      volume: () => paintVolume(),
      recent: () => { if (ctx.route.name === 'history') ctx.render(); },
      event: (type, track, data) => ctx.events.record(type, { track, ...data }),
    },
  });
  const { player } = ctx;
  const { queue } = player;
  const signedIn = () => Boolean(ctx.profiles.active) && Boolean($('#view', root));

  // ---------------- lists: which songs a row or card belongs to ----------------
  let lists = new Map();
  let listCount = 0;
  ctx.list = (tracks, meta = {}) => {
    listCount += 1;
    lists.set(`l${listCount}`, { tracks, meta });
    return `l${listCount}`;
  };
  ctx.getList = (id) => (id === 'queue'
    ? { tracks: queue.upcoming().map((i) => i.track), meta: {} }
    : lists.get(id));

  // ---------------- slots: parts of a page that load ----------------
  const resources = new Map(); // key -> { status, data, error, promise }
  const slots = new Map(); // key -> { load, paint, bones }
  ctx.fetch = (key, load) => {
    let entry = resources.get(key);
    if (!entry || entry.status === 'error') {
      entry = { status: 'loading' };
      entry.promise = load().then(
        (data) => { Object.assign(entry, { status: 'done', data }); return data; },
        (error) => { Object.assign(entry, { status: 'error', error }); throw error; },
      );
      resources.set(key, entry);
    }
    return entry.promise;
  };
  const slotHtml = (key) => {
    const { paint, bones } = slots.get(key);
    const entry = resources.get(key);
    if (entry.status === 'loading') return bones();
    if (entry.status === 'error') {
      return `<div class="load-error">${icon('alert', 28)}<p>${esc(entry.error?.message || 'This did not load.')}</p><button class="btn" data-act="retry" data-key="${esc(key)}">Try again</button></div>`;
    }
    return paint(entry.data);
  };
  function startSlot(key) {
    const { load } = slots.get(key);
    const repaint = () => {
      const el = slots.has(key) && $$('[data-slot]', root).find((s) => s.dataset.slot === key);
      if (el) { el.innerHTML = slotHtml(key); afterPaint(); }
    };
    if (resources.get(key)?.status === 'done') return;
    ctx.fetch(key, load).then(repaint, repaint);
  }
  ctx.slot = (key, load, paint, bones) => {
    slots.set(key, { load, paint, bones });
    startSlot(key);
    return `<div data-slot="${esc(key)}">${slotHtml(key)}</div>`;
  };
  ctx.retry = (key) => {
    startSlot(key);
    const el = $$('[data-slot]', root).find((s) => s.dataset.slot === key);
    if (el) el.innerHTML = slotHtml(key);
  };
  ctx.forgetCatalog = () => resources.clear();

  // ---------------- routing ----------------
  const scrolls = new Map();
  let shownHash = null;
  let forwardMove = false; // true when the listener opened a page, false on back/forward
  ctx.go = (hash, { replace = false } = {}) => {
    if (hash === window.location.hash) { ctx.render(); return; }
    forwardMove = true;
    if (replace) { window.history.replaceState(null, '', hash); onRoute(); }
    else window.location.hash = hash;
  };
  function onRoute() {
    if (!signedIn()) return;
    const { hash } = window.location;
    if (shownHash !== null) scrolls.set(shownHash, $('#main', root).scrollTop);
    const opened = forwardMove;
    forwardMove = false;
    shownHash = hash;
    ctx.route = parseRoute(hash);
    if (opened && ctx.route.name === 'artist' && ctx.route.id) {
      ctx.events.record('artist_view', { artistId: ctx.route.id });
    }
    ctx.state.table = freshTable();
    if (ctx.route.name !== 'search') ctx.state.searchFilter = 'all';
    closeMenu();
    ctx.closeStage();
    ctx.render();
    const view = $('#view', root);
    view.classList.remove('enter');
    void view.offsetWidth;
    view.classList.add('enter');
    $('#main', root).scrollTop = opened ? 0 : scrolls.get(hash) ?? 0;
    const input = $('#search', root);
    if (document.activeElement !== input) input.value = ctx.route.name === 'search' ? ctx.route.id : '';
    if (opened && !root.contains(document.activeElement)) view.focus({ preventScroll: true });
  }
  window.addEventListener('hashchange', onRoute);

  // ---------------- painting ----------------
  // Repainting replaces nodes, so put the keyboard focus back on the
  // same control afterwards.
  function keepingFocus(paint) {
    const el = document.activeElement;
    const data = el?.dataset ?? {};
    const selector = el?.id ? `#${CSS.escape(el.id)}`
      : data.act ? ['act', 'key', 'value', 'id'].filter((k) => data[k] !== undefined).map((k) => `[data-${k}="${CSS.escape(data[k])}"]`).join('') : null;
    paint();
    if (selector && !el.isConnected) $(selector, root)?.focus({ preventScroll: true });
  }

  ctx.render = () => {
    if (!signedIn()) return;
    lists = new Map();
    slots.clear();
    const { name, id } = ctx.route;
    keepingFocus(() => { $('#view', root).innerHTML = VIEWS[name](ctx, { id }); });
    const active = { genre: 'search' }[name] ?? name;
    $$('[data-nav]', root).forEach((a) => (a.dataset.nav === active ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    paintLibrary();
    afterPaint();
  };

  function afterPaint() {
    sync();
    paintTitle();
  }

  function paintTitle() {
    const track = queue.current;
    document.title = track && player.isPlaying() ? `${track.title} · ${track.artist}`
      : `${$('#view h1', root)?.textContent || TITLES[ctx.route.name] || 'Beatnova'} · Beatnova`.replace('Beatnova · Beatnova', 'Beatnova');
  }

  function paintLibrary() {
    keepingFocus(() => { $('#library', root).innerHTML = libraryList(ctx); });
  }
  ctx.libraryChanged = () => {
    if (!signedIn()) return;
    if (LIBRARY_VIEWS.has(ctx.route.name)) ctx.render();
    else { paintLibrary(); sync(); }
  };
  ctx.paintTable = () => { $('#table', root).innerHTML = tableRows(ctx); sync(); };
  ctx.queueChanged = () => { paintPanel(); sync(); };

  function paintTrack() {
    if (!signedIn()) return;
    const track = queue.current;
    keepingFocus(() => $$('[data-now-playing]', root).forEach((el) => { el.innerHTML = nowPlaying(ctx); }));
    paintPanel();
    paintStage();
    const mask = waveMask(track?.id ?? 'beatnova');
    $$('[data-wave]', root).forEach((el) => el.style.setProperty('--mask', mask));
    paintTime();
    paintTitle();
  }

  function paintPanel() {
    const el = $('#panel', root);
    if (!el) return;
    el.hidden = !ctx.state.panel;
    $('#layout', root).classList.toggle('with-panel', Boolean(ctx.state.panel));
    const top = $('.panel-body', el)?.scrollTop ?? 0;
    keepingFocus(() => { el.innerHTML = ctx.state.panel ? panel(ctx) : ''; });
    const body = $('.panel-body', el);
    if (body) body.scrollTop = top;
    lyricLine = -1;
    paintLyricLine();
    sync();
  }
  ctx.setPanel = (tab) => { if (tab) ctx.closeStage(); ctx.state.panel = tab; paintPanel(); if (tab === 'lyrics') loadLyrics(); };

  // Everything that depends on play state, patched in place.
  function sync() {
    if (!signedIn()) return;
    const current = queue.current;
    const playing = player.isPlaying();
    const layout = $('#layout', root);
    root.classList.toggle('playing', playing);
    $$('[data-track]', layout).forEach((el) => {
      const on = el.dataset.track === current?.id;
      el.classList.toggle('is-current', on);
      el.classList.toggle('is-playing', on && playing);
    });
    $$('[data-source]', layout).forEach((el) => {
      const on = Boolean(current) && el.dataset.source === player.source?.key;
      el.classList.toggle('is-current', on);
      el.classList.toggle('is-playing', on && playing);
      if (el.dataset.name) el.setAttribute('aria-label', `${on && playing ? 'Pause' : 'Play'} ${el.dataset.name}`);
    });
    $$('[data-main-play]', root).forEach((el) => {
      el.classList.toggle('is-playing', playing);
      el.classList.toggle('is-loading', player.loading);
      el.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    });
    $$('[data-like]', root).forEach((el) => {
      const on = ctx.store.isLiked(el.dataset.like);
      el.setAttribute('aria-pressed', on);
      el.setAttribute('aria-label', `${on ? 'Remove from' : 'Add to'} liked songs`);
    });
    const on = { shuffle: queue.shuffle, repeat: queue.repeat !== 'off', sleep: Boolean(player.sleep), queue: ctx.state.panel === 'queue', lyrics: ctx.state.panel === 'lyrics' };
    $$('[data-on]', root).forEach((el) => el.setAttribute('aria-pressed', on[el.dataset.on]));
    $$('[data-on="repeat"]', root).forEach((el) => el.classList.toggle('one', queue.repeat === 'one'));
    // With nothing loaded there is nothing to skip, so say so.
    $$('[data-act="next"], [data-act="prev"], [data-act="open-stage"]', root).forEach((el) => { el.disabled = !current; });
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = playing ? 'playing' : current ? 'paused' : 'none';
    paintTitle();
  }
  ctx.sync = sync;

  let dragging = null; // seconds while the wave is held
  function paintTime() {
    const total = player.duration();
    const now = dragging ?? player.position();
    $$('[data-wave]', root).forEach((el) => {
      el.style.setProperty('--p', `${total ? Math.min(100, (now / total) * 100) : 0}%`);
      el.setAttribute('aria-valuemax', Math.round(total));
      el.setAttribute('aria-valuenow', Math.round(now));
      el.setAttribute('aria-valuetext', `${fmtTime(now * 1000)} of ${fmtTime(total * 1000)}`);
    });
    $$('[data-now]', root).forEach((el) => { el.textContent = fmtTime(now * 1000); });
    $$('[data-total]', root).forEach((el) => { el.textContent = fmtTime(total * 1000); });
    paintLyricLine();
  }

  function paintVolume() {
    const input = $('[data-input="volume"]', root);
    if (!input) return;
    const level = audio.muted ? 0 : ctx.store.volume;
    if (document.activeElement !== input || audio.muted) input.value = level;
    input.style.setProperty('--p', `${level * 100}%`);
    const button = $('[data-mute]', root);
    button.innerHTML = icon(level === 0 ? 'volumeX' : level < 0.5 ? 'volumeLow' : 'volume', 20);
    button.setAttribute('aria-label', audio.muted ? 'Unmute' : 'Mute');
    button.title = audio.muted ? 'Unmute' : 'Mute';
  }

  // ---------------- lyrics ----------------
  let lyricLine = -1;
  function loadLyrics(force = false) {
    const track = queue.current;
    const wanted = ctx.state.panel === 'lyrics' || $('#stage', root)?.open;
    if (!wanted) return;
    if (!force && track && ctx.state.lyrics?.id === track.id && ctx.state.lyrics.status !== 'error') return;
    if (!track) { ctx.state.lyrics = null; paintLyrics(); return; }
    const mine = { id: track.id, status: 'loading' };
    ctx.state.lyrics = mine;
    paintLyrics();
    const durationMs = track.durationMs;
    fetchLrclibLyrics({ title: track.title, artist: track.artist, durationMs })
      .catch(() => ({ failed: true }))
      .then(async (found) => {
        if (found?.synced || found?.plain) return { status: 'done', synced: found.synced, plain: found.plain, source: 'LRCLIB' };
        const plain = await ctx.catalog.lyricsText(track);
        if (plain) return { status: 'done', plain, source: 'YouTube Music' };
        return { status: found?.failed ? 'error' : 'empty' };
      })
      .then((result) => {
        if (ctx.state.lyrics !== mine) return;
        Object.assign(mine, result);
        paintLyrics();
      });
  }
  ctx.loadLyrics = loadLyrics;
  function paintLyrics() {
    if (ctx.state.panel === 'lyrics') paintPanel();
    const el = $('#stage [data-lyrics]', root);
    if (el) el.innerHTML = lyricsHtml(ctx);
    lyricLine = -1;
    paintLyricLine();
  }
  function paintLyricLine() {
    const l = ctx.state.lyrics;
    if (!l?.synced || l.id !== queue.current?.id) return;
    const index = activeLineIndex(l.synced, player.position() * 1000 + 200);
    if (index === lyricLine) return;
    lyricLine = index;
    $$('[data-lyrics]', root).forEach((box) => {
      $$('.line', box).forEach((el, i) => {
        el.classList.toggle('active', i === index);
        el.classList.toggle('past', i < index);
      });
      const line = $(`[data-line="${index}"]`, box);
      if (!line || box.matches(':hover')) return; // reading ahead: leave the scroll alone
      box.scrollTo({ top: line.offsetTop - box.clientHeight * 0.4, behavior: ctx.motionOk() ? 'smooth' : 'auto' });
    });
  }

  // ---------------- full screen player ----------------
  function paintStage() {
    const el = $('#stage', root);
    if (!el?.open) return;
    if (!queue.current) { el.close(); return; }
    keepingFocus(() => { el.innerHTML = stage(ctx); });
    $$('[data-wave]', el).forEach((w) => w.style.setProperty('--mask', waveMask(queue.current.id)));
    lyricLine = -1;
  }
  ctx.openStage = () => {
    const el = $('#stage', root);
    if (!queue.current || el.open) return;
    el.showModal();
    paintStage();
    sync();
    paintTime();
    loadLyrics();
  };
  ctx.closeStage = () => $('#stage', root)?.close();

  // ---------------- settings and profiles ----------------
  ctx.updateSettings = (patch) => {
    ctx.settings = saveSettings(storage, { ...ctx.settings, ...patch });
    applyLook();
    if ('speed' in patch) player.setSpeed(ctx.settings.speed);
    if ('discordRpc' in patch) rpcUpdate(true);
    // Theme applies in place: no repaint, so music, scroll and focus stay.
    if (Object.keys(patch).every((key) => key === 'theme')) return;
    if ('sidebarCollapsed' in patch && ctx.route.name !== 'settings') return;
    ctx.render();
  };
  ctx.toggleTheme = () => ctx.updateSettings({ theme: toggledTheme(ctx.settings, lightQuery.matches) });
  ctx.recordSearch = (query) => {
    ctx.store.addSearch(query);
    if (String(query ?? '').trim()) ctx.events.record('search', { query });
  };
  ctx.profileChanged = () => { $('#profile-btn', root).innerHTML = profileButton(ctx.profiles.active); ctx.render(); };

  ctx.showAuth = ({ create = false, error = '' } = {}) => {
    Object.assign(ctx.state, { authCreate: create, authError: error });
    root.innerHTML = auth(ctx);
    document.title = 'Beatnova';
    if (create) $('#new-name', root)?.focus();
  };
  ctx.signOut = () => {
    player.stop();
    ctx.setPanel(null);
    ctx.closeStage();
    ctx.profiles.signOut();
    ctx.showAuth();
  };
  ctx.enter = ({ shelves = [] } = {}) => {
    const profile = ctx.profiles.active;
    ctx.store = new Store(storage, libraryKey(profile.id));
    ctx.events = new EventLog(storage, eventsKey(profile.id));
    if (shelves.length) ctx.store.setShelves(shelves);
    Object.assign(ctx.state, { panel: null, libFilter: null, lyrics: null, authError: '' });
    root.innerHTML = `${shell()}<dialog class="stage" id="stage" aria-label="Full screen player"></dialog>`;
    $('#profile-btn', root).innerHTML = profileButton(profile);
    applyLook();
    player.applyVolume();
    paintVolume();
    const main = $('#main', root);
    main.addEventListener('scroll', () => main.classList.toggle('scrolled', main.scrollTop > 40), { passive: true });
    paintTrack();
    shownHash = null;
    forwardMove = true;
    onRoute();
    player.prime(ctx.store.recents, { key: 'history:all', label: 'Recently played' });
  };

  // ---------------- sign-in with Discord ----------------
  ctx.startOAuth = async (provider) => {
    const state = makeState();
    sessionStorage.setItem('beatnova.oauth', JSON.stringify({ provider, state }));
    if (!ctx.isDesktop) {
      window.location.href = buildAuthUrl(provider, {
        clientId: AUTH_CONFIG[provider].clientId, redirectUri: `${window.location.origin}/`, state,
      });
      return;
    }
    // Desktop: the provider cannot redirect back into the app window, so
    // sign-in opens in the system browser and the redirect link (which
    // carries the token) is pasted back here. The redirect URI is the
    // same loopback address registered for web dev; nothing needs to be
    // listening on it, the browser just shows it in the address bar.
    const url = buildAuthUrl(provider, {
      clientId: AUTH_CONFIG[provider].clientId, redirectUri: 'http://127.0.0.1:5173/', state,
    });
    Object.assign(ctx.state, { authDesktop: provider, authUrl: url, authError: '' });
    ctx.showAuth({ create: true });
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(url);
    } catch { /* the sign-in link is on screen to copy by hand */ }
  };
  ctx.finishOAuthPaste = (text) => {
    const callback = parseAuthCallback(String(text ?? '').trim());
    if (!callback.accessToken && !callback.error) {
      ctx.showAuth({ create: true, error: 'That does not look like the sign-in link. Copy the whole address from your browser after signing in.' });
      return;
    }
    finishOAuth(callback);
  };
  async function finishOAuth({ accessToken, state, error }) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    let pending = null;
    try { pending = JSON.parse(sessionStorage.getItem('beatnova.oauth') ?? 'null'); } catch { /* treated as a mismatch */ }
    sessionStorage.removeItem('beatnova.oauth');
    if (error) return ctx.showAuth({ error: `Sign-in was not completed (${error}).` });
    if (!pending || pending.state !== state) return ctx.showAuth({ error: 'That sign-in link was not started here. Please try again.' });
    try {
      const profile = await fetchProfile(pending.provider, accessToken);
      // The token has done its job; it is never stored.
      ctx.profiles.add({ ...profile, id: `${pending.provider}:${profile.id}` });
      return ctx.enter();
    } catch {
      return ctx.showAuth({ error: 'Signed in, but your profile did not load. Please try again.' });
    }
  }

  // ---------------- events ----------------
  const actions = createActions(ctx);
  const submits = createSubmits(ctx);
  const inputs = createInputs(ctx);

  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (el && !el.disabled) { actions[el.dataset.act](el, e); return; }
    if (e.target.closest('a[href^="#/"]')) {
      forwardMove = true;
      ctx.closeStage();
      // Opening something from the results is what makes a search worth keeping.
      if (ctx.route.name === 'search' && ctx.route.id && e.target.closest('#view')) ctx.recordSearch(ctx.route.id);
    }
    // On touch, tapping anywhere on a row plays it.
    const row = e.target.closest('.row');
    if (row && !e.target.closest('a, button') && window.matchMedia('(hover: none)').matches) actions['play-list'](row, e);
  });
  root.addEventListener('dblclick', (e) => {
    const row = e.target.closest('.row');
    if (row && !e.target.closest('a, button')) { actions['play-list'](row, e); window.getSelection()?.removeAllRanges(); }
  });
  root.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('[data-list]');
    if (!el || e.target.closest('input')) return;
    e.preventDefault();
    actions['track-menu'](el, e, { x: e.clientX, y: e.clientY });
  });
  root.addEventListener('submit', (e) => { e.preventDefault(); submits[e.target.dataset.submit]?.(e.target); });
  root.addEventListener('input', (e) => inputs[e.target.dataset.input]?.(e.target));
  root.addEventListener('change', (e) => inputs[e.target.dataset.change]?.(e.target));
  // Cover hosts answer "too many requests" when a full page of artwork
  // loads at once, so try again a little later. Until then, and if it never
  // loads, the icon behind the picture shows.
  const COVER_RETRIES = [1500, 5000, 12000];
  root.addEventListener('error', (e) => {
    const img = e.target;
    if (img.tagName !== 'IMG') return;
    const tries = Number(img.dataset.tries ?? 0);
    img.hidden = true;
    if (tries >= COVER_RETRIES.length) { img.remove(); return; }
    img.dataset.tries = tries + 1;
    setTimeout(() => {
      if (!img.isConnected) return;
      img.loading = 'eager'; // a hidden lazy image would never start
      img.src = img.src;
    }, COVER_RETRIES[tries] + Math.random() * 1500);
  }, true);
  root.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.hidden = false; }, true);

  // Wave seek bar: pointer and keyboard.
  const waveSeconds = (el, x) => {
    const box = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (x - box.left) / box.width)) * player.duration();
  };
  root.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-wave]');
    if (!el || !queue.current || e.button !== 0) return;
    el.setPointerCapture(e.pointerId);
    dragging = waveSeconds(el, e.clientX);
    paintTime();
    const move = (ev) => { dragging = waveSeconds(el, ev.clientX); paintTime(); };
    const end = (ev) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      const to = dragging;
      dragging = null;
      if (ev.type === 'pointerup') player.seek(to);
      paintTime();
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  });

  // Drag to reorder the queue.
  let dragFrom = null;
  root.addEventListener('dragstart', (e) => {
    const row = e.target.closest?.('.q-row');
    if (!row) return;
    dragFrom = Number(row.dataset.pos);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', '');
    row.classList.add('dragged');
  });
  root.addEventListener('dragover', (e) => {
    const row = e.target.closest?.('.q-row');
    if (dragFrom === null || !row) return;
    e.preventDefault();
    $$('.q-row.over', root).forEach((r) => r !== row && r.classList.remove('over'));
    row.classList.add('over');
  });
  root.addEventListener('drop', (e) => {
    const row = e.target.closest?.('.q-row');
    if (dragFrom === null || !row) return;
    e.preventDefault();
    queue.move(dragFrom, Number(row.dataset.pos));
    dragFrom = null;
    ctx.queueChanged();
  });
  root.addEventListener('dragend', () => { dragFrom = null; $$('.dragged, .over', root).forEach((r) => r.classList.remove('dragged', 'over')); });

  // Keep the list in SHORTCUTS (views/settings.js) in step with this.
  const SHIFT_KEYS = {
    ArrowRight: () => player.seek(player.position() + 10),
    ArrowLeft: () => player.seek(player.position() - 10),
    ArrowUp: () => player.setVolume(ctx.store.volume + 0.05),
    ArrowDown: () => player.setVolume(ctx.store.volume - 0.05),
  };
  const press = (act, value) => () => actions[act]({ dataset: { value } });
  const KEYS = {
    n: () => queue.current && player.next(),
    p: () => queue.current && player.prev(),
    m: press('mute'), s: press('shuffle'), r: press('repeat'),
    q: press('panel', 'queue'), y: press('panel', 'lyrics'), t: press('toggle-theme'),
    l: () => $('.player [data-like]', root)?.click(),
    f: () => ($('#stage', root).open ? ctx.closeStage() : ctx.openStage()),
    '/': () => { ctx.closeStage(); $('#search', root).focus(); $('#search', root).select(); },
    '?': () => ctx.go('#/settings/shortcuts'),
  };
  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || $('dialog.dialog')) return;
    if (!signedIn()) {
      // T still switches Black/White on the login page.
      if (e.key.toLowerCase() === 't' && !e.target.matches?.('input, textarea, select, [contenteditable]')) {
        e.preventDefault();
        actions['toggle-theme']();
      }
      return;
    }
    const wave = e.target.closest?.('[data-wave]');
    if (wave && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      player.seek(player.position() + (e.key === 'ArrowRight' ? 5 : -5));
      return;
    }
    if (e.target.matches?.('input, textarea, select, [contenteditable]')) {
      if (e.key === 'Enter' && e.target.id === 'search') ctx.recordSearch(e.target.value);
      return;
    }
    if (e.key === ' ') {
      if (e.target.closest?.('button, a')) return; // the focused control handles it
      e.preventDefault();
      actions.toggle();
      return;
    }
    const run = e.shiftKey && SHIFT_KEYS[e.key] ? SHIFT_KEYS[e.key] : KEYS[e.key.toLowerCase()];
    if (run) { e.preventDefault(); run(); }
  });

  // ---------------- start ----------------
  const callback = parseAuthCallback(window.location.hash.startsWith('#/') ? '' : window.location.hash);
  if (callback.accessToken || callback.error) finishOAuth(callback);
  else if (ctx.profiles.active) ctx.enter();
  else ctx.showAuth();
}
