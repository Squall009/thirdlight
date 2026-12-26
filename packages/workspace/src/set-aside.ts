/**
 * Files on their way out of a project: renamed into a folder of their own
 * first, deleted after that.
 *
 * Deleting thousands of folders takes seconds, and everybody the backend
 * serves would wait. Renaming them takes milliseconds, so what goes leaves
 * its place within one turn of the event loop, where nothing can ask for it
 * in between, and is deleted a file at a time in the background. A process
 * that ends before that is done leaves the folder, and the project's next
 * open deletes it (`deleteSetAside`).
 */
import { mkdirSync, promises, readdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

import { errnoOf } from './write';

const PREFIX = 'set-aside-';
/** Tells the folders one process makes apart. */
let made = 0;

export class SetAside {
  private readonly dir: string;
  /** What cannot be renamed into it (a cache folder that is a link to another disk): deleted where it is. */
  private readonly inPlace: string[] = [];
  private taken = 0;

  constructor(thirdlightDir: string) {
    this.dir = join(thirdlightDir, `${PREFIX}${process.pid}-${Date.now().toString(36)}-${(made += 1)}`);
  }

  /** Takes a file or folder out of its place. False: it is not there any more, or another program has it open (Windows). */
  take(path: string): boolean {
    try {
      mkdirSync(this.dir, { recursive: true });
      renameSync(path, join(this.dir, String(this.taken)));
    } catch (e) {
      if (errnoOf(e) !== 'EXDEV') return false;
      this.inPlace.push(path);
    }
    this.taken += 1;
    return true;
  }

  /** Deletes everything taken. What cannot be deleted now is tried again at the next open. */
  async delete(): Promise<void> {
    for (const path of this.inPlace) await remove(path);
    await deleteOneByOne(this.dir);
  }
}

const remove = (path: string): Promise<void> => promises.rm(path, { recursive: true, force: true }).catch(() => undefined);

/** One entry after the other: a file somebody asks for meanwhile waits for one of them at most, not for all. */
async function deleteOneByOne(dir: string): Promise<void> {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) await remove(join(dir, name));
  await remove(dir);
}

/** Deletes what an earlier process set aside and did not get to delete. */
export async function deleteSetAside(thirdlightDir: string): Promise<void> {
  let names: string[];
  try {
    names = readdirSync(thirdlightDir).filter((n) => n.startsWith(PREFIX));
  } catch {
    return;
  }
  for (const name of names) await deleteOneByOne(join(thirdlightDir, name));
}
