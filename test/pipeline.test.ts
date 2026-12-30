/**
 * The whole move on a made-up YouTube Music: a library file goes through
 * crossfade match, review and import one after another, each step reading
 * the file the step before it saved, the way a person runs them.
 */

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import type { AlbumSearch } from '../src/albums.ts';
import { CredentialStore } from '../src/credentials.ts';
import { importMatches } from '../src/import.ts';
import type { Library } from '../src/library.ts';
import { matchLibrary, type Search } from '../src/match.ts';
import { parseMatches } from '../src/matches.ts';
import type { Writer } from '../src/plan.ts';
import { review } from '../src/review.ts';
import type { AlbumCandidate, Candidate } from '../src/score.ts';
import type { YouTubeLibraryContents } from '../src/ytmusic/library.ts';

const LIBRARY: Library = {
  format: 'crossfade-library',
  version: 1,
  source: 'yandex-music',
  exportedAt: '2026-11-03T17:00:00Z',
  tracks: [
    { id: '1', title: 'Группа крови', artists: ['Кино'], durationMs: 285_000 },
    { id: '2', title: 'Прованс', artists: ['Ёлка'], durationMs: 215_000 },
    {
      id: '3',
      title: 'Smells Like Teen Spirit',
      version: 'Live',
      artists: ['Nirvana'],
      durationMs: 318_000,
    },
    { id: '4', title: 'Демо', artists: ['Мой друг'], durationMs: 180_000 },
  ],
  // As Yandex lists them: newest first.
  liked: [
    { track: '2', likedAt: '2025-06-01T10:00:00Z' },
    { track: '1', likedAt: '2024-01-01T10:00:00Z' },
    { track: '3' },
  ],
  playlists: [{ id: '1003', title: 'Дорога', tracks: ['1', '3', '4'] }],
  albums: [{ id: '7', title: 'Группа крови', artists: ['Кино'], year: 1988 }],
};

const song = (id: string, title: string, artists: string[], durationMs: number): Candidate => ({
  id,
  title,
  artists,
  durationMs,
  kind: 'song',
});

const KINO = song('k1', 'Группа крови', ['Кино'], 285_000);
const YOLKA: Candidate = {
  id: 'y1',
  title: 'Ёлка - Прованс (Official Video)',
  artists: ['ЁлкаVEVO'],
  durationMs: 216_000,
  kind: 'video',
};
const READING = song('n1', 'Smells Like Teen Spirit (Live at Reading)', ['Nirvana'], 299_000);
const PARAMOUNT = song(
  'n2',
  'Smells Like Teen Spirit (Live at the Paramount)',
  ['Nirvana'],
  301_000,
);
const ALBUM: AlbumCandidate = {
  browseId: 'MPREkino',
  playlistId: 'OLAKkino',
  title: 'Группа крови',
  artists: ['Кино'],
  year: 1988,
};

/** What each search on YouTube Music gives; anything else finds nothing. */
const SONGS: Record<string, Candidate[]> = {
  'song: Кино Группа крови': [KINO],
  'video: Ёлка Прованс': [YOLKA],
  // Two live recordings, neither sure: a person decides.
  'song: Nirvana Smells Like Teen Spirit Live': [READING, PARAMOUNT],
};

/**
 * YouTube Music with a library of its own: searches answer from SONGS,
 * reading gives what the library holds now, and the writer changes it, so
 * a second import sees what the first one did.
 */
function youtubeMusic() {
  const searched: string[] = [];
  const search: Search = async (text, kind) => {
    searched.push(`${kind}: ${text}`);
    return SONGS[`${kind}: ${text}`] ?? [];
  };
  const albumSearch: AlbumSearch = async (text) => {
    searched.push(`album: ${text}`);
    return text === 'Кино Группа крови' ? [ALBUM] : [];
  };

  const known = new Map<string, Candidate>();
  for (const candidate of Object.values(SONGS).flat()) known.set(candidate.id, candidate);
  const songOf = (id: string) => known.get(id) ?? assert.fail(`no such song ${id}`);
  const contents: YouTubeLibraryContents = { liked: [], playlists: [], albums: [] };
  const done: string[] = [];
  const writer: Writer = {
    like: async (videoId) => {
      done.push(`like ${videoId}`);
      contents.liked.push(songOf(videoId));
    },
    createPlaylist: async (title, _description, videoIds) => {
      done.push(`create "${title}" ${videoIds.join(',')}`);
      contents.playlists.push({ id: 'PLnew', title, items: videoIds.map(songOf) });
      return 'PLnew';
    },
    addToPlaylist: async (playlistId, videoIds) => {
      done.push(`add ${playlistId} ${videoIds.join(',')}`);
      const playlist = contents.playlists.find((p) => p.id === playlistId);
      playlist?.items.push(...videoIds.map(songOf));
    },
    saveAlbum: async (playlistId) => {
      done.push(`save ${playlistId}`);
      assert.equal(playlistId, ALBUM.playlistId);
      contents.albums.push({ id: ALBUM.browseId, title: ALBUM.title, artists: ALBUM.artists });
    },
  };
  return { search, albumSearch, searched, writer, done, contents };
}

async function setup(t: { after: (fn: () => Promise<void>) => void }) {
  const base = await mkdtemp(join(tmpdir(), 'crossfade-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const libraryFile = join(base, 'library.json');
  const matchesFile = join(base, 'matches.json');
  await writeFile(libraryFile, JSON.stringify(LIBRARY));

  const store = new CredentialStore(join(base, 'config'));
  await store.save('youtube-music', { cookie: 'SAPISID=test', authUser: '0' });
  const deps = { store, clock: { now: () => 0, sleep: async () => {} }, fetch };
  const youtube = youtubeMusic();

  let out: string[] = [];
  let err: string[] = [];
  const io = { out: (s: string) => out.push(s), err: (s: string) => err.push(s) };
  /** What the step printed, and a clean slate for the next one. */
  const printed = () => {
    const lines = { out, err };
    out = [];
    err = [];
    return lines;
  };
  /** Types the answers in turn; a question past the last one fails the test. */
  function answers(list: string[]) {
    return async () => list.shift() ?? assert.fail('crossfade asked one question too many');
  }

  const runMatch = () =>
    matchLibrary(libraryFile, matchesFile, false, io, deps, youtube.search, youtube.albumSearch);
  const runReview = (typed: string[]) => review(libraryFile, matchesFile, io, answers(typed));
  const runImport = (dryRun: boolean, typed: string[] = []) =>
    importMatches(libraryFile, matchesFile, dryRun, io, deps, {
      whoAmI: async () => 'Test Account',
      readExisting: async () => structuredClone(youtube.contents),
      writer: youtube.writer,
      ask: answers(typed),
    });
  const saved = async () => parseMatches(await readFile(matchesFile, 'utf8'));

  return { youtube, printed, runMatch, runReview, runImport, saved, matchesFile };
}

describe('moving a library from start to finish', () => {
  test('match saves a decision for every track and album, and a dry run plans from them', async (t) => {
    const { youtube, printed, runMatch, runImport, saved, matchesFile } = await setup(t);

    assert.equal(await runMatch(), 0);
    assert.deepEqual(printed().out, [
      `Saved ${matchesFile}: 2 matched, 1 to review, 1 not found on YouTube Music.`,
      'Matched 1 of 1 album.',
      'Next: crossfade review',
    ]);
    // Videos only where songs gave nothing sure, and the album once.
    assert.deepEqual(youtube.searched, [
      'song: Кино Группа крови',
      'song: Ёлка Прованс',
      'video: Ёлка Прованс',
      'song: Nirvana Smells Like Teen Spirit Live',
      'video: Nirvana Smells Like Teen Spirit Live',
      'song: Мой друг Демо',
      'video: Мой друг Демо',
      'album: Кино Группа крови',
    ]);

    const matches = await saved();
    const statuses = Object.fromEntries(
      Object.entries(matches.tracks).map(([id, entry]) => [id, entry.status]),
    );
    assert.deepEqual(statuses, { '1': 'matched', '2': 'matched', '3': 'review', '4': 'missing' });
    assert.equal(matches.albums?.['7']?.status, 'matched');

    assert.equal(await runImport(true), 0);
    assert.deepEqual(printed().out, [
      'Signed in to YouTube Music as Test Account.',
      'Would like 2 songs (0 liked already).',
      'Would save 1 album (0 saved already).',
      'Would create the playlist "Дорога" with 1 song (2 without a match).',
      'Left out: 1 track to review (crossfade review), 1 not on YouTube Music.',
      'Nothing was changed: this was a dry run.',
    ]);
    assert.deepEqual(youtube.done, []);
  });

  test('after review and import, a dry run finds nothing left to add', async (t) => {
    const { youtube, printed, runMatch, runReview, runImport, saved } = await setup(t);
    assert.equal(await runMatch(), 0);
    printed();

    // The Reading recording is the one that was liked.
    assert.equal(await runReview(['1']), 0);
    assert.match(printed().out.at(-1) ?? '', /Chose 1 match, .*Nothing left to review\.$/);
    const chosen = (await saved()).tracks['3'];
    assert.equal(chosen?.status, 'matched');
    assert.equal(chosen?.status === 'matched' && chosen.match.candidate.id, READING.id);

    assert.equal(await runImport(false, ['y']), 0);
    assert.deepEqual(printed().out, [
      'Signed in to YouTube Music as Test Account.',
      'Would like 3 songs (0 liked already).',
      'Would save 1 album (0 saved already).',
      'Would create the playlist "Дорога" with 2 songs (1 without a match).',
      'Left out: 0 tracks to review (crossfade review), 1 not on YouTube Music.',
      'Done. Run "crossfade import --dry-run" to check that nothing is left.',
    ]);
    // Oldest like first, so the newest ends up on top.
    assert.deepEqual(youtube.done, [
      'like n1',
      'like k1',
      'like y1',
      'save OLAKkino',
      'create "Дорога" k1,n1',
    ]);

    assert.equal(await runImport(true), 0);
    assert.deepEqual(printed().out, [
      'Signed in to YouTube Music as Test Account.',
      'Would like 0 songs (3 liked already).',
      'Would save 0 albums (1 saved already).',
      'Would add 0 songs to your playlist "Дорога" (2 there already, 1 without a match).',
      'Left out: 0 tracks to review (crossfade review), 1 not on YouTube Music.',
      'Nothing to add: YouTube Music has it all.',
    ]);
    assert.equal(youtube.done.length, 5);
  });
});
