/**
 * A file of the game folder a command names by its path from there (finished
 * blocks, a list of plants): read as it is, never one outside the folder.
 */
import { readFileSync, realpathSync } from 'node:fs';
import { join, sep } from 'node:path';
import { projectPath } from './heightmap-source';
import { refuse, type VoxelWorldError } from './voxel-world-answers';

/** The file's bytes, or the refusal at `at`: `code` where the folder does not hold it; `what` says what the file is. */
export function readGameFile(gameDir: string, file: unknown, what: string, code: 'boxes_unreadable' | 'plants_unreadable', at: string): { readonly ok: true; readonly file: string; readonly bytes: Uint8Array } | { readonly ok: false; readonly error: VoxelWorldError } {
  if (!projectPath(file)) return refuse('invalid_request', 'validation', `file is the path of ${what} in the game folder (relative, \`/\` between names, no \`..\` or hidden name)`, at);
  try {
    const path = realpathSync(join(gameDir, ...file.split('/')));
    if (!path.startsWith(realpathSync(gameDir) + sep)) return refuse(code, 'validation', `${file} is not inside the game folder`, at);
    return { ok: true, file, bytes: readFileSync(path) };
  } catch {
    return refuse(code, 'validation', `${file} is not in the game folder`, at);
  }
}
