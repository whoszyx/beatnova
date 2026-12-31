import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseArtistItems,
  parseAlbumItems,
  rankArtists,
  parseArtistPage,
  parseAlbumPage,
  parseExploreSections,
  parseLyricsText,
  youtubeMusicProvider,
  YtmUnavailableError,
} from '../src/providers/youtube-music.js';

// Fixtures mirror youtubei.js 18.3 shapes: MusicResponsiveListItem
// (name/title strings, thumbnails getter, thumbnail MusicThumbnail),
// MusicTwoRowItem (title/subtitle Text objects, thumbnail array),
// MusicCarouselShelf (header.title Text), MusicShelf (title Text).

const text = (value) => ({ text: value, runs: [{ text: value }] });
const thumbs = (slug) => [
  { url: `https://i.ytimg.com/${slug}/small.jpg`, width: 60, height: 60 },
  { url: `https://i.ytimg.com/${slug}/big.jpg`, width: 400, height: 400 },
];

test('parseArtistItems: responsive + two-row items, non-artists dropped', () => {
  const artists = parseArtistItems([
    {
      id: 'UCsaad',
      item_type: 'artist',
      name: 'Saad Lamjarred',
      subscribers: '15.2M subscribers',
      thumbnails: thumbs('saad'),
    },
    {
      id: 'UCbeyonce',
      item_type: 'artist',
      title: text('Beyoncé'),
      subtitle: text('Artist • 30M subscribers'),
      thumbnail: thumbs('beyonce'),
    },
    { id: 'song1', item_type: 'song', title: 'LM3ALLEM' }, // dropped
    { item_type: 'artist', name: 'No id' }, // dropped
    { id: 'UCsaad', item_type: 'artist', name: 'Saad Lamjarred' }, // dupe dropped
    { id: 'UCquiet', item_type: 'artist', name: 'Quiet Act', subscribers: '' },
  ]);
  assert.equal(artists.length, 3);
  assert.deepEqual(artists[0], {
    id: 'UCsaad',
    name: 'Saad Lamjarred',
    artwork: 'https://i.ytimg.com/saad/big.jpg',
    subscribers: '15.2M subscribers',
  });
  assert.equal(artists[1].name, 'Beyoncé');
  assert.equal(artists[1].subscribers, '30M subscribers'); // from subtitle
  assert.match(artists[1].artwork, /big\.jpg/);
  assert.equal(artists[2].subscribers, null);
  assert.equal(artists[2].artwork, null);
  // Shelf / search-result unwrapping + junk input.
  assert.equal(parseArtistItems({ artists: { contents: artists.map((a) => ({ ...a, item_type: 'artist' })) } }).length, 3);
  assert.deepEqual(parseArtistItems(null), []);
  assert.deepEqual(parseArtistItems({}), []);
});

test('parseAlbumItems: author/year from fields and subtitle fallback', () => {
  const albums = parseAlbumItems([
    {
      id: 'MPREb_vida',
      item_type: 'album',
      title: 'Vida',
      author: { name: 'Luis Fonsi', channel_id: 'UCluis' },
      year: '2019',
      thumbnail: { contents: thumbs('vida') }, // MusicThumbnail shape
    },
    {
      id: 'MPREb_30',
      item_type: 'album',
      title: text('30'),
      subtitle: text('Album • Adele • 2021'),
      thumbnail: thumbs('30'),
    },
    {
      id: 'MPREb_single',
      item_type: 'album',
      title: text('New Single'),
      subtitle: text('Single • 2024'),
      thumbnail: [],
    },
    { id: 'UCx', item_type: 'artist', name: 'Not an album' }, // dropped
  ]);
  assert.equal(albums.length, 3);
  assert.deepEqual(albums[0], {
    id: 'MPREb_vida',
    name: 'Vida',
    artwork: 'https://i.ytimg.com/vida/big.jpg',
    artist: 'Luis Fonsi',
    year: '2019',
  });
  assert.equal(albums[1].artist, 'Adele'); // parsed out of the subtitle
  assert.equal(albums[1].year, '2021');
  assert.equal(albums[2].artist, ''); // artist-page single: filled by page parser
  assert.equal(albums[2].year, '2024');
  assert.deepEqual(parseAlbumItems(undefined), []);
});

test('rankArtists: exact normalized first, then startsWith, then includes', () => {
  const ranked = rankArtists([
    { id: '1', name: 'The Beyonce Experience' },
    { id: '2', name: 'Beyoncé Tribute' },
    { id: '3', name: 'Unrelated' },
    { id: '4', name: 'Beyoncé' },
    { id: '5', name: 'beyonce' },
  ], 'Beyonce');
  // Exact (diacritic/case-insensitive) first in original order, then
  // startsWith, then includes, then the rest.
  assert.deepEqual(ranked.map((a) => a.id), ['4', '5', '2', '1', '3']);
  assert.deepEqual(rankArtists(ranked, '  '), ranked); // empty query: untouched copy
  assert.deepEqual(rankArtists(null, 'x'), []);
});

const artistPageFixture = {
  header: {
    title: text('Saad Lamjarred'),
    description: text('Moroccan singer and actor.'),
    thumbnail: { contents: thumbs('saad-header') },
  },
  sections: [
    {
      // MusicShelf: title directly on the section.
      title: text('Top songs'),
      contents: [
        {
          id: 'vid-lm3allem',
          item_type: 'song',
          title: 'LM3ALLEM',
          artists: [{ name: 'Saad Lamjarred', channel_id: 'UCsaad' }],
          album: { id: 'MPREb_x', name: 'Wala Aleik' },
          duration: { text: '3:58', seconds: 238 },
          thumbnails: thumbs('lm3allem'),
        },
        {
          id: 'vid-casablanca',
          item_type: 'song',
          title: 'Casablanca',
          duration: { text: '3:31', seconds: 211 },
          thumbnails: [],
        },
      ],
    },
    {
      // MusicCarouselShelf: header.title + MusicTwoRowItem contents.
      header: { title: text('Albums') },
      contents: [
        {
          id: 'MPREb_wala',
          item_type: 'album',
          title: text('Wala Aleik'),
          subtitle: text('Album • 2013'),
          thumbnail: thumbs('wala'),
        },
      ],
    },
    {
      header: { title: text('Singles & EPs') },
      contents: [
        {
          id: 'MPREb_ensay',
          item_type: 'album',
          title: text('Ensay'),
          subtitle: text('Single • 2019'),
          thumbnail: thumbs('ensay'),
        },
      ],
    },
    {
      header: { title: text('Videos') }, // ignored: not top tracks
      contents: [
        { id: 'vid-clip', item_type: 'video', title: text('Some Clip'), thumbnail: thumbs('clip') },
      ],
    },
    {
      header: { title: text('Fans also like') }, // ignored
      contents: [
        { id: 'UCother', item_type: 'artist', title: text('Other Artist'), thumbnail: thumbs('other') },
      ],
    },
  ],
};

test('parseArtistPage: header, top tracks playable, albums/singles split', () => {
  const page = parseArtistPage(artistPageFixture, 'UCsaad');
  assert.equal(page.id, 'UCsaad');
  assert.equal(page.name, 'Saad Lamjarred');
  assert.equal(page.description, 'Moroccan singer and actor.');
  assert.match(page.artwork, /saad-header\/big\.jpg/);
  assert.equal(page.subscribers, null); // headers do not carry it
  assert.equal(page.topTracks.length, 2);
  const [first, second] = page.topTracks;
  assert.equal(first.id, 'ytmusic:vid-lm3allem');
  assert.equal(first.provider, 'ytmusic');
  assert.equal(first.isPreview, false);
  assert.equal(first.streamUrl, null);
  assert.equal(first.album, 'Wala Aleik');
  assert.equal(first.durationMs, 238000);
  // Missing artist/artwork on a top track fall back to the artist.
  assert.equal(second.artist, 'Saad Lamjarred');
  assert.match(second.artwork, /saad-header\/big\.jpg/);
  assert.deepEqual(page.albums.map((a) => a.name), ['Wala Aleik']);
  assert.equal(page.albums[0].artist, 'Saad Lamjarred'); // filled from page
  assert.equal(page.albums[0].year, '2013');
  assert.deepEqual(page.singles.map((a) => a.name), ['Ensay']);
  assert.equal(page.singles[0].year, '2019');
  // Junk input stays an empty page shape, never throws.
  assert.deepEqual(parseArtistPage(null, 'UCx'), {
    id: 'UCx', name: '', description: '', artwork: null,
    subscribers: null, topTracks: [], albums: [], singles: [],
  });
});

test('parseArtistPage: visual header foreground artwork wins', () => {
  const page = parseArtistPage({
    header: {
      title: text('Visual Artist'),
      thumbnail: thumbs('banner'),
      foreground_thumbnail: thumbs('portrait'),
    },
    sections: [],
  }, 'UCvisual');
  assert.match(page.artwork, /portrait\/big\.jpg/);
  assert.equal(page.description, '');
});

test('parseAlbumPage: detail header fills track artist/album/artwork', () => {
  const page = parseAlbumPage({
    header: {
      title: text('Vida'),
      subtitle: text('Album • 2019'),
      second_subtitle: text('15 songs • 50 minutes'),
      year: '2019',
      author: { name: 'Luis Fonsi', channel_id: 'UCluis' },
      thumbnails: thumbs('vida'),
    },
    contents: [
      {
        id: 'kJQP7kiw5Fk',
        item_type: 'song',
        title: 'Despacito',
        duration: { text: '4:42', seconds: 282 },
        thumbnails: [],
      },
      {
        // Album lists can arrive typed unknown; still a track here.
        id: 'vid2',
        item_type: 'unknown',
        title: 'Échame La Culpa',
        duration: { text: '2:53' },
      },
      { id: 'MPREb_other', item_type: 'album', title: 'Not a track' }, // dropped
    ],
  }, 'MPREb_vida');
  assert.equal(page.id, 'MPREb_vida');
  assert.equal(page.title, 'Vida');
  assert.equal(page.artist, 'Luis Fonsi');
  assert.equal(page.year, '2019');
  assert.match(page.artwork, /vida\/big\.jpg/);
  assert.equal(page.tracks.length, 2);
  assert.equal(page.tracks[0].id, 'ytmusic:kJQP7kiw5Fk');
  assert.equal(page.tracks[0].artist, 'Luis Fonsi');
  assert.equal(page.tracks[0].album, 'Vida');
  assert.match(page.tracks[0].artwork, /vida\/big\.jpg/);
  assert.equal(page.tracks[1].durationMs, 173000); // parsed from "2:53"
});

test('parseAlbumPage: responsive header strapline artist + subtitle year', () => {
  const page = parseAlbumPage({
    header: {
      title: text('30'),
      subtitle: text('Album • 2021 • 12 songs'),
      strapline_text_one: text('Adele'),
      thumbnail: { contents: thumbs('30') },
    },
    contents: [
      { id: 'vid-hello', item_type: 'song', title: 'Hello', artists: [{ name: 'Adele' }] },
    ],
  }, 'MPREb_30');
  assert.equal(page.artist, 'Adele');
  assert.equal(page.year, '2021');
  assert.equal(page.tracks[0].album, '30');
  assert.deepEqual(parseAlbumPage(null, 'MPREb_x').tracks, []);
});

test('parseExploreSections: only playable items, empty sections dropped', () => {
  const sections = parseExploreSections({
    sections: [
      {
        header: { title: text('Trending') },
        contents: [
          {
            id: 'vid-hit',
            item_type: 'video',
            title: text('Big Hit (Official Video)'),
            subtitle: text('Video • Some Artist • 10M views'),
            author: { name: 'Some Artist', channel_id: 'UCsome' },
            thumbnail: thumbs('hit'),
          },
          {
            id: 'vid-song',
            item_type: 'song',
            title: text('A Song'),
            subtitle: text('Song • Other Artist'),
            artists: [{ name: 'Other Artist', channel_id: 'UCother' }],
            thumbnail: thumbs('song'),
          },
          { id: 'MPREb_new', item_type: 'album', title: text('New Album'), thumbnail: thumbs('new') },
          { id: 'VLplaylist', item_type: 'playlist', title: text('A Playlist'), thumbnail: thumbs('pl') },
        ],
      },
      {
        header: { title: text('New releases') },
        contents: [
          { id: 'MPREb_a', item_type: 'album', title: text('Album Only'), thumbnail: thumbs('a') },
        ],
      },
      { header: { title: text('Empty') }, contents: [] },
    ],
  });
  assert.equal(sections.length, 1);
  assert.equal(sections[0].title, 'Trending');
  assert.deepEqual(
    sections[0].tracks.map((t) => t.id),
    ['ytmusic:vid-hit', 'ytmusic:vid-song'],
  );
  assert.equal(sections[0].tracks[0].artist, 'Some Artist');
  assert.match(sections[0].tracks[0].artwork, /hit\/big\.jpg/); // two-row thumbnail array
  assert.deepEqual(parseExploreSections(null), []);
  assert.deepEqual(parseExploreSections({}), []);
});

test('parseLyricsText: shelf description to plain text or null', () => {
  assert.equal(
    parseLyricsText({ description: text('Line one\nLine two'), footer: text('Source: Musixmatch') }),
    'Line one\nLine two',
  );
  assert.equal(parseLyricsText(undefined), null);
  assert.equal(parseLyricsText({ description: text('  ') }), null);
  assert.equal(parseLyricsText('  plain  '), 'plain');
});

test('provider guards: empty input never hits network', async () => {
  assert.deepEqual(await youtubeMusicProvider.searchGrouped('  '), {
    artists: [], albums: [], songs: [],
  });
  assert.equal(await youtubeMusicProvider.getLyricsText(''), null);
  await assert.rejects(youtubeMusicProvider.getArtistPage(''), /Artist id is required/);
  await assert.rejects(youtubeMusicProvider.getAlbumPage(null), /Album id is required/);
});
