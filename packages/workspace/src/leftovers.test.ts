/**
 * What nothing uses any more, found and removed on real files: a stored copy
 * the scene, undo, redo or a document on disk still names stays, and so does
 * one from the last day; what was made of a content that is gone, or in a way
 * no record says, leaves the import cache, and what was assembled of several
 * files goes with the first of them; nothing goes before somebody agreed, and
 * from then on it goes by itself at the next open.
 */
import type { Leftovers, RemovedLeftovers } from '@thirdlight/project-model';
import { glbBytes } from '@thirdlight/shared';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { openWorkspaceService } from './service';
import { DECAL_PAGE_IMPORTER, defaultWriteOps, importKeyOfConverted, SLOT_ARRAY_IMPORTER, type ImportKey, type StageInspector, type WorkspaceService, type WriteOps } from './index';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const sha = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const DAY_MS = 86_400_000;
const PID = 'game';
const MODEL = {
  importRecipe: { profile: 'gltf-glb', recipeVersion: 1, toolchain: { three: '0.186.0' }, extensions: [] },
  metrics: { nodes: 1, meshes: 1, primitives: 1, materials: 0, images: 0, textures: 0, vertices: 3, triangles: 0, animations: 0, animationChannels: 0, clipDurationMs: 0, decodedGeometryBytes: 36, decodedImageBytes: 0 },
};
const TEXTURE = { importRecipe: { profile: 'image', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } }, metrics: { format: 'png', width: 64, height: 64, decodedBytes: 16384 } };
const stubInspector: StageInspector = () => {
  throw new Error('not used');
};

/** A model of one point set (`x` tells two apart). */
function pointsGlb(x: number): Uint8Array {
  const floats = [x, 0, 0, 1, 0, 0, 0, 0, 1];
  const gltf = { asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'Tuft', mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3' }], bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 36 }], buffers: [{ byteLength: 36 }] };
  return glbBytes(JSON.stringify(gltf), new Uint8Array(new Float32Array(floats).buffer));
}

/** Everything under a folder (and it) as if written two days ago. */
function age(path: string, days = 2): void {
  if (statSync(path).isDirectory()) for (const n of readdirSync(path)) age(join(path, n), days);
  const at = new Date(Date.now() - days * DAY_MS);
  utimesSync(path, at, at);
}

let seq = 0;
type Result = { ok: boolean; createdId?: string; error?: { code: string; message: string } };

/** A game folder with one project, its service opened again at will. */
class Game {
  readonly folder: string;
  readonly dir: string;
  service: WorkspaceService;
  private readonly data: string;

  constructor(tag: string) {
    const base = join(tmpdir(), `tl-leftovers-${tag}-${process.pid}-${Date.now().toString(36)}-${roots.length}`);
    roots.push(base);
    this.data = join(base, 'data');
    this.folder = join(base, 'game');
    this.dir = join(this.folder, 'thirdlight');
    mkdirSync(this.data, { recursive: true });
    this.service = this.start();
    expect(this.service.createProjectInFolder(this.folder, PID, 'Game').ok).toBe(true);
  }

  private start(ops?: WriteOps): WorkspaceService {
    return openWorkspaceService({ root: this.data, assetInspector: stubInspector, fileWatch: false, ...(ops !== undefined ? { ops } : {}) });
  }

  restart(ops?: WriteOps): void {
    this.service.close();
    this.service = this.start(ops);
    // The first question opens the project.
    this.revision();
  }

  revision(): number {
    return (this.service.query({ op: 'queryProject', projectId: PID }) as unknown as { revision: number }).revision;
  }

  run(op: string, args: Record<string, unknown>): Result {
    seq += 1;
    return this.service.runCommand({ op, projectId: PID, expectedRevision: this.revision(), requestId: `req-${(0x1ef0000 + seq).toString(16).padStart(32, '0')}`, origin: { kind: 'mcp', clientId: 'vitest' }, args }) as unknown as Result;
  }

  ok(op: string, args: Record<string, unknown>): Result {
    const r = this.run(op, args);
    expect(r.ok, `${op} ${JSON.stringify(r).slice(0, 600)}`).toBe(true);
    return r;
  }

  asset(kind: 'model' | 'texture', assetId: string, bytes: Uint8Array, more: Record<string, unknown> = {}): void {
    if (more['convertedFrom'] === undefined && more['sourcePath'] === undefined) expect(this.service.holdAssetBytes(PID, bytes).ok).toBe(true);
    this.ok('publishAsset', { mode: 'create', assetId, kind, displayName: assetId, sourceDigest: sha(bytes), sourceByteLength: bytes.length, ...(kind === 'model' ? MODEL : TEXTURE), importedAt: '2026-10-11T10:00:00Z', ...more });
  }

  /** A stored buffer of `n` copies in a row; its digest. */
  buffer(n: number): string {
    const bytes = new Uint8Array(new Float32Array(Array.from({ length: n }, (_, i) => [i, 0, 0, 0, 0, 0, 1, 1, 1, 1]).flat()).buffer);
    expect(this.service.publishBlob(PID, { digest: sha(bytes), byteLength: bytes.length, source: { kind: 'bytes', bytes } }).ok).toBe(true);
    return sha(bytes);
  }

  /** What an importer made, in the cache. */
  made(key: ImportKey, text: string): string {
    const r = this.service.writeImportedArtifact(PID, key, bytesOf(text));
    expect(r.ok, JSON.stringify(r)).toBe(true);
    return sha(text);
  }

  readonly stored = (digest: string): string => join(this.dir, 'sources', 'sha256', digest);
  readonly cached = (digest: string): string => join(this.dir, 'cache', 'imported', digest);
  has(digests: Record<string, string>, at: (digest: string) => string): string[] {
    return Object.keys(digests).filter((k) => existsSync(at(digests[k]!)));
  }

  async leftovers(): Promise<Leftovers> {
    const r = await this.service.leftovers(PID);
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.leftovers;
  }

  async remove(): Promise<RemovedLeftovers> {
    const r = await this.service.removeLeftovers(PID);
    if (!r.ok) throw new Error(JSON.stringify(r));
    return r.removed;
  }
}

/** A game with an object that has copies in a row; `rows` sets how many. */
function scattered(tag: string): { game: Game; rows: (n: number) => string } {
  const game = new Game(tag);
  game.asset('model', 'tuft', pointsGlb(0));
  const id = game.ok('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Grass' }).createdId!;
  return {
    game,
    rows: (n) => {
      const buffer = game.buffer(n);
      game.ok('setComponent', { entityId: id, component: 'instances', value: { asset: { assetId: 'tuft' }, buffer, count: n } });
      return buffer;
    },
  };
}

describe('stored copies', () => {
  it('keeps what the scene, undo and redo name and removes the rest, only when asked; the next open does it by itself', async () => {
    const { game, rows } = scattered('undo');
    const copies = { first: rows(1), second: rows(2), third: rows(3), unused: game.buffer(9) };
    game.ok('undo', {});
    age(game.dir);

    // The scene has the second, undo the first, redo the third.
    expect(await game.leftovers()).toMatchObject({ agreedAt: null, stored: { files: 1, bytes: 9 * 40 }, converted: { files: 0, bytes: 0 }, pictures: { files: 0, items: [] } });
    // A look removes nothing, and neither does an open nobody agreed for.
    expect(await game.service.removeLeftoversAtOpen(PID)).toBeNull();
    expect(game.has(copies, game.stored)).toEqual(['first', 'second', 'third', 'unused']);

    expect(await game.remove()).toEqual({ stored: { files: 1, bytes: 9 * 40 }, converted: { files: 0, bytes: 0 } });
    expect(game.has(copies, game.stored)).toEqual(['first', 'second', 'third']);
    game.ok('redo', {});
    game.ok('undo', {});
    game.ok('undo', {});
    game.ok('redo', {});
    expect((await game.leftovers()).agreedAt).toMatch(/^\d{4}-/);

    // Opened again there is no undo: the scene's own copy is all that is used.
    game.restart();
    age(game.dir);
    expect(await game.service.removeLeftoversAtOpen(PID)).toMatchObject({ ok: true, removed: { stored: { files: 2 } } });
    expect(game.has(copies, game.stored)).toEqual(['second']);
    // Once an open.
    expect(await game.service.removeLeftoversAtOpen(PID)).toBeNull();
    // What was taken out is deleted, not kept elsewhere.
    expect(readdirSync(join(game.dir, '.thirdlight')).filter((n) => n.startsWith('set-aside-'))).toEqual([]);
    game.service.dispose();
  });

  it('keeps a copy of the last day, and one published again counts as new', async () => {
    const { game } = scattered('age');
    const copies = { fresh: game.buffer(4), again: game.buffer(5), old: game.buffer(6) };
    age(game.stored(copies.again));
    age(game.stored(copies.old));
    game.buffer(5);
    expect(await game.remove()).toMatchObject({ stored: { files: 1 } });
    expect(game.has(copies, game.stored)).toEqual(['fresh', 'again']);
    game.service.dispose();
  });

  it('reads the documents the project did not take in, and leaves everything while one cannot be read or a change waits', async () => {
    const { game, rows } = scattered('documents');
    rows(1);
    const copies = { left: game.buffer(4), recovery: game.buffer(5), byHand: game.buffer(6), unused: game.buffer(7) };
    writeFileSync(join(game.dir, 'scenes', 'old-level.json'), JSON.stringify({ anything: { buffer: copies.left } }));
    mkdirSync(join(game.dir, '.thirdlight', 'recovery'), { recursive: true });
    writeFileSync(join(game.dir, '.thirdlight', 'recovery', 'scene-20261011T100000Z-aaaaaaaa.json'), `{"buffer":"${copies.recovery}"}`);
    age(game.dir);

    // A document that cannot be read may name anything.
    let broken = true;
    game.restart({
      ...defaultWriteOps,
      readFile: (p) => {
        if (broken && p.endsWith('old-level.json')) throw Object.assign(new Error('no'), { code: 'EACCES' });
        return defaultWriteOps.readFile(p);
      },
    });
    expect(await game.service.removeLeftovers(PID)).toMatchObject({ ok: false, error: { code: 'path_rejected', message: expect.stringContaining('scenes/old-level.json could not be read') as string } });
    expect(game.has(copies, game.stored)).toHaveLength(4);
    broken = false;

    // A scene changed outside the editor: what it says now counts, and once the project paused on it nothing goes.
    const scene = join(game.dir, 'scenes', 'scene-main.json');
    writeFileSync(scene, readFileSync(scene, 'utf8').replace(/"buffer": *"[0-9a-f]{64}"/, `"buffer": "${copies.byHand}"`));
    expect(readFileSync(scene, 'utf8')).toContain(copies.byHand);
    expect(await game.leftovers()).toMatchObject({ stored: { files: 1, bytes: 7 * 40 } });
    expect(game.service.checkExternal(PID)).toEqual({ ok: true, pending: true });
    expect(await game.service.removeLeftovers(PID)).toMatchObject({ ok: false, error: { code: 'external_change_unresolved' } });
    expect(game.has(copies, game.stored)).toHaveLength(4);
    expect(game.service.discardExternalState(PID).ok).toBe(true);

    // The pause kept the changed scene for a repair, so its copy stays too.
    expect(await game.remove()).toMatchObject({ stored: { files: 1 } });
    expect(game.has(copies, game.stored)).toEqual(['left', 'recovery', 'byHand']);
    game.service.dispose();
  });

  it('removes the copy of a file that is in the game folder, and keeps the last copy: of a file that is gone, of a conversion the import cache has lost', async () => {
    const game = new Game('legacy');
    const png = bytesOf('png of a wall');
    game.asset('texture', 'wall', png);
    // A project from before files kept both in the stored copies.
    const from = { format: 'glb', sourceDigest: sha('house.glb'), sourceByteLength: 9, sourcePath: 'assets/house.glb', converter: { name: 'texture-extract', version: '1.2' } };
    mkdirSync(join(game.folder, 'assets'), { recursive: true });
    writeFileSync(join(game.folder, 'assets', 'house.glb'), 'house.glb');
    const house = bytesOf('house without its pictures');
    game.made(importKeyOfConverted(from), 'house without its pictures');
    game.asset('model', 'house', house, { convertedFrom: from });
    const copies = { wall: game.buffer(1), house: game.buffer(2) };
    for (const [name, bytes] of [['wall', png], ['house', house]] as const) {
      writeFileSync(game.stored(sha(bytes)), bytes);
      copies[name] = sha(bytes);
    }
    rmSync(game.cached(from.sourceDigest), { recursive: true });
    game.restart();
    age(game.dir);

    // Somebody deleted the picture's file.
    const wall = join(game.folder, 'assets', 'wall.png');
    rmSync(wall);
    await game.remove();
    expect(game.has(copies, game.stored)).toEqual(['wall', 'house']);
    writeFileSync(wall, png);
    await game.remove();
    expect(game.has(copies, game.stored)).toEqual(['house']);
    expect(game.service.readBlob(PID, { assetId: 'house', version: 1 }).ok).toBe(true);
    // Converted again, the cache has it.
    game.made(importKeyOfConverted(from), 'house without its pictures');
    await game.remove();
    expect(game.has(copies, game.stored)).toEqual([]);
    expect(game.service.readBlob(PID, { assetId: 'house', version: 1 }).ok).toBe(true);
    game.service.dispose();
  });
});

describe('converted copies', () => {
  const key = (sourceDigest: string, importer: string, madeOf?: readonly string[], settings: Record<string, unknown> = {}): ImportKey => ({ sourceDigest, importer, importerVersion: '1', settings, ...(madeOf !== undefined ? { madeOf } : {}) });

  it('removes what was made of a content that is gone, and the other ways a file was converted; compiled scripts too', async () => {
    const game = new Game('cache');
    const glb = 'house.glb, first';
    writeFileSync(join(game.folder, 'house.glb'), glb);
    const from = { format: 'glb', sourceDigest: sha(glb), sourceByteLength: glb.length, sourcePath: 'house.glb', converter: { name: 'texture-extract', version: '1.2' }, lods: [0.5] };
    const other = { ...from, lods: [0.25] };
    const used = game.made(importKeyOfConverted(from), 'house with a level of half');
    game.asset('model', 'house', bytesOf('house with a level of half'), { convertedFrom: from });
    const trial = game.made(importKeyOfConverted(other), 'house with a level of a quarter');
    game.made(key(sha(glb), 'asset-pipeline'), 'facts of the file');
    game.made(key(used, 'distance-bricks'), 'bricks of the model');
    game.made(key(trial, 'distance-bricks'), 'bricks of the trial');
    game.made(key(sha('house.glb, before'), 'asset-pipeline'), 'facts of a file that is gone');
    const compiled = join(game.dir, '.thirdlight', 'derived', sha('a script nobody has'), sha('recipe'));
    mkdirSync(compiled, { recursive: true });
    writeFileSync(join(compiled, 'prepared.json'), '{}\n');

    // All of it from today.
    expect((await game.leftovers()).converted).toEqual({ files: 0, bytes: 0 });
    game.restart();
    age(game.dir);
    const found = await game.leftovers();
    expect(found.converted.files).toBe(4);
    expect(await game.remove()).toEqual({ stored: { files: 0, bytes: 0 }, converted: found.converted });
    expect(game.has({ file: sha(glb), used, trial, before: sha('house.glb, before') }, game.cached)).toEqual(['file', 'used']);
    expect(readdirSync(game.cached(sha(glb))).map((n) => n.split('-').slice(0, 2).join('-')).sort()).toEqual(['asset-pipeline', 'texture-extract']);
    expect(game.service.readBlob(PID, { assetId: 'house', version: 1 }).ok).toBe(true);
    expect(existsSync(dirname(compiled))).toBe(false);
    game.service.dispose();
  });

  it('keeps an array and its parts while every layer is used, however it is nested, and drops it with the first that is not', async () => {
    const game = new Game('assembled');
    const [bark, moss] = [bytesOf('bark'), bytesOf('moss')];
    game.asset('texture', 'bark', bark);
    game.asset('texture', 'moss', moss);
    const page = game.made(key(sha('page key'), DECAL_PAGE_IMPORTER, [sha(moss)]), 'a page of moss');
    const pages = game.made(key(sha('pages key'), DECAL_PAGE_IMPORTER, [sha(bark), page]), 'an array of pages');
    const array = game.made(key(sha('array key'), SLOT_ARRAY_IMPORTER, [sha(bark), sha(moss)]), 'an array');
    const plain = game.made(key(sha('bark key'), SLOT_ARRAY_IMPORTER, [sha(bark)]), 'an array of bark');
    for (const d of [array, pages, plain]) game.made(key(d, 'ktx2-parts'), `parts of ${d}`);
    const all = { page: sha('page key'), pages: sha('pages key'), pagesParts: pages, array: sha('array key'), arrayParts: array, plain: sha('bark key'), plainParts: plain };
    game.restart();
    age(game.dir);
    await game.remove();
    expect(game.has(all, game.cached)).toEqual(Object.keys(all));

    // The moss picture changes; its first content is undo's until the project is opened again.
    game.service.holdAssetBytes(PID, bytesOf('moss, greener'));
    game.ok('publishAsset', { mode: 'reimport', assetId: 'moss', sourceDigest: sha('moss, greener'), sourceByteLength: 13, ...TEXTURE, importedAt: '2026-10-12T10:00:00Z' });
    age(game.dir);
    await game.remove();
    expect(game.has(all, game.cached)).toEqual(Object.keys(all));
    game.restart();
    age(game.dir);
    await game.service.removeLeftoversAtOpen(PID);
    expect(game.has(all, game.cached)).toEqual(['plain', 'plainParts']);
    game.service.dispose();
  });

  it('leaves an array that does not say what it is made of until a month after the agreement; whatever finds it adds that', async () => {
    const game = new Game('unlisted');
    game.asset('texture', 'bark', bytesOf('bark'));
    const found = key(sha('found key'), SLOT_ARRAY_IMPORTER);
    const lost = key(sha('lost key'), SLOT_ARRAY_IMPORTER);
    const all = { found: found.sourceDigest, foundParts: game.made(found, 'found again'), lost: lost.sourceDigest, lostParts: game.made(lost, 'never asked for') };
    for (const d of [all.foundParts, all.lostParts]) game.made(key(d, 'ktx2-parts'), `parts of ${d}`);
    age(game.dir);
    await game.remove();
    expect(game.has(all, game.cached)).toEqual(Object.keys(all));

    // The scene shows one of them again.
    expect(game.service.locateImportedArtifact(PID, { ...found, madeOf: [sha('bark')] })?.digest).toBe(all.foundParts);
    const agreement = join(game.dir, '.thirdlight', 'leftovers.json');
    writeFileSync(agreement, JSON.stringify({ agreedAt: new Date(Date.now() - 31 * DAY_MS).toISOString() }));
    age(game.dir);
    await game.remove();
    expect(game.has(all, game.cached)).toEqual(['found', 'foundParts']);
    game.service.dispose();
  });
});

describe('pictures of earlier model updates', () => {
  it('names those the import wrote that nothing draws with, uses or changed; an ordinary delete removes them and undo brings them back', async () => {
    const game = new Game('pictures');
    for (const [id, folder] of [['skin', 'cast/ada_textures'], ['skin-2', 'cast/ada_textures'], ['skin-3', 'cast/ada_textures'], ['skin-4', 'cast/ada_textures'], ['skin-5', 'cast/ada_textures'], ['skin-6', 'cast/other']] as const) game.asset('texture', id, bytesOf(`picture ${id}`), { folder });
    const ada = bytesOf('ada');
    game.asset('model', 'ada', ada, { folder: 'cast', extractTextures: true, textures: { 0: 'skin-3' } });
    // One is a material's, one was painted over by hand.
    game.ok('setMaterial', { material: { materialId: 'mud', name: 'Mud', shader: 'standard', params: {}, textures: { map: 'skin-2' } } });
    writeFileSync(join(game.folder, 'cast', 'ada_textures', 'skin-4.png'), 'painted over');

    const { pictures } = await game.leftovers();
    expect(pictures).toEqual({
      files: 2,
      bytes: 'picture skin'.length + 'picture skin-5'.length,
      items: [
        { assetId: 'skin', name: 'skin', path: 'cast/ada_textures/skin.png', bytes: 12 },
        { assetId: 'skin-5', name: 'skin-5', path: 'cast/ada_textures/skin-5.png', bytes: 14 },
      ],
    });
    // The removal of copies leaves them alone.
    await game.remove();
    expect((await game.leftovers()).pictures.files).toBe(2);
    game.ok('deleteResources', { items: pictures.items.map((p) => ({ kind: 'asset', id: p.assetId })) });
    expect(existsSync(join(game.folder, 'cast', 'ada_textures', 'skin.png'))).toBe(false);
    expect((await game.leftovers()).pictures.files).toBe(0);
    game.ok('undo', {});
    expect(readFileSync(join(game.folder, 'cast', 'ada_textures', 'skin.png'), 'utf8')).toBe('picture skin');
    game.service.dispose();
  });
});

it('an open deletes what an earlier process set aside', async () => {
  const game = new Game('aside');
  const left = join(game.dir, '.thirdlight', 'set-aside-1-abc-1');
  mkdirSync(join(left, '0', 'entry'), { recursive: true });
  writeFileSync(join(left, '0', 'entry', 'a.bin'), 'x');
  game.restart();
  await expect.poll(() => existsSync(left)).toBe(false);
  game.service.dispose();
});
