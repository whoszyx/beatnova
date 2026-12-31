// Settings: a full page. Every row changes something you can see or hear.

import { esc, plural } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { FADE_STEPS, SPEED_STEPS } from '../customize.js';
import { GENRES, DEFAULT_SHELVES } from '../catalog.js';
import { PROFILE_SHADES } from '../profiles.js';
import { diagnostics } from '../diagnostics.js';
import { avatar } from './auth.js';

export const VERSION = '0.6.5';
const REPO = 'https://github.com/whoszyx/beatnova';

export const SHORTCUTS = [
  ['Space', 'Play or pause'], ['N', 'Next song'], ['P', 'Previous song'],
  ['Shift + →', 'Forward 10 seconds'], ['Shift + ←', 'Back 10 seconds'],
  ['Shift + ↑', 'Volume up'], ['Shift + ↓', 'Volume down'], ['M', 'Mute'],
  ['L', 'Like the current song'], ['S', 'Shuffle'], ['R', 'Repeat'],
  ['Q', 'Queue'], ['Y', 'Lyrics'], ['F', 'Full screen player'], ['T', 'Black / White theme'], ['/', 'Search'], ['?', 'This list'],
];

const row = (label, help, control) => `
  <div class="set-row"><div><b>${label}</b>${help ? `<p>${help}</p>` : ''}</div>${control}</div>`;
const toggle = (key, on, label) => `
  <button class="switch" role="switch" aria-checked="${on}" data-act="toggle-setting" data-key="${key}" aria-label="${label}"><i></i></button>`;
const choose = (key, current, options, label) => `
  <div class="seg" role="group" aria-label="${label}">${options.map(([value, text]) => `
    <button data-act="setting" data-key="${key}" data-value="${value}" aria-pressed="${String(current) === String(value)}">${text}</button>`).join('')}</div>`;

const sections = {
  account: ['Profile', ({ profiles }) => {
    const p = profiles.active;
    const via = p.provider === 'discord' ? 'Signed in with Discord' : 'Saved on this device';
    return `
      <form class="profile-form" data-submit="save-profile">
        ${avatar(p, 'xl')}
        <div><label class="field"><span>Name</span><input id="profile-name" name="name" value="${esc(p.name)}" maxlength="40" autocomplete="off" /></label>
          <div class="colors" role="group" aria-label="Profile shade">${PROFILE_SHADES.map((c, i) => `
            <button type="button" class="color" style="--c:${c}" data-act="profile-shade" data-value="${c}" aria-pressed="${p.color === c}" aria-label="Shade ${i + 1} of 6"></button>`).join('')}</div>
          <p class="note">${via}${p.email ? ` · ${esc(p.email)}` : ''}</p>
          <button class="btn btn-primary">Save name</button></div>
      </form>
      ${row('Switch profile', 'Each profile keeps its own likes, playlists and history.', `<button class="btn" data-act="sign-out">${icon('switch', 18)}Switch</button>`)}
      ${row('Delete this profile', 'Removes the profile and its library from this device.', '<button class="btn btn-danger" data-act="delete-profile">Delete profile</button>')}`;
  }],
  playback: ['Playback', ({ settings, catalog, isDesktop }) => {
    const { available, reason } = catalog.ytmStatus();
    return `
      ${row('Full songs from YouTube Music', available
        ? 'Every song, album and chart plays in full. There are no previews.'
        : reason,
      available ? '<span class="tag">On</span>' : '<span class="tag">Desktop only</span>')}
      ${row('Discord Rich Presence', isDesktop
        ? 'Show the song you are playing on your Discord profile. Needs the Discord desktop app open, with activity sharing on in Discord settings.'
        : 'Desktop app only: show the song you are playing on your Discord profile.',
      isDesktop ? toggle('discordRpc', settings.discordRpc, 'Discord Rich Presence') : '<span class="tag">Desktop only</span>')}
      ${row('Keep the music going', 'When your queue ends, continue with more from the same artist.', toggle('autoplay', settings.autoplay, 'Keep the music going'))}
      ${row('Fade between songs', 'Ease the volume out and back in.', choose('fade', settings.fade, FADE_STEPS.map((s) => [s, s ? `${s} s` : 'Off']), 'Fade between songs'))}
      ${row('Speed', 'Changes tempo, not pitch.', choose('speed', settings.speed, SPEED_STEPS.map((s) => [s, `${s}×`]), 'Playback speed'))}`;
  }],
  appearance: ['Appearance', ({ settings }) => `
    ${row('Theme', 'Black, White, or follow your device.', choose('theme', settings.theme, [['dark', 'Black'], ['light', 'White'], ['system', 'Match device']], 'Theme'))}
    ${row('List spacing', '', choose('density', settings.density, [['comfortable', 'Comfortable'], ['compact', 'Compact']], 'List spacing'))}
    ${row('Small sidebar', 'Show only covers in your library.', toggle('sidebarCollapsed', settings.sidebarCollapsed, 'Small sidebar'))}
    ${row('Animations', 'Always off when your device asks for reduced motion.', toggle('motion', settings.motion, 'Animations'))}`],
  home: ['Home', ({ store }) => {
    const on = store.shelves ?? DEFAULT_SHELVES;
    return `<p class="set-intro">Pick the genres you want on your home page. They appear in the order you pick them.</p>
      <div class="chips">${GENRES.map((g) => `
        <button class="chip big" data-act="toggle-shelf" data-value="${g.id}" aria-pressed="${on.includes(g.id)}">${on.includes(g.id) ? icon('check', 16) : icon('plus', 16)}${esc(g.title)}</button>`).join('')}</div>`;
  }],
  data: ['Your data', ({ store, events }) => `
    <p class="set-intro">Everything here stays on this device. There is no Beatnova server, no account sync and no tracking: your library and listening data are yours, and home recommendations are worked out from them locally.</p>
    ${row('Back up your library', `${plural(store.liked.size, 'liked song')}, ${plural(store.playlists.length, 'playlist')}, ${plural(store.savedAlbums.size, 'album')} and ${plural(store.followedArtists.size, 'artist')}, as one file.`, '<button class="btn" data-act="export">Download backup</button>')}
    ${row('Restore a backup', 'Adds what is in the file. Nothing you have now is removed.', '<button class="btn" data-act="import">Choose file</button>')}
    ${row('Listening data', `${plural(events?.count ?? 0, 'event')} (plays, skips, likes, searches) recorded for this profile, used only for home recommendations on this device.`, `<button class="btn" data-act="export-events" ${events?.count ? '' : 'disabled'}>Download listening data</button>`)}
    ${row('Listening history', `${plural(store.recents.length, 'song')} remembered on this device. Clearing also removes the listening data above.`, `<button class="btn" data-act="clear-history" ${store.recents.length || events?.count ? '' : 'disabled'}>Clear history</button>`)}
    ${row('Empty your library', 'Removes every like, playlist, album, artist, history entry and listening event from this profile.', '<button class="btn btn-danger" data-act="clear-library">Empty library</button>')}`],
  shortcuts: ['Shortcuts', () => `<dl class="keys">${SHORTCUTS.map(([key, what]) => `<div><dt>${what}</dt><dd><kbd>${esc(key)}</kbd></dd></div>`).join('')}</dl>`],
  diagnostics: ['Diagnostics', ({ catalog }) => {
    const entries = diagnostics.list().slice(-12).reverse();
    const { available, mode } = catalog.ytmStatus();
    return `
    <p class="set-intro">If a song will not play, run the check, then copy the log and send it. It shows exactly which stage failed (search, stream client, probe) and never contains tokens or stream links.</p>
    ${row('YouTube Music connection', available ? `Available (${esc(mode)}). Full songs only.` : 'Not available here — use the desktop app.', '<button class="btn" data-act="diag-test">Run check</button>')}
    ${row('Diagnostics log', `${entries.length ? `${diagnostics.list().length} entries recorded on this device.` : 'Nothing recorded yet.'}`, '<span><button class="btn" data-act="copy-diagnostics">Copy log</button> <button class="btn" data-act="clear-diagnostics">Clear</button></span>')}
    ${entries.length ? `<pre class="diag-log">${esc(entries.map((e) => `${new Date(e.at).toLocaleTimeString()} ${e.ok ? 'OK' : 'FAIL'} ${e.stage}${e.detail ? ` — ${e.detail}` : ''}`).join('\n'))}</pre>` : ''}`;
  }],
  about: ['About', () => `
    ${row(`Beatnova ${VERSION}`, 'Free and open source, under the MIT license. No ads and no tracking.', '__TAURI_INTERNALS__' in window
      ? `<span class="note">${REPO.replace('https://', '')}</span>`
      : `<a class="btn" href="${REPO}" target="_blank" rel="noopener">View source</a>`)}
    ${row('Where the music comes from', 'Every full song, album, chart and genre comes from YouTube Music; lyrics from LRCLIB. Beatnova is not affiliated with any of them.', '')}`],
};
export const SETTINGS_SECTIONS = Object.keys(sections);

export function settings(ctx, { id }) {
  const current = sections[id] ? id : 'account';
  return `
    <div class="page settings">
      <h1>Settings</h1>
      <nav class="set-nav" aria-label="Settings">${Object.entries(sections).map(([key, [label]]) => `
        <a class="chip" href="#/settings/${key}" ${key === current ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>
      <section aria-label="${sections[current][0]}">${sections[current][1](ctx)}</section>
    </div>`;
}
