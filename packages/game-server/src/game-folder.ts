/**
 * An exported game opened from its folder on disk: the plain web export, as
 * it is served to browsers. The server reads what the simulation needs of it
 * (the manifest, the catalog, the scenes, the compiled scripts); the models,
 * pictures and sounds are only there for the players' own copies.
 *
 * Every file is read by a path the manifest or the catalog names, and checked
 * against its row before it is used, as a page does it.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { openRuntimeContent, type GamePageManifest, type RuntimeContent, type SceneCatalogIo, type ShippedVoxelPortsOptions } from '@thirdlight/game-host';

/** A path the build's documents name: plain names between slashes, never a way out of the folder. */
const BUILD_PATH = /^(?!\.{1,2}(?:\/|$))[A-Za-z0-9._-]+(?:\/(?!\.{1,2}(?:\/|$))[A-Za-z0-9._-]+)*$/;

/** A game's folder as the server runs it. */
export interface GameFolder {
  readonly root: string;
  readonly content: RuntimeContent<GamePageManifest>;
  /** The start scene's document, checked against the manifest. */
  readonly scene: unknown;
  /** The voxel worlds the build ships. */
  readonly voxelWorlds: ShippedVoxelPortsOptions['worlds'];
  readonly io: SceneCatalogIo;
  /** Import one compiled script by its manifest path. */
  importModule(path: string): Promise<unknown>;
}

/** Node's own SHA-256: a build's files can be large. */
const hashOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** The absolute path of a build file (throws on a path that is not one of a build's). */
export function buildFilePath(root: string, path: string): string {
  if (!BUILD_PATH.test(path)) throw new Error(`"${path.slice(0, 120)}" is not a path of a build`);
  return resolve(root, path);
}

async function read(root: string, path: string): Promise<ArrayBuffer> {
  const bytes = await readFile(buildFilePath(root, path));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Open an exported game's folder. Throws with a line for the operator when it is not one, or a file of it changed. */
export async function openGameFolder(folder: string): Promise<GameFolder> {
  const root = resolve(folder);
  const io: SceneCatalogIo = { read: (path) => read(root, path), sha256Hex: (bytes) => Promise.resolve(hashOf(bytes)) };
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder().decode(await io.read('manifest.json')));
  } catch (e) {
    throw new Error(`there is no exported game in ${root}: ${e instanceof Error ? e.message : String(e)}`);
  }
  const content = await openRuntimeContent<GamePageManifest>(doc, io);
  const sceneBytes = new Uint8Array(await io.read('scene.json'));
  if (hashOf(sceneBytes) !== content.manifest.sceneDigest) throw new Error('scene.json is not the one this build was made with');
  return {
    root,
    content,
    scene: JSON.parse(new TextDecoder().decode(sceneBytes)),
    voxelWorlds: (content.manifest as unknown as { voxelWorlds?: ShippedVoxelPortsOptions['worlds'] }).voxelWorlds ?? [],
    io,
    importModule: (path) => import(/* @vite-ignore */ pathToFileURL(buildFilePath(root, path)).href),
  };
}
