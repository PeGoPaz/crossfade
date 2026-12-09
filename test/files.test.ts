import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';

import { saveJson, saveText } from '../src/files.ts';

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'crossfade-files-'));
}

describe('writing files', () => {
  test('saveText writes the text to the file', async () => {
    const dir = await tempDir();
    const file = join(dir, 'out.txt');
    await saveText(file, 'hello');
    assert.equal(await readFile(file, 'utf8'), 'hello');
  });

  test('saveText replaces an existing file', async () => {
    const dir = await tempDir();
    const file = join(dir, 'out.txt');
    await writeFile(file, 'old');
    await saveText(file, 'new');
    assert.equal(await readFile(file, 'utf8'), 'new');
  });

  test('saveText leaves no draft behind', async () => {
    const dir = await tempDir();
    const file = join(dir, 'out.txt');
    await saveText(file, 'hello');
    assert.deepEqual(await readdir(dir), ['out.txt']);
  });

  test('saveText makes the file readable and writable only by the owner', async () => {
    const dir = await tempDir();
    const file = join(dir, 'out.txt');
    await saveText(file, 'hello');
    const mode = (await stat(file)).mode & 0o777;
    assert.equal(mode & 0o600, 0o600);
    assert.equal(mode & 0o077, 0);
  });

  test('saveJson writes the data pretty-printed with a trailing newline', async () => {
    const dir = await tempDir();
    const file = join(dir, 'out.json');
    await saveJson(file, { a: 1, b: [2, 3] });
    assert.equal(await readFile(file, 'utf8'), '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}\n');
  });
});
