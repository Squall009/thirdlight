import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { diskSaveBackend, saveFileOf } from './disk-saves';

let root: string;
let folder: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'tl-saves-'));
  folder = join(root, 'saves');
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const KEYS = ['server:slot:1:meta', 'server:slot:1:body', 'server:slot:1:thumb', 'server:slot:2:meta'];

describe('saves on disk', () => {
  it('keep each slot in a file of its own, made with the first save', async () => {
    const saves = diskSaveBackend(folder);
    expect(await saves.read(KEYS)).toEqual([null, null, null, null]);
    expect(readdirSync(root)).toEqual([]);
    await saves.write({ 'server:slot:1:meta': '{"title":"One"}', 'server:slot:1:body': '{"doc":1}' }, ['server:slot:1:thumb']);
    await saves.write({ 'server:slot:2:meta': '{"title":"Two"}' }, []);
    expect(readdirSync(folder).sort()).toEqual([saveFileOf('server', 1), saveFileOf('server', 2)]);
    expect(await diskSaveBackend(folder).read(KEYS)).toEqual(['{"title":"One"}', '{"doc":1}', null, '{"title":"Two"}']);
    // What is written again takes the place of what was there; what is taken away goes, a file with nothing left too.
    await saves.write({ 'server:slot:1:body': '{"doc":2}' }, ['server:slot:2:meta']);
    expect(await saves.read(KEYS)).toEqual(['{"title":"One"}', '{"doc":2}', null, null]);
    expect(readdirSync(folder)).toEqual([saveFileOf('server', 1)]);
  });

  it('say so when a file is no save, and leave the save before when a write was cut short', async () => {
    const saves = diskSaveBackend(folder);
    await saves.write({ 'server:slot:1:body': 'whole' }, []);
    const file = join(folder, saveFileOf('server', 1));
    // What a crash in the middle of the next write leaves behind.
    writeFileSync(`${file}.new`, '{"bo');
    expect(await saves.read(['server:slot:1:body'])).toEqual(['whole']);
    writeFileSync(file, readFileSync(file, 'utf8').slice(0, 8));
    await expect(saves.read(['server:slot:1:body'])).rejects.toThrow();
    writeFileSync(file, '[1, 2]');
    await expect(saves.read(['server:slot:1:body'])).rejects.toThrow('server-slot-1.json is no save of this server');
    await saves.write({ 'server:slot:1:body': 'anew' }, []);
    expect(await saves.read(['server:slot:1:body'])).toEqual(['anew']);
  });

  it('take no key that leads out of the folder', async () => {
    const saves = diskSaveBackend(folder);
    for (const key of ['../x:body', 'server:slot:1', 'a/b:meta', ':meta', 'server:slot:1:body/../x']) await expect(saves.read([key]), key).rejects.toThrow('no key of a save');
  });
});
