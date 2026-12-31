// Reusable markup. Everything interactive carries data-act="name", and
// every name has a handler in src/actions.js (test/actions.test.js checks
// that, so a control that does nothing fails the build).

import { esc, artUrl, fmtTime } from './html.js';
import { icon } from './icons.js';

export const link = {
  artist: (id) => `#/artist/${encodeURIComponent(id)}`,
  album: (id) => `#/album/${encodeURIComponent(id)}`,
  playlist: (id) => `#/playlist/${encodeURIComponent(id)}`,
  genre: (id) => `#/genre/${encodeURIComponent(id)}`,
  search: (q) => `#/search/${encodeURIComponent(q)}`,
};

export function art(url, { size = 300, cls = '', fallback = 'music', eager = false } = {}) {
  const src = artUrl(url, size);
  return `<span class="art ${cls}">${icon(fallback, 28)}${src ? `<img src="${esc(src)}" alt="" ${eager ? '' : 'loading="lazy"'} draggable="false" />` : ''}</span>`;
}

/** Playlist cover: a 2x2 mosaic once there are four different covers. */
export function playlistArt(playlist, options = {}) {
  const covers = [...new Set(playlist.tracks.map((t) => t.artwork).filter(Boolean))];
  if (covers.length < 4) return art(covers[0], options);
  const size = Math.ceil((options.size ?? 300) / 2);
  return `<span class="art mosaic ${options.cls ?? ''}">${covers.slice(0, 4)
    .map((c) => `<img src="${esc(artUrl(c, size))}" alt="" loading="lazy" draggable="false" />`).join('')}</span>`;
}

export const likedArt = (cls = '') => `<span class="art liked-art ${cls}">${icon('heartFill', 28)}</span>`;

const playPause = (size) => `<span class="i-play">${icon('play', size)}</span><span class="i-pause">${icon('pause', size)}</span>`;
export { playPause };

// Without an artist page to open, the name searches for the artist.
export const artistLink = (t) => `<a href="${t.artistId ? link.artist(t.artistId) : link.search(t.artist)}">${esc(t.artist)}</a>`;

export function likeButton(ctx, track, size = 20) {
  const on = ctx.store.isLiked(track.id);
  return `<button class="icon-btn like" data-act="like" data-like="${esc(track.id)}" aria-pressed="${on}" aria-label="${on ? 'Remove from' : 'Add to'} liked songs">
    <span class="i-off">${icon('heart', size)}</span><span class="i-on">${icon('heartFill', size)}</span></button>`;
}

export function trackRow(ctx, track, index, listId, { number = index + 1, cover = true, album = true } = {}) {
  const time = fmtTime(track.durationMs);
  return `
    <div class="row ${cover ? '' : 'no-cover'} ${album ? '' : 'no-album'}" role="listitem" data-track="${esc(track.id)}" data-list="${listId}" data-index="${index}">
      <button class="row-play" data-act="play-list" aria-label="Play ${esc(track.title)}">
        <span class="row-num">${number}</span><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>${playPause(18)}
      </button>
      ${cover ? art(track.artwork, { size: 96, cls: 'row-art' }) : ''}
      <div class="row-main"><div class="row-title">${esc(track.title)}</div>
        <div class="row-sub">${artistLink(track)}</div></div>
      ${album ? `<div class="row-album">${track.albumId && track.album ? `<a href="${link.album(track.albumId)}">${esc(track.album)}</a>` : esc(track.album)}</div>` : ''}
      ${likeButton(ctx, track, 18)}
      <span class="row-time">${time}</span>
      <button class="icon-btn row-more" data-act="track-menu" aria-haspopup="menu" aria-label="More options for ${esc(track.title)}">${icon('more', 18)}</button>
    </div>`;
}

export function trackList(ctx, tracks, meta = {}, options = {}) {
  const id = ctx.list(tracks, meta);
  return `<div class="rows" role="list">${tracks.map((t, i) => trackRow(ctx, t, i, id, options)).join('')}</div>`;
}

export function trackCard(ctx, track, index, listId, { rank = false } = {}) {
  return `
    <article class="card" data-track="${esc(track.id)}" data-list="${listId}" data-index="${index}">
      <button class="card-art" data-act="play-list" aria-label="Play ${esc(track.title)} by ${esc(track.artist)}">
        ${art(track.artwork)}${rank ? `<b class="rank">${index + 1}</b>` : ''}<span class="fab">${playPause(22)}</span>
      </button>
      <div class="card-title">${esc(track.title)}</div>
      <div class="card-sub">${artistLink(track)}</div>
    </article>`;
}

export function trackCards(ctx, tracks, meta, options) {
  const id = ctx.list(tracks, meta);
  return tracks.map((t, i) => trackCard(ctx, t, i, id, options)).join('');
}

/** Album / artist / playlist / genre card: opens on click, plays on the button. */
export function entityCard({ type, id, href, title, sub = '', cover, round = false }) {
  return `
    <article class="card ${round ? 'round' : ''}">
      <a class="card-art" href="${href}" aria-label="${esc(title)}" tabindex="-1">${cover}</a>
      ${entityPlay(type, id, title, 'fab')}
      <a class="card-title" href="${href}">${esc(title)}</a>
      <div class="card-sub">${esc(sub)}</div>
    </article>`;
}

export const entityPlay = (type, id, title, cls, size = 22) => `
  <button class="${cls}" data-act="play-entity" data-type="${type}" data-id="${esc(id)}" data-source="${esc(`${type}:${id}`)}" data-name="${esc(title)}" aria-label="Play ${esc(title)}">${playPause(size)}</button>`;

export const albumCard = (a, sub) => entityCard({
  type: 'album', id: a.id, href: link.album(a.id), title: a.name, sub, cover: art(a.artwork, { fallback: 'disc' }),
});
export const artistCard = (a) => entityCard({
  type: 'artist', id: a.id, href: link.artist(a.id), title: a.name, sub: a.subscribers || 'Artist', cover: art(a.artwork, { fallback: 'user' }), round: true,
});

export function shelf(title, cards, { href = '', note = '' } = {}) {
  return `
    <section class="section">
      <div class="section-head">
        <h2>${href ? `<a href="${href}">${esc(title)}</a>` : esc(title)}</h2>${note ? `<span class="note">${esc(note)}</span>` : ''}
        <div class="shelf-nav">
          ${href ? `<a class="show-all" href="${href}">Show all</a>` : ''}
          <button class="icon-btn" data-act="shelf-back" aria-label="Scroll ${esc(title)} back">${icon('chevronLeft', 18)}</button>
          <button class="icon-btn" data-act="shelf-forward" aria-label="Scroll ${esc(title)} forward">${icon('chevronRight', 18)}</button>
        </div>
      </div>
      <div class="shelf">${cards}</div>
    </section>`;
}

/** Page header for anything with a cover. */
export function header({ cover, type, title, sub = '', about = '', round = false }) {
  const length = title.length > 34 ? 'long' : title.length > 18 ? 'medium' : 'short';
  return `
    <header class="page-head ${round ? 'round' : ''}">
      ${cover}
      <div><div class="page-type">${esc(type)}</div><h1 class="${length}">${esc(title)}</h1>
        ${about ? `<p class="about">${esc(about)}</p>` : ''}<p class="page-sub">${sub}</p></div>
    </header>`;
}

export function empty(iconName, title, body, action = '') {
  return `<div class="empty">${icon(iconName, 40)}<h2>${esc(title)}</h2><p>${esc(body)}</p>${action}</div>`;
}

export const skeleton = {
  cards: () => `<div class="shelf">${'<div class="card"><div class="bone art"></div><div class="bone line"></div><div class="bone line short"></div></div>'.repeat(8)}</div>`,
  rows: () => `<div class="rows">${'<div class="row-bone"><div class="bone"></div><div class="bone line"></div></div>'.repeat(8)}</div>`,
  page: () => `<div class="page-head"><div class="bone art"></div><div><div class="bone line title"></div><div class="bone line short"></div></div></div>${skeleton.rows()}`,
};
