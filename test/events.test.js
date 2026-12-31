import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventLog, summarize, eventsKey, MAX_EVENTS } from '../src/events.js';
import { memoryStorage } from '../src/store.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const song = (id, artist = 'Artist', extra = {}) => ({
  id, title: `Song ${id}`, artist, artistId: `artist:${artist}`,
  album: `Album ${id}`, albumId: `album:${id}`, artwork: 'https://example.com/a.jpg',
  durationMs: 200_000, provider: 'ytmusic', isPreview: false, ...extra,
});

test('events record, persist per profile, and reload', () => {
  const storage = memoryStorage();
  const log = new EventLog(storage, eventsKey('p1'), { now: () => NOW });
  log.record('play_started', { track: song('1') });
  log.record('like', { track: song('1') });
  log.record('search', { query: '  rapper name ' });
  log.record('artist_view', { artistId: 'artist:Artist' });
  assert.equal(log.count, 4);
  assert.equal(log.events[2].query, 'rapper name');

  const reloaded = new EventLog(storage, eventsKey('p1'), { now: () => NOW });
  assert.equal(reloaded.count, 4);
  // Another profile has its own log: nothing leaks across.
  assert.equal(new EventLog(storage, eventsKey('p2')).count, 0);
});

test('unusable events are dropped, never stored', () => {
  const log = new EventLog(memoryStorage(), eventsKey('p1'), { now: () => NOW });
  assert.equal(log.record('play_started', {}), null);
  assert.equal(log.record('search', { query: '   ' }), null);
  assert.equal(log.record('nonsense', { track: song('1') }), null);
  assert.equal(log.record('like', { track: { id: 'x', provider: 'local' } }), null);
  assert.equal(log.count, 0);
});

test('event log is capped and prunes the oldest', () => {
  const log = new EventLog(memoryStorage(), eventsKey('p1'), { now: () => NOW, max: 5 });
  for (let i = 0; i < 8; i += 1) log.record('search', { query: `q${i}` });
  assert.equal(log.count, 5);
  assert.equal(log.events[0].query, 'q3');
  assert.ok(MAX_EVENTS >= 1000);
});

test('export is JSON with the events; clear empties storage', () => {
  const storage = memoryStorage();
  const log = new EventLog(storage, eventsKey('p1'), { now: () => NOW });
  log.record('play_completed', { track: song('1'), listenedMs: 200_000 });
  const data = JSON.parse(log.exportJSON());
  assert.equal(data.format, 'beatnova-listening-data');
  assert.equal(data.events.length, 1);
  assert.equal(data.events[0].type, 'play_completed');
  log.clear();
  assert.equal(log.count, 0);
  assert.equal(storage.getItem(eventsKey('p1')), null);
  assert.equal(new EventLog(storage, eventsKey('p1')).count, 0);
});

test('corrupt storage loads as an empty log', () => {
  const storage = memoryStorage();
  storage.setItem(eventsKey('p1'), '{not json');
  assert.equal(new EventLog(storage, eventsKey('p1')).count, 0);
});

test('cold start: no plays, no recommendations, nothing faked', () => {
  for (const events of [[], null, [{ type: 'search', at: NOW, query: 'x' }]]) {
    const data = summarize(events, { now: NOW });
    assert.equal(data.hasData, false);
    assert.deepEqual(data.continueListening, []);
    assert.deepEqual(data.topTracks, []);
    assert.equal(data.becauseArtist, null);
  }
});

test('ranking: completions and likes beat starts, skips count against', () => {
  const events = [
    { type: 'play_started', at: NOW - DAY, track: song('a', 'Alpha') },
    { type: 'play_completed', at: NOW - DAY, track: song('a', 'Alpha'), listenedMs: 200_000 },
    { type: 'like', at: NOW - DAY, track: song('a', 'Alpha') },
    { type: 'play_started', at: NOW - DAY, track: song('b', 'Beta') },
    { type: 'skip', at: NOW - DAY, track: song('b', 'Beta'), listenedMs: 5_000 },
    { type: 'play_started', at: NOW - DAY, track: song('c', 'Beta') },
    { type: 'play_completed', at: NOW - DAY, track: song('c', 'Beta'), listenedMs: 200_000 },
  ];
  const data = summarize(events, { now: NOW });
  assert.equal(data.hasData, true);
  assert.equal(data.topTracks[0].id, 'a');
  assert.ok(!data.topTracks.some((t) => t.id === 'b'), 'skipped song is not a top track');
  assert.equal(data.becauseArtist, 'Alpha');
  assert.equal(data.topArtists[0].name, 'Alpha');
  assert.equal(data.topArtists[0].id, 'artist:Alpha');
});

test('top tracks are this week; the because seed falls back to all time', () => {
  const events = [
    { type: 'play_completed', at: NOW - 30 * DAY, track: song('old', 'Old Favorite'), listenedMs: 200_000 },
    { type: 'like', at: NOW - 30 * DAY, track: song('old', 'Old Favorite') },
  ];
  const data = summarize(events, { now: NOW });
  assert.deepEqual(data.topTracks, []);
  assert.equal(data.becauseArtist, 'Old Favorite');
});

test('continue listening: unfinished first, then recent plays, deduped', () => {
  const events = [
    { type: 'play_started', at: NOW - 3 * DAY, track: song('done') },
    { type: 'play_completed', at: NOW - 3 * DAY, track: song('done'), listenedMs: 200_000 },
    { type: 'play_started', at: NOW - DAY, track: song('half') },
    { type: 'skip', at: NOW - DAY, track: song('half'), listenedMs: 40_000 },
  ];
  const data = summarize(events, { now: NOW });
  assert.deepEqual(data.continueListening.map((t) => t.id), ['half', 'done']);
});

test('jump back in: recent albums and playlists from events', () => {
  const events = [
    { type: 'play_started', at: NOW - DAY, track: song('1') },
    { type: 'playlist_add', at: NOW, track: song('2'), playlistId: 'pl-1', playlistName: 'Mix' },
  ];
  const data = summarize(events, { now: NOW });
  assert.equal(data.recentAlbums[0].id, 'album:1');
  assert.deepEqual(data.recentPlaylists, [{ id: 'pl-1', name: 'Mix' }]);
});

test('events never store stream URLs or preview flags', () => {
  const log = new EventLog(memoryStorage(), eventsKey('p1'), { now: () => NOW });
  log.record('play_started', { track: song('p', 'A', { isPreview: true, provider: 'itunes', streamUrl: 'https://example.com/p.m4a' }) });
  log.record('play_started', { track: song('f', 'A', { streamUrl: 'https://example.com/expires' }) });
  assert.equal(log.events[0].track.streamUrl, undefined);
  assert.equal(log.events[0].track.isPreview, false);
  assert.equal(log.events[1].track.streamUrl, undefined);
});
