import { esc } from '../ui/html.js';
import { icon } from '../ui/icons.js';
import { waveMask } from '../ui/waveform.js';
import { GENRES, COUNTRIES, getGenre } from '../catalog.js';
import {
  art, link, shelf, skeleton, trackList, trackCards, artistCard, albumCard, empty, entityPlay, header,
} from '../ui/components.js';

function browse({ store }) {
  return `
    <div class="page">
      ${store.searches.length ? `
        <section class="section"><div class="section-head"><h2>Recent searches</h2>
          <button class="text-btn" data-act="clear-searches">Clear all</button></div>
          <div class="chips">${store.searches.map((q) => `
            <span class="chip split"><a href="${link.search(q)}">${esc(q)}</a><button data-act="remove-search" data-value="${esc(q)}" aria-label="Forget ${esc(q)}">${icon('x', 14)}</button></span>`).join('')}</div>
        </section>` : ''}
      <section class="section"><div class="section-head"><h2>Browse by genre</h2></div>
        <div class="genres">${GENRES.map((g) => `
          <a class="genre" href="${link.genre(g.id)}"><span>${esc(g.title)}</span><i style='--mask:${waveMask(g.id, 22)}'></i></a>`).join('')}</div>
      </section>
    </div>`;
}

const FILTERS = [['all', 'All'], ['songs', 'Songs'], ['artists', 'Artists'], ['albums', 'Albums']];

function results(ctx, query, { songs, artists, albums }) {
  if (!songs.length && !artists.length && !albums.length) {
    return empty('search', `Nothing found for “${query}”`, 'Check the spelling, or try just the artist or the song title.');
  }
  const f = ctx.state.searchFilter;
  const meta = { key: `search:${query}`, label: `Search: ${query}` };
  const all = f === 'all';
  const top = artists[0];
  const topSong = songs[0];
  const best = top
    ? `<a href="${link.artist(top.id)}">${art(top.artwork, { cls: 'round', fallback: 'user' })}<h3>${esc(top.name)}</h3></a><p>Artist</p>${entityPlay('artist', top.id, top.name, 'fab', 24)}`
    : topSong ? `${art(topSong.artwork)}<h3>${esc(topSong.title)}</h3><p>${esc(topSong.artist)}</p>` : '';
  const parts = [];
  if (all && best && songs.length) {
    parts.push(`<div class="top-split">
      <section><h2>Top result</h2><div class="top-result">${best}</div></section>
      <section><h2>Songs</h2>${trackList(ctx, songs.slice(0, 5), meta, { album: false })}</section></div>`);
  }
  if (f === 'songs') parts.push(songs.length ? trackList(ctx, songs, meta) : none('songs', query));
  if (f === 'artists') parts.push(artists.length ? `<div class="grid">${artists.map(artistCard).join('')}</div>` : none('artists', query));
  if (f === 'albums') parts.push(albums.length ? `<div class="grid">${albums.map((a) => albumCard(a, albumSub(a))).join('')}</div>` : none('albums', query));
  if (all && artists.length) parts.push(shelf('Artists', artists.map(artistCard).join('')));
  if (all && albums.length) parts.push(shelf('Albums', albums.map((a) => albumCard(a, albumSub(a))).join('')));
  if (all && songs.length > 5) parts.push(`<section class="section"><div class="section-head"><h2>More songs</h2></div>${trackList(ctx, songs.slice(5, 15), meta)}</section>`);
  return parts.join('');
}
const none = (what, query) => empty('search', `No ${what} for “${query}”`, 'Try one of the other tabs.');
const albumSub = (a) => [a.year, a.artist].filter(Boolean).join(' · ');

export function search(ctx, { id: query }) {
  if (!query?.trim()) return browse(ctx);
  return `
    <div class="page">
      <div class="chips" role="group" aria-label="Show">${FILTERS.map(([f, label]) => `
        <button class="chip" data-act="search-filter" data-value="${f}" aria-pressed="${ctx.state.searchFilter === f}">${label}</button>`).join('')}</div>
      ${ctx.slot(`search:${query}`, () => ctx.catalog.search(query), (found) => results(ctx, query, found), skeleton.rows)}
    </div>`;
}

export function charts(ctx) {
  const { country } = ctx.settings;
  const key = `chart:${country}`;
  return `
    <div class="page">
      ${header({ cover: '<span class="art swatch big"><b>50</b></span>', type: 'Charts', title: 'Top 50', sub: `Full songs trending now · ${esc(COUNTRIES[country] ?? 'your country')}` })}
      <div class="actions">${entityPlay('chart', country, 'Top 50', 'play-big', 26)}
        <button class="icon-btn" data-act="shuffle-entity" data-type="chart" data-id="${country}" data-name="Top 50" aria-label="Shuffle Top 50">${icon('shuffle')}</button>
        <label class="select"><span>Country</span><select data-change="country">${Object.entries(COUNTRIES).map(([c, label]) =>
          `<option value="${c}" ${c === country ? 'selected' : ''}>${label}</option>`).join('')}</select></label></div>
      ${ctx.slot(key, () => ctx.catalog.chart(country), (tracks) => (tracks.length
        ? trackList(ctx, tracks, { key, label: 'Top 50' })
        : empty('charts', 'No chart for this country today', 'Pick another country above.')), skeleton.rows)}
      ${ctx.slot('videos', () => ctx.catalog.videos(), (sections) => sections.map((s) =>
        shelf(s.title, trackCards(ctx, s.tracks, { key: `videos:${s.title}`, label: s.title }))).join(''), () => '')}
    </div>`;
}

export function genre(ctx, { id }) {
  const g = getGenre(id);
  if (!g) return empty('music', 'That genre does not exist', 'It may have been renamed.', '<a class="btn btn-primary" href="#/search">Browse genres</a>');
  const meta = { key: `genre:${id}`, label: g.title };
  return `
    <div class="page">
      ${header({ cover: `<span class="art swatch big"><b>${esc(g.title.charAt(0))}</b></span>`, type: 'Genre', title: g.title, sub: g.artists ? `Featuring ${esc(g.artists.slice(0, 4).join(', '))}` : 'Full songs, most popular first' })}
      <div class="actions">${entityPlay('genre', id, g.title, 'play-big', 26)}
        <button class="icon-btn" data-act="shuffle-entity" data-type="genre" data-id="${id}" data-name="${esc(g.title)}" aria-label="Shuffle ${esc(g.title)}">${icon('shuffle')}</button></div>
      ${ctx.slot(meta.key, () => ctx.catalog.genre(id), (tracks) => trackList(ctx, tracks, meta), skeleton.rows)}
    </div>`;
}
