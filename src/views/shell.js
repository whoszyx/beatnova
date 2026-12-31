// The frame around every page: sidebar, top bar, player bar, side panel
// and the full screen player.

import { esc } from '../ui/html.js';
import { icon, logo } from '../ui/icons.js';
import { art, artistLink, likeButton, playPause } from '../ui/components.js';
import { parsePlainLyrics } from '../lyrics.js';
import { avatar } from './auth.js';

const NAV = [['home', 'Home', '#/home'], ['search', 'Explore', '#/search'], ['charts', 'Charts', '#/charts']];
const navLinks = (extra = []) => [...NAV, ...extra].map(([name, label, href]) => `
  <a class="nav-item" data-nav="${name}" href="${href}" title="${label}">${icon(name, 22)}<span>${label}</span></a>`).join('');

const btn = (act, iconName, label, attrs = '', size = 20) =>
  `<button class="icon-btn" data-act="${act}" aria-label="${label}" title="${label}" ${attrs}>${icon(iconName, size)}</button>`;

const transport = (big) => `
  <div class="transport">
    ${`<button class="icon-btn" data-act="shuffle" data-on="shuffle" aria-pressed="false" aria-label="Shuffle" title="Shuffle">${icon('shuffle', 20)}</button>`}
    ${btn('prev', 'prev', 'Previous', '', big ? 28 : 22)}
    <button class="play-btn" data-act="toggle" data-main-play aria-label="Play">${playPause(big ? 30 : 22)}<span class="spinner"></span></button>
    ${btn('next', 'next', 'Next', '', big ? 28 : 22)}
    <button class="icon-btn" data-act="repeat" data-on="repeat" aria-pressed="false" aria-label="Repeat" title="Repeat"><span class="i-all">${icon('repeat', 20)}</span><span class="i-one">${icon('repeatOne', 20)}</span></button>
  </div>`;
const wave = `
  <div class="seek"><time data-now>0:00</time>
    <div class="wave" data-wave role="slider" tabindex="0" aria-label="Position in song" aria-valuemin="0" aria-valuemax="0" aria-valuenow="0"><i></i></div>
    <time data-total>0:00</time></div>`;

const sleepButton = `<button class="icon-btn" data-act="sleep-menu" data-on="sleep" aria-pressed="false" aria-haspopup="menu" aria-label="Sleep timer" title="Sleep timer">${icon('moon', 20)}</button>`;

export const shell = () => `
  <div class="layout" id="layout">
    <aside class="sidebar">
      <div class="brand"><a href="#/home" aria-label="Beatnova home">${logo(32)}<b>Beatnova</b></a>
        <button class="icon-btn" data-act="toggle-sidebar" aria-label="Resize sidebar" title="Resize sidebar">${icon('panel', 20)}</button></div>
      <nav aria-label="Main">${navLinks()}</nav>
      <div class="library" id="library"></div>
    </aside>
    <div class="main" id="main">
      <header class="topbar">
        ${btn('back', 'chevronLeft', 'Back')}${btn('forward', 'chevronRight', 'Forward')}
        <label class="searchbox">${icon('search', 20)}
          <input id="search" data-input="search" type="search" placeholder="Songs, artists or albums" autocomplete="off" spellcheck="false" aria-label="Search" />
          <kbd>/</kbd></label>
        <button class="icon-btn theme-toggle" data-act="toggle-theme" aria-label="Switch to White theme" title="Switch to White theme">${icon('contrast', 20)}</button>
        <button class="profile-btn" id="profile-btn" data-act="profile-menu" aria-haspopup="menu" aria-label="Your profile"></button>
      </header>
      <main id="view" tabindex="-1"></main>
    </div>
    <aside class="panel" id="panel" aria-label="Now playing" hidden></aside>
    <footer class="player" aria-label="Player">
      <div class="now" data-now-playing></div>
      <div class="center">${transport(false)}${wave}</div>
      <div class="extras">
        ${sleepButton}
        <button class="icon-btn" data-act="panel" data-value="lyrics" data-on="lyrics" aria-pressed="false" aria-label="Lyrics" title="Lyrics">${icon('lyrics', 20)}</button>
        <button class="icon-btn" data-act="panel" data-value="queue" data-on="queue" aria-pressed="false" aria-label="Queue" title="Queue">${icon('queue', 20)}</button>
        <div class="volume"><button class="icon-btn" data-act="mute" data-mute aria-label="Mute" title="Mute"></button>
          <input type="range" data-input="volume" min="0" max="1" step="0.01" aria-label="Volume" /></div>
        ${btn('open-stage', 'expand', 'Full screen player')}
      </div>
    </footer>
    <nav class="tabs" aria-label="Main">${navLinks([['library', 'Library', '#/library']])}</nav>
  </div>`;

export const profileButton = (profile) => `${avatar(profile)}<span>${esc(profile.name)}</span>`;

export function nowPlaying(ctx) {
  const track = ctx.player.queue.current;
  if (!track) return `<span class="art">${icon('music', 24)}</span><div class="now-text"><b>Nothing playing</b><small>Press play for today’s top songs</small></div>`;
  return `
    <button class="now-art" data-act="open-stage" aria-label="Open full screen player">${art(track.artwork, { size: 128, eager: true })}</button>
    <div class="now-text"><b title="${esc(track.title)}">${esc(track.title)}</b><small>${artistLink(track)}</small></div>
    <span data-list="queue" data-index="${ctx.player.queue.index}">${likeButton(ctx, track)}</span>`;
}

export function lyrics(ctx) {
  const { lyrics: l } = ctx.state;
  const track = ctx.player.queue.current;
  if (!track) return '<p class="nothing">Play a song to see its lyrics.</p>';
  if (!l || l.status === 'loading') return '<p class="nothing">Looking for the lyrics…</p>';
  if (l.status === 'error') return '<p class="nothing">The lyrics did not load.</p><button class="btn" data-act="retry-lyrics">Try again</button>';
  if (l.status === 'empty') return '<p class="nothing">No lyrics for this song yet.</p>';
  const lines = l.synced
    ? l.synced.map((line, i) => `<button class="line" data-act="lyric-seek" data-value="${line.timeMs}" data-line="${i}" dir="auto">${esc(line.text || '…')}</button>`).join('')
    : parsePlainLyrics(l.plain).map((text) => `<p class="line plain" dir="auto">${esc(text)}</p>`).join('');
  return `${lines}<p class="note">Lyrics from ${esc(l.source)}</p>`;
}

const queueRow = (ctx, { track, pos }) => `
  <div class="q-row" draggable="true" data-pos="${pos}" data-track="${esc(track.id)}">
    <button class="q-play" data-act="queue-play" data-value="${pos}" aria-label="Play ${esc(track.title)}">${art(track.artwork, { size: 96 })}<span>${icon('play', 18)}</span></button>
    <div class="row-main"><div class="row-title">${esc(track.title)}</div><div class="row-sub">${artistLink(track)}</div></div>
    <button class="icon-btn" data-act="queue-menu" data-value="${pos}" aria-haspopup="menu" aria-label="More options for ${esc(track.title)}">${icon('more', 18)}</button>
  </div>`;

function queueTab(ctx) {
  const { queue, source } = ctx.player;
  const items = queue.upcoming();
  if (!items.length) return '<p class="nothing">Your queue is empty. Play something, or choose Add to queue in any song menu.</p>';
  const now = items.find((i) => i.isCurrent);
  const later = items.filter((i) => i.pos > queue.index);
  return `
    ${now ? `<h3>Now playing${source?.label ? ` <small>from ${esc(source.label)}</small>` : ''}</h3>${queueRow(ctx, now)}` : ''}
    ${later.length ? `<h3>Next up <button class="text-btn" data-act="queue-clear">Clear</button></h3>${later.slice(0, 100).map((i) => queueRow(ctx, i)).join('')}`
      : `<p class="nothing">${ctx.settings.autoplay ? 'Nothing queued. Beatnova will continue with similar songs.' : 'Nothing else queued.'}</p>`}`;
}

export function panel(ctx) {
  const tab = ctx.state.panel;
  const track = ctx.player.queue.current;
  return `
    <div class="panel-head">
      <div class="seg" role="group" aria-label="Side panel">${[['queue', 'Queue'], ['lyrics', 'Lyrics']].map(([value, label]) => `
        <button data-act="panel-tab" data-value="${value}" aria-pressed="${tab === value}">${label}</button>`).join('')}</div>
      ${btn('close-panel', 'x', 'Close panel')}</div>
    <div class="panel-body ${tab}" ${tab === 'lyrics' ? 'data-lyrics' : ''}>
      ${tab === 'lyrics' && track ? `<div class="panel-song">${art(track.artwork, { size: 600, eager: true })}<b>${esc(track.title)}</b><small>${artistLink(track)}</small></div>` : ''}
      ${tab === 'lyrics' ? lyrics(ctx) : queueTab(ctx)}
    </div>`;
}

export function stage(ctx) {
  const track = ctx.player.queue.current;
  return `
    <div class="stage-top"><span>${ctx.player.source?.label ? `Playing from <b>${esc(ctx.player.source.label)}</b>` : ''}</span><div>${sleepButton}${btn('panel', 'queue', 'Queue', 'data-value="queue"', 22)}${btn('close-stage', 'chevronDown', 'Close full screen player', '', 26)}</div></div>
    <div class="stage-main">
      <div class="stage-song">${art(track?.artwork, { size: 800, eager: true })}
        <div class="stage-title"><div><h2>${esc(track?.title ?? 'Nothing playing')}</h2><p>${track ? artistLink(track) : ''}</p></div>
          ${track ? `<span data-list="queue" data-index="${ctx.player.queue.index}">${likeButton(ctx, track, 26)}<button class="icon-btn" data-act="track-menu" aria-haspopup="menu" aria-label="More options">${icon('more', 24)}</button></span>` : ''}</div>
        ${wave}${transport(true)}</div>
      <div class="stage-lyrics" data-lyrics>${lyrics(ctx)}</div>
    </div>`;
}
