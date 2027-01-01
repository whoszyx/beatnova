import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInternetArchiveResults, selectArchiveAudioFile } from '../src/providers/archive.js';

test('Internet Archive parser maps public audio items', () => {
  const tracks = parseInternetArchiveResults({
    response: { docs: [
      { identifier: 'demo-audio', title: 'Demo Session', creator: ['DJ Example'], collection: ['opensource_audio'] },
      { title: 'Missing identifier' },
    ] },
  });
  assert.equal(tracks.length, 1);
  assert.deepEqual(tracks[0], {
    id: 'archive:demo-audio',
    provider: 'archive',
    title: 'Demo Session',
    artist: 'DJ Example',
    album: 'opensource_audio',
    artwork: null,
    durationMs: null,
    streamUrl: null,
    isPreview: false,
    sourceUrl: 'https://archive.org/details/demo-audio',
    archiveIdentifier: 'demo-audio',
  });
});

test('Internet Archive selects a playable audio file', () => {
  const file = selectArchiveAudioFile({ files: [
    { name: 'demo_meta.xml', format: 'Metadata' },
    { name: 'demo.mp3', format: 'VBR MP3', size: '20' },
    { name: 'demo.flac', format: 'Flac', size: '100' },
  ] });
  assert.equal(file.name, 'demo.mp3');
  assert.equal(selectArchiveAudioFile({ files: [] }), null);
});
