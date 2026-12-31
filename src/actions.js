// Every control in the app, in one table. Markup says data-act="name";
// the click handler in app.js runs actions[name](element, event).
// Adding a control without adding its action fails test/actions.test.js.

import { $, plural } from './ui/html.js';
import { toast, openMenu, openDialog } from './ui/overlays.js';
import { link } from './ui/components.js';
import { SORTS, arrange } from './views/collection.js';
import { DEFAULT_SHELVES } from './catalog.js';
import { diagnostics } from './diagnostics.js';
import { VERSION } from './views/settings.js';

const SETTING_NUMBERS = new Set(['fade', 'speed']);

export function createActions(ctx) {
  const { player } = ctx;
  const queue = player?.queue;

  /** The song a control belongs to, from the nearest list. */
  const trackAt = (el) => {
    const holder = el.closest('[data-list]');
    const list = ctx.getList(holder?.dataset.list);
    const index = Number(holder?.dataset.index);
    return { track: list?.tracks[index], list, index };
  };

  const entityTracks = async (type, id) => {
    const { store, catalog } = ctx;
    switch (type) {
      case 'liked': return store.likedTracks();
      case 'history': return [...store.recents];
      case 'playlist': return [...(store.getPlaylist(id)?.tracks ?? [])];
      case 'genre': return ctx.fetch(`genre:${id}`, () => catalog.genre(id));
      case 'chart': return ctx.fetch(`chart:${id}`, () => catalog.chart(id));
      case 'album': return (await ctx.fetch(`album:${id}`, () => catalog.album(id))).tracks;
      default: return (await ctx.fetch(`artist:${id}`, () => catalog.artist(id))).topTracks;
    }
  };

  async function playEntity({ type, id, name }, { shuffle = false } = {}) {
    const key = `${type}:${id}`;
    if (!shuffle && player.source?.key === key && queue.current) { player.toggle(); return; }
    let tracks;
    try { tracks = await entityTracks(type, id); } catch (err) { toast(err.message); return; }
    if (!tracks.length) { toast(`${name} has no songs to play yet.`); return; }
    // A sorted list plays in the order you see.
    const { table } = ctx.state;
    if (table.meta?.key === key) tracks = arrange(tracks, { sort: table.sort });
    if (shuffle) queue.setShuffle(true);
    const start = queue.shuffle ? Math.floor(Math.random() * tracks.length) : 0;
    player.play(tracks, start, { key, label: name });
  }

  function like(track) {
    const on = ctx.store.toggleLike(track);
    ctx.events?.record(on ? 'like' : 'unlike', { track });
    toast(on ? 'Added to Liked songs' : 'Removed from Liked songs', on ? null : {
      label: 'Undo', run: () => { ctx.store.toggleLike(track); ctx.libraryChanged(); },
    });
    ctx.libraryChanged();
  }

  function newPlaylist(track = null) {
    openDialog({
      title: 'New playlist',
      confirm: 'Create',
      fields: [
        { name: 'name', label: 'Name', value: `Playlist ${ctx.store.playlists.length + 1}`, required: true },
        { name: 'description', label: 'Description (optional)', value: '', multiline: true },
      ],
      onConfirm: ({ name, description }) => {
        const playlist = ctx.store.createPlaylist(name, description);
        if (track) {
          ctx.store.addToPlaylist(playlist.id, track);
          ctx.events?.record('playlist_add', { track, playlistId: playlist.id, playlistName: playlist.name });
          toast(`Added to ${playlist.name}`);
        }
        ctx.libraryChanged();
        if (!track) ctx.go(link.playlist(playlist.id));
      },
    });
  }

  function trackMenu(at, track, { playlistId = null } = {}) {
    const { store } = ctx;
    const liked = store.isLiked(track.id);
    openMenu(at, [
      { label: 'Play next', icon: 'next', run: () => { queue.playNext(track); ctx.queueChanged(); toast('Playing next'); } },
      { label: 'Add to queue', icon: 'queue', run: () => { queue.add(track); ctx.queueChanged(); toast('Added to queue'); } },
      { label: liked ? 'Remove from Liked songs' : 'Add to Liked songs', icon: liked ? 'heartFill' : 'heart', run: () => like(track) },
      {
        label: 'Add to playlist', icon: 'plus', items: [
          { label: 'New playlist', icon: 'plus', run: () => newPlaylist(track) },
          ...[...store.playlists].reverse().map((p) => ({
            label: p.name, icon: 'music', run: () => {
              const added = store.addToPlaylist(p.id, track);
              if (added) ctx.events?.record('playlist_add', { track, playlistId: p.id, playlistName: p.name });
              toast(added ? `Added to ${p.name}` : `Already in ${p.name}`);
              ctx.libraryChanged();
            },
          })),
        ],
      },
      ...(playlistId ? [{
        label: 'Remove from this playlist', icon: 'trash', run: () => {
          const index = store.getPlaylist(playlistId)?.tracks.findIndex((t) => t.id === track.id);
          store.removeFromPlaylist(playlistId, track.id);
          ctx.libraryChanged();
          toast('Removed from playlist', { label: 'Undo', run: () => { store.addToPlaylist(playlistId, track, index); ctx.libraryChanged(); } });
        },
      }] : []),
      ...(track.artistId || track.albumId ? ['line'] : []),
      ...(track.artistId ? [{ label: 'Go to artist', icon: 'user', run: () => ctx.go(link.artist(track.artistId)) }] : []),
      ...(track.albumId ? [{ label: 'Go to album', icon: 'disc', run: () => ctx.go(link.album(track.albumId)) }] : []),
    ]);
  }

  const confirmThen = (title, body, confirm, run) => openDialog({ title, body, confirm, danger: true, onConfirm: run });
  const scrollShelf = (el, direction) => {
    const shelf = $('.shelf', el.closest('.section'));
    shelf.scrollBy({ left: direction * shelf.clientWidth * 0.85, behavior: ctx.motionOk() ? 'smooth' : 'auto' });
  };

  return {
    // ---- moving around ----
    back: () => window.history.back(),
    forward: () => window.history.forward(),
    'shelf-back': (el) => scrollShelf(el, -1),
    'shelf-forward': (el) => scrollShelf(el, 1),
    'toggle-sidebar': () => ctx.updateSettings({ sidebarCollapsed: !ctx.settings.sidebarCollapsed }),
    'lib-filter': (el) => {
      ctx.state.libFilter = ctx.state.libFilter === el.dataset.value ? null : el.dataset.value;
      ctx.libraryChanged();
    },
    'search-filter': (el) => { ctx.state.searchFilter = el.dataset.value; ctx.render(); },
    'remove-search': (el) => { ctx.store.removeSearch(el.dataset.value); ctx.render(); },
    'clear-searches': () => { ctx.store.removeSearch(); ctx.render(); },
    retry: (el) => ctx.retry(el.dataset.key),

    // ---- playing ----
    'play-list': (el) => {
      const { track, list, index } = trackAt(el);
      if (!track) return;
      if (queue.current?.id === track.id) player.toggle();
      else player.play(list.tracks, index, list.meta.key ? { key: list.meta.key, label: list.meta.label } : null);
    },
    'play-entity': (el) => playEntity(el.dataset),
    'shuffle-entity': (el) => playEntity(el.dataset, { shuffle: true }),
    toggle: () => {
      if (queue.current) player.toggle();
      else playEntity({ type: 'chart', id: ctx.settings.country, name: 'Top 50' });
    },
    next: () => player.next(),
    prev: () => player.prev(),
    shuffle: () => { queue.setShuffle(!queue.shuffle); ctx.queueChanged(); toast(queue.shuffle ? 'Shuffle on' : 'Shuffle off'); },
    repeat: () => {
      toast({ off: 'Repeat off', all: 'Repeating the queue', one: 'Repeating this song' }[queue.cycleRepeat()]);
      ctx.sync();
    },
    mute: () => player.toggleMute(),
    'sleep-menu': (el) => {
      const { sleep } = player;
      const set = (value, message) => () => { player.setSleep(value); toast(message); };
      openMenu(el, [
        { heading: sleep?.until ? `Stops in ${plural(Math.max(1, Math.round((sleep.until - Date.now()) / 60000)), 'minute')}` : 'Stop playing after' },
        ...[15, 30, 45, 60].map((m) => ({ label: `${m} minutes`, icon: 'clock', run: set(m, `Music stops in ${m} minutes`) })),
        { label: 'End of this song', icon: sleep === 'track' ? 'check' : 'music', run: set('track', 'Music stops after this song') },
        ...(sleep ? ['line', { label: 'Turn off timer', icon: 'x', run: set(null, 'Sleep timer off') }] : []),
      ]);
    },
    'lyric-seek': (el) => player.seek(Number(el.dataset.value) / 1000),
    'retry-lyrics': () => ctx.loadLyrics(true),
    panel: (el) => ctx.setPanel(ctx.state.panel === el.dataset.value ? null : el.dataset.value),
    'panel-tab': (el) => ctx.setPanel(el.dataset.value),
    'close-panel': () => ctx.setPanel(null),
    'open-stage': () => ctx.openStage(),
    'close-stage': () => ctx.closeStage(),

    // ---- queue ----
    'queue-play': (el) => player.jump(Number(el.dataset.value)),
    'queue-menu': (el) => {
      const pos = Number(el.dataset.value);
      const track = queue.upcoming()[pos]?.track;
      if (!track) return;
      const move = (to) => () => { queue.move(pos, to); ctx.queueChanged(); };
      openMenu(el, [
        ...(pos > queue.index + 1 ? [{ label: 'Move up', icon: 'chevronUp', run: move(pos - 1) }] : []),
        ...(pos > queue.index && pos < queue.length - 1 ? [{ label: 'Move down', icon: 'chevronDown', run: move(pos + 1) }] : []),
        { label: 'Remove from queue', icon: 'trash', run: () => player.removeAt(pos) },
        ...(track.artistId ? ['line', { label: 'Go to artist', icon: 'user', run: () => ctx.go(link.artist(track.artistId)) }] : []),
      ]);
    },
    'queue-clear': () => { queue.clearUpcoming(); ctx.queueChanged(); toast('Queue cleared'); },

    // ---- library ----
    like: (el) => { const { track } = trackAt(el); if (track) like(track); },
    'track-menu': (el, event, at = el) => {
      const { track, list } = trackAt(el);
      if (track) trackMenu(at, track, list.meta);
    },
    'new-playlist': () => newPlaylist(),
    'edit-playlist': (el) => {
      const p = ctx.store.getPlaylist(el.dataset.id);
      openDialog({
        title: 'Edit playlist',
        fields: [
          { name: 'name', label: 'Name', value: p.name, required: true },
          { name: 'description', label: 'Description (optional)', value: p.description, multiline: true },
        ],
        onConfirm: (values) => { ctx.store.updatePlaylist(p.id, values); ctx.libraryChanged(); toast('Playlist saved'); },
      });
    },
    'delete-playlist': (el) => {
      const index = ctx.store.playlists.findIndex((p) => p.id === el.dataset.id);
      const playlist = ctx.store.playlists[index];
      ctx.store.deletePlaylist(playlist.id);
      ctx.go('#/home');
      ctx.libraryChanged();
      toast(`Deleted ${playlist.name}`, {
        label: 'Undo', run: () => { ctx.store.restorePlaylist(playlist, index); ctx.libraryChanged(); ctx.go(link.playlist(playlist.id)); },
      });
    },
    'save-album': async (el) => {
      const { id } = el.dataset;
      const album = await ctx.fetch(`album:${id}`, () => ctx.catalog.album(id));
      toast(ctx.store.toggleSaveAlbum({ ...album, id }) ? 'Album saved to your library' : 'Album removed from your library');
      ctx.libraryChanged();
      ctx.render();
    },
    'follow-artist': async (el) => {
      const { id } = el.dataset;
      const artist = await ctx.fetch(`artist:${id}`, () => ctx.catalog.artist(id));
      toast(ctx.store.toggleFollowArtist(artist) ? `Following ${artist.name}` : `Unfollowed ${artist.name}`);
      ctx.libraryChanged();
      ctx.render();
    },
    'sort-menu': (el) => openMenu(el, Object.entries(SORTS).map(([value, label]) => ({
      label, icon: ctx.state.table.sort === value ? 'check' : 'sort', checked: ctx.state.table.sort === value,
      run: () => { ctx.state.table.sort = value; ctx.render(); },
    }))),
    'clear-history': () => confirmThen('Clear your listening history?', 'Recently played and the listening data behind home recommendations are removed from this device. Your likes and playlists stay as they are.', 'Clear history', () => {
      ctx.store.clearRecents(); ctx.events?.clear(); ctx.libraryChanged(); ctx.render(); toast('History cleared');
    }),

    // ---- settings ----
    setting: (el) => {
      const { key, value } = el.dataset;
      ctx.updateSettings({ [key]: SETTING_NUMBERS.has(key) ? Number(value) : value });
    },
    'toggle-setting': (el) => {
      const { key } = el.dataset;
      ctx.updateSettings({ [key]: !ctx.settings[key] });
    },
    'diag-test': async () => {
      toast('Checking YouTube Music…');
      try {
        const tracks = await ctx.catalog.songs('Saad Lamjarred', { limit: 3, force: true });
        diagnostics.record('connection-check', tracks.length > 0, `${tracks.length} full songs found`);
        toast(tracks.length ? 'YouTube Music works — full songs found.' : 'YouTube Music answered with no songs. Copy the log in Diagnostics.');
      } catch (err) {
        diagnostics.record('connection-check', false, err.message);
        toast('YouTube Music check failed. Copy the log in Diagnostics.');
      }
      ctx.render();
    },
    'copy-diagnostics': async () => {
      const text = diagnostics.format({ version: VERSION, env: ctx.catalog.ytmStatus().mode });
      try {
        await navigator.clipboard.writeText(text);
        toast('Diagnostics log copied. Paste it wherever you are reporting the problem.');
      } catch {
        const area = Object.assign(document.createElement('textarea'), { value: text });
        document.body.append(area);
        area.select();
        const copied = document.execCommand?.('copy');
        area.remove();
        toast(copied ? 'Diagnostics log copied.' : 'Copy failed — the log is shown above.');
      }
    },
    'clear-diagnostics': () => { diagnostics.clear(); ctx.render(); toast('Diagnostics cleared'); },
    'toggle-shelf': (el) => {
      const now = ctx.store.shelves ?? [...DEFAULT_SHELVES];
      const id = el.dataset.value;
      ctx.store.setShelves(now.includes(id) ? now.filter((s) => s !== id) : [...now, id]);
      ctx.render();
    },
    export: () => {
      const url = URL.createObjectURL(new Blob([ctx.store.exportBackup()], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: 'beatnova-library.json' });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('Backup downloaded');
    },
    'export-events': () => {
      const url = URL.createObjectURL(new Blob([ctx.events.exportJSON()], { type: 'application/json' }));
      const a = Object.assign(document.createElement('a'), { href: url, download: 'beatnova-listening-data.json' });
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('Listening data downloaded');
    },
    import: () => {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
      input.onchange = async () => {
        try {
          const { liked, playlists } = ctx.store.importBackup(await input.files[0].text());
          ctx.libraryChanged();
          ctx.render();
          toast(`Restored ${plural(liked, 'liked song')} and ${plural(playlists, 'playlist')}`);
        } catch (err) { toast(err.message); }
      };
      input.click();
    },
    'clear-library': () => confirmThen('Empty your library?', 'Every like, playlist, saved album, followed artist, history entry and listening event in this profile is removed. This cannot be undone.', 'Empty library', () => {
      ctx.store.clearLibrary(); ctx.events?.clear(); ctx.libraryChanged(); ctx.render(); toast('Library emptied');
    }),

    // ---- profiles ----
    'profile-menu': (el) => openMenu(el, [
      { heading: ctx.profiles.active.name },
      { label: 'Profile', icon: 'user', run: () => ctx.go('#/settings/account') },
      { label: 'Settings', icon: 'settings', run: () => ctx.go('#/settings/playback') },
      'line',
      { label: 'Switch profile', icon: 'switch', run: () => ctx.signOut() },
    ]),
    'profile-shade': (el) => { ctx.profiles.update(ctx.profiles.activeId, { color: el.dataset.value }); ctx.profileChanged(); },
    'toggle-theme': () => ctx.toggleTheme(),
    'delete-profile': () => confirmThen(`Delete ${ctx.profiles.active.name}?`, 'The profile and its whole library are removed from this device. This cannot be undone.', 'Delete profile', () => {
      const id = ctx.profiles.activeId;
      ctx.signOut();
      ctx.profiles.remove(id);
      ctx.showAuth();
    }),
    'sign-out': () => ctx.signOut(),
    'pick-profile': (el) => { ctx.profiles.select(el.dataset.id); ctx.enter(); },
    'new-profile': () => ctx.showAuth({ create: true }),
    'cancel-profile': () => ctx.showAuth(),
    oauth: (el) => ctx.startOAuth(el.dataset.value),
  };
}

/** Forms say data-submit="name". */
export function createSubmits(ctx) {
  return {
    'create-profile': (form) => {
      const data = new FormData(form);
      const name = String(data.get('name')).trim();
      if (!name) {
        $('.field-error-text', form).textContent = 'Type a name to continue.';
        form.elements.name.focus();
        return;
      }
      ctx.profiles.add({ name, color: data.get('shade') });
      ctx.enter({ shelves: data.getAll('genre') });
    },
    'oauth-paste': (form) => ctx.finishOAuthPaste(form.elements.link.value),
    'save-profile': (form) => {
      const name = form.elements.name.value.trim();
      if (!name) { toast('A profile needs a name.'); form.elements.name.focus(); return; }
      ctx.profiles.update(ctx.profiles.activeId, { name });
      ctx.profileChanged();
      toast('Name saved');
    },
  };
}

/** Text fields and sliders say data-input="name", selects data-change. */
export function createInputs(ctx) {
  let searchTimer = null;
  return {
    search: (input) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        const query = input.value.trim();
        ctx.go(query ? link.search(query) : '#/search', { replace: ctx.route.name === 'search' });
      }, 300);
    },
    'table-filter': (input) => { ctx.state.table.filter = input.value; ctx.paintTable(); },
    volume: (input) => ctx.player.setVolume(Number(input.value)),
    country: (select) => ctx.updateSettings({ country: select.value }),
  };
}

