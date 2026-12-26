/**
 * A world's files as one moment in its queue holds them, for a far rebuild that runs outside the queue: the manifest,
 * and every region file it lists (the world grid's, each structure grid's, their prop overlays') hard-linked into a
 * folder beside the far cache. A staged write puts a new file in place by renaming it over the old one, so a link
 * keeps the bytes the manifest named while commands and compile batches go on writing the world: the rebuild reads a
 * grid whole at one revision. Linking costs a directory entry a file, no bytes copied.
 */
import { copyFileSync, linkSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORLD_GRID_ID } from '@thirdlight/voxel';
import { gridFolder, manifestBytes, propsFolder, VOXEL_WORLD_MANIFEST, type VoxelWorldManifest } from './voxel-world-manifest';

/** The folder a world's far rebuild reads its snapshot from (one at a time a world: its rebuilds run one after another). */
export function farSnapshotDir(farDir: string): string {
  return `${farDir}.follow`;
}

/** The files `m` lists, by folder (relative to the world's folder). */
function listedFiles(m: VoxelWorldManifest): Array<readonly [string, readonly string[]]> {
  const out: Array<readonly [string, readonly string[]]> = [[gridFolder(WORLD_GRID_ID), m.regions]];
  if (m.props !== undefined) out.push([propsFolder(WORLD_GRID_ID), m.props.regions]);
  for (const g of m.grids) {
    out.push([gridFolder(g.id), g.regions]);
    if (g.props !== undefined) out.push([propsFolder(g.id), g.props.regions]);
  }
  return out;
}

/**
 * Links the world's listed region files into `into` (emptied first) and writes `m` beside them. Call it in the world's
 * queue, where the manifest on disk is `m` but for its revision: the rebuild records the one `m` names. Answers the
 * number of files.
 */
export function snapshotWorld(worldDir: string, m: VoxelWorldManifest, into: string): number {
  rmSync(into, { recursive: true, force: true });
  mkdirSync(into, { recursive: true });
  const place = (from: string, to: string): void => {
    try {
      linkSync(from, to);
    } catch (e) {
      // A listed file missing stays missing (the rebuild reads it as the world does); another file system (a cache
      // folder mounted elsewhere) gets the bytes copied.
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      copyFileSync(from, to);
    }
  };
  writeFileSync(join(into, VOXEL_WORLD_MANIFEST), manifestBytes(m));
  let n = 1;
  for (const [folder, names] of listedFiles(m)) {
    if (names.length === 0) continue;
    mkdirSync(join(into, folder), { recursive: true });
    for (const name of names) {
      place(join(worldDir, folder, name), join(into, folder, name));
      n++;
    }
  }
  return n;
}
