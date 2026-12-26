/**
 * A server's saves on disk: one file a slot in the saves folder, holding what
 * the save service keeps of the slot (its facts, the save, its picture)
 * together. A save is written beside the old one and put in its place when it
 * is whole, so a power cut in the middle leaves the save before.
 */
import { open, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';

import type { ProjectSaveBackend } from '@thirdlight/game-host';
import { isPlainObject } from '@thirdlight/shared';

/** A key of the save service: what it belongs to and, behind the last colon, which part of it. */
const KEY = /^([A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)*):([a-z]+)$/;

/** The file a key's value is in, and its name there. */
function placeOf(key: string): { readonly file: string; readonly part: string } {
  const [, of, part] = KEY.exec(key) ?? [];
  if (of === undefined || part === undefined) throw new Error(`"${key}" is no key of a save`);
  return { file: `${of.replaceAll(':', '-')}.json`, part };
}

/** The file a slot is kept in (`namespace`: whose saves they are). */
export const saveFileOf = (namespace: string, slot: number): string => `${namespace}-slot-${slot}.json`;

/** Saves in a folder (made with the first save). */
export function diskSaveBackend(folder: string): ProjectSaveBackend {
  const read = async (file: string): Promise<Record<string, string>> => {
    let text: string;
    try {
      text = await readFile(join(folder, file), 'utf8');
    } catch (e) {
      if ((e as { code?: unknown }).code === 'ENOENT') return {};
      throw e;
    }
    const kept: unknown = JSON.parse(text);
    if (!isPlainObject(kept) || !Object.values(kept).every((v) => typeof v === 'string')) throw new Error(`${file} is no save of this server`);
    return kept as Record<string, string>;
  };
  const write = async (file: string, kept: Record<string, string>): Promise<void> => {
    const path = join(folder, file);
    if (Object.keys(kept).length === 0) return rm(path, { force: true });
    await mkdir(folder, { recursive: true });
    const f = await open(`${path}.new`, 'w');
    try {
      await f.writeFile(JSON.stringify(kept));
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(`${path}.new`, path);
  };
  return {
    kind: 'files',
    read: async (keys) => {
      const files = new Map<string, Record<string, string>>();
      const out: (string | null)[] = [];
      for (const { file, part } of keys.map(placeOf)) {
        if (!files.has(file)) files.set(file, await read(file));
        out.push(files.get(file)![part] ?? null);
      }
      return out;
    },
    write: async (puts, removes) => {
      const files = new Map<string, Record<string, string>>();
      const of = async (file: string): Promise<Record<string, string>> => {
        // A file that cannot be read is replaced: nothing of it is of use.
        if (!files.has(file)) files.set(file, await read(file).catch(() => ({})));
        return files.get(file)!;
      };
      for (const [key, value] of Object.entries(puts)) {
        const { file, part } = placeOf(key);
        (await of(file))[part] = value;
      }
      for (const { file, part } of removes.map(placeOf)) delete (await of(file))[part];
      for (const [file, kept] of files) await write(file, kept);
    },
  };
}
