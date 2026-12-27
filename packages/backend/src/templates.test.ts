/**
 * Templates declare their dependencies; creation refuses a template whose
 * declared modules this engine does not provide. The 3D starter gets the
 * Basic Kit and its setup's commands at creation, and starts with nothing
 * to undo. A setup that stops takes the project back (in the data root or
 * in a game folder, never the user's files), so the same id can be made
 * again.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONTENT_STORAGE_VERSION, UPGRADE_REPORT_FILE, VOXEL_WORLD_MANIFEST, VOXEL_WORLDS_FOLDER } from '@thirdlight/workspace';
import type { Backend } from './backend';
import { createTestBackend, testTempBase } from './testing';
import { AUTHORING_ORIGIN, PREVIEW_ORIGIN } from './test-helpers';

const REPO_ROOT = new URL('.', import.meta.url).pathname.slice(0, new URL('.', import.meta.url).pathname.lastIndexOf('/packages/'));

/** Copy a file or directory tree (the backend's ambient Node types have no cpSync). */
function copyTree(from: string, to: string): void {
  if (statSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true });
    for (const name of readdirSync(from)) copyTree(join(from, name), join(to, name));
  } else {
    writeFileSync(to, readFileSync(from));
  }
}
const ADMIN = 'admin-templates-test';

/** A template's project and game files, copied into a test engine root under another id. */
function copyTemplate(from: string, to: string): void {
  for (const sub of ['thirdlight', 'assets']) copyTree(join(REPO_ROOT, 'templates', from, sub), join(to, sub));
}

/** The clips in a GLB file, as its own JSON tells: their names and lengths (the last key's time). */
function clipsInGlb(glb: Buffer): { clip: string; duration: number }[] {
  const { animations, accessors } = JSON.parse(glb.subarray(20, 20 + glb.readUInt32LE(12)).toString('utf8')) as { animations: { name: string; samplers: { input: number }[] }[]; accessors: { max: number[] }[] };
  return animations.map((a) => ({ clip: a.name, duration: Math.max(...a.samplers.map((x) => accessors[x.input]!.max[0]!)) }));
}

const readJson = (path: string): Record<string, any> => JSON.parse(readFileSync(path, 'utf8')) as Record<string, any>;

/**
 * A template is stored as a new project starts, in the current storage and schema versions, so the project made from
 * it opens with no upgrade step to run: the open writes back nothing it upgraded (the manifest keeps the template's
 * schema version and upgrades list), reports nothing (the caller checks Problems) and leaves no upgrade report or v3
 * copy. `bySetup` names what the template's setup records by its edits (adding a first trim material records
 * `trim-data`). When this fails after an upgrade step was added, make a project from the template and copy its
 * `project.json`, `content.json`, `scenes/` and `assets/` back into the template.
 */
function expectCurrent(template: string, projectDir: string, bySetup: string[] = []): void {
  const dir = join(REPO_ROOT, 'templates', template, 'thirdlight');
  const manifest = readJson(join(dir, 'project.json'));
  const made = readJson(join(projectDir, 'project.json'));
  const upgrades = [...(manifest['upgrades'] as string[]), ...bySetup].sort();
  expect({ ...made, id: manifest['id'], name: manifest['name'], createdAt: manifest['createdAt'] }).toEqual({ ...manifest, upgrades });
  for (const d of [dir, projectDir]) {
    expect(readJson(join(d, 'content.json'))['storageVersion'], d).toBe(CONTENT_STORAGE_VERSION);
    for (const name of readdirSync(join(d, 'scenes')).filter((n) => n.endsWith('.json'))) {
      const scene = readJson(join(d, 'scenes', name));
      expect([scene['storageVersion'], scene['scene']['schemaVersion']], `${d}/scenes/${name}`).toEqual([4, 4]);
    }
  }
  expect(existsSync(join(projectDir, UPGRADE_REPORT_FILE))).toBe(false);
  expect(existsSync(join(projectDir, '.thirdlight', 'migrated-v3'))).toBe(false);
}

let setupRoot = '';
/** The broken template's setup: a material, then (unless mended) a graph whose id is not an id; `more`: commands after them. */
function writeSetup(mended: boolean, more: readonly { op: string; args: Record<string, unknown> }[] = []): void {
  const dir = join(setupRoot, 'templates', 'broken-setup', 'setup');
  mkdirSync(dir, { recursive: true });
  const commands = [
    { op: 'setMaterial', args: { material: { materialId: 'setup-paint', name: 'Paint', shader: 'standard', params: {}, textures: {} } } },
    ...(mended ? [] : [{ op: 'setGraph', args: { graph: { graphId: 'Not An Id' } } }]),
    ...more,
  ];
  writeFileSync(join(dir, 'pack.json'), JSON.stringify({ format: 1, packId: 'broken-setup', name: 'broken setup', description: 'test', folder: 'assets/setup', assets: [], commands }));
}

describe('template dependencies at creation', () => {
  let engineRoot: string;
  let backend: Backend;
  let teardown: () => Promise<void>;
  let base: string;
  let dataRoot: string;
  beforeAll(async () => {
    engineRoot = mkdtempSync(join(testTempBase(), 'tl-templates-'));
    // Two templates from the neutral starter's capture: one declares a module
    // nobody provides, one declares only what the engine has; plus the real
    // starter template as it ships.
    for (const [id, requiredModules] of [
      ['needs-terrain', ['thirdlight.terrain:heightmap']],
      ['plain', ['thirdlight.character3d:controller']],
    ] as const) {
      const dir = join(engineRoot, 'templates', id);
      copyTemplate('starter', dir);
      writeFileSync(join(dir, 'template.json'), JSON.stringify({ name: id, description: 'test', requiredModules }));
    }
    copyTree(join(REPO_ROOT, 'templates', 'starter'), join(engineRoot, 'templates', 'starter'));
    const t = await createTestBackend({
      authoringOrigin: AUTHORING_ORIGIN,
      previewOrigin: PREVIEW_ORIGIN,
      authoringOrigins: [AUTHORING_ORIGIN],
      engineRoot,
      tokens: [{ token: ADMIN, scope: 'admin' }],
    });
    backend = t.backend;
    teardown = t.teardown;
    dataRoot = join(t.root, 'data');
    base = `http://127.0.0.1:${backend.portAuthoring}`;
  }, 60000);
  afterAll(async () => {
    await teardown();
    rmSync(engineRoot, { recursive: true, force: true });
  });

  const create = (projectId: string, template: string) =>
    fetch(`${base}/api/v1/admin/projects`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, name: projectId, template }),
    });

  it('the template list carries the declared modules', async () => {
    const res = await fetch(`${base}/api/v1/templates`, { headers: { authorization: `Bearer ${ADMIN}` } });
    const body = (await res.json()) as { templates: Array<{ id: string; requiredModules: string[] }> };
    expect(body.templates.find((t) => t.id === 'needs-terrain')?.requiredModules).toEqual(['thirdlight.terrain:heightmap']);
  });

  it('an unresolved declared module refuses creation with module_unresolved; nothing is created', async () => {
    const res = await create('t1', 'needs-terrain');
    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: { code: string; message: string } };
    expect(body.error.code).toBe('module_unresolved');
    expect(body.error.message).toContain('thirdlight.terrain:heightmap (required by declared)');
    const list = await fetch(`${base}/api/v1/projects`, { headers: { authorization: `Bearer ${ADMIN}` } });
    expect(((await list.json()) as { projects: unknown[] }).projects).toEqual([]);
  });

  it('a template whose dependencies resolve is created', async () => {
    const res = await create('t2', 'plain');
    expect(res.status).toBe(201);
  });

  it('the starter template is listed and creates a project', async () => {
    const res = await fetch(`${base}/api/v1/templates`, { headers: { authorization: `Bearer ${ADMIN}` } });
    const body = (await res.json()) as { templates: Array<{ id: string; name: string; requiredModules: string[] }> };
    expect(body.templates.find((t) => t.id === 'starter')).toMatchObject({ name: '2D starter', requiredModules: [] });
    expect((await create('t3', 'starter')).status).toBe(201);
    const q = await fetch(`${base}/api/v1/projects/t3/commands`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json', origin: AUTHORING_ORIGIN },
      body: JSON.stringify({ op: 'queryGameConfig', projectId: 't3' }),
    });
    // There is no game block; the query reports the tag registry only.
    const game = (await q.json()) as { ok: boolean; tags: unknown };
    expect(game.ok, JSON.stringify(game).slice(0, 300)).toBe(true);
    expect(Array.isArray(game.tags)).toBe(true);
    expect('game' in game).toBe(false);
    // A new project is current: its character plays through an animator, and nothing was upgraded at its first open.
    const player = (await (await fetch(`${base}/api/v1/projects/t3/commands`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json', origin: AUTHORING_ORIGIN },
      body: JSON.stringify({ op: 'queryEntities', projectId: 't3', args: { limit: 100 } }),
    })).json()) as { entities: { name: string; components: Record<string, unknown> }[] };
    const character = player.entities.find((e) => e.name === 'Player');
    expect(character?.components['animator']).toEqual({ controller: 'idle-run-airborne-01' });
    expect(character?.components['modelAnimation']).toBeUndefined();
    // A side-view scene on the one 3D backend: its setup set the scene's default plane and the arcade profile; its
    // boxes are 1 m deep 3D boxes (nothing was converted, the retired setting is not written).
    expect(character?.components['controller']).toEqual({ profile: 'arcade' });
    expect(player.entities.find((e) => e.name === 'Ground')?.components['collider']).toEqual({ shape: { type: 'box', hx: 12, hy: 0.2, hz: 0.5 } });
    const read = backend._test.service.readCapturedV3('t3');
    if (!read.ok) throw new Error('no project');
    expect((read.read.scenes as { defaultPlane?: unknown }[]).map((sc) => sc.defaultPlane)).toEqual([{ axis: 'z', origin: 0 }]);
    expect((read.read.content as unknown as { settings: Record<string, unknown> }).settings).not.toHaveProperty('physics_dimension');
    const problems = await fetch(`${base}/api/v1/projects/t3/problems`, { headers: { authorization: `Bearer ${ADMIN}`, origin: AUTHORING_ORIGIN } });
    expect(((await problems.json()) as { problems: unknown[] }).problems).toEqual([]);
    expectCurrent('starter', join(dataRoot, 'projects', 't3'));
    // Its game files are the template's, byte for byte, under the new project's own name.
    expect(readFileSync(join(dataRoot, 'projects', 't3', 'assets', 'Pillar.glb')).equals(readFileSync(join(REPO_ROOT, 'templates', 'starter', 'assets', 'Pillar.glb')))).toBe(true);
    expect(readJson(join(dataRoot, 'projects', 't3', 'project.json'))).toMatchObject({ id: 't3', name: 't3' });
  });

  it('every new project has the physical sky, its lighting low: the 2D starter and an empty project', async () => {
    const look = async (projectId: string): Promise<unknown> => {
      const q = await fetch(`${base}/api/v1/projects/${projectId}/commands`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json', origin: AUTHORING_ORIGIN },
        body: JSON.stringify({ op: 'queryProject', projectId, args: { environments: true } }),
      });
      return ((await q.json()) as { scenes: { environment?: unknown }[] }).scenes[0]?.environment;
    };
    expect(await look('t3')).toEqual({ sky: { mode: 'procedural', environmentIntensity: 0.1 } });
    const empty = await fetch(`${base}/api/v1/admin/projects`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 't4', name: 'Empty' }) });
    expect(empty.status, (await empty.clone().text()).slice(0, 300)).toBe(201);
    expect(await look('t4')).toEqual({ sky: { mode: 'procedural', environmentIntensity: 0.1 } });
  });
});

describe('a template whose setup stops', () => {
  let engineRoot: string;
  let backend: Backend;
  let teardown: () => Promise<void>;
  let base: string;
  let dataRoot: string;
  beforeAll(async () => {
    engineRoot = mkdtempSync(join(testTempBase(), 'tl-templates-'));
    setupRoot = engineRoot;
    const broken = join(engineRoot, 'templates', 'broken-setup');
    copyTemplate('starter', broken);
    writeFileSync(join(broken, 'template.json'), JSON.stringify({ name: 'broken setup', description: 'test', requiredModules: [] }));
    writeSetup(false);
    const t = await createTestBackend({ authoringOrigin: AUTHORING_ORIGIN, previewOrigin: PREVIEW_ORIGIN, authoringOrigins: [AUTHORING_ORIGIN], engineRoot, tokens: [{ token: ADMIN, scope: 'admin' }] });
    backend = t.backend;
    teardown = t.teardown;
    dataRoot = join(t.root, 'data');
    base = `http://127.0.0.1:${backend.portAuthoring}`;
  }, 60000);
  afterAll(async () => {
    await teardown();
    rmSync(engineRoot, { recursive: true, force: true });
  });
  const create = (projectId: string, folder?: string) =>
    fetch(`${base}/api/v1/admin/projects`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ projectId, name: projectId, template: 'broken-setup', ...(folder !== undefined ? { folder } : {}) }),
    });
  const listed = async (): Promise<string[]> => ((await (await fetch(`${base}/api/v1/projects`, { headers: { authorization: `Bearer ${ADMIN}` } })).json()) as { projects: { projectId: string }[] }).projects.map((p) => p.projectId);

  it('takes the project back and names the command; the same id works once the setup is mended', async () => {
    writeSetup(false);
    const res = await create('b1');
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toContain('setGraph');
    expect(body.error.message).toContain('was not made');
    expect(await listed()).not.toContain('b1');
    expect(existsSync(join(dataRoot, 'projects', 'b1'))).toBe(false);
    writeSetup(true);
    const again = await create('b1');
    expect(again.status, (await again.clone().text()).slice(0, 400)).toBe(201);
    const read = backend._test.service.readCapturedV3('b1');
    if (!read.ok) throw new Error('no project');
    expect((read.read.content as unknown as { materials: { materialId: string }[] }).materials.map((m) => m.materialId)).toContain('setup-paint');
  });

  it('makes a building with its blocks; one it cannot make is named by its object, and the world written before it goes too', async () => {
    const T = (position: number[]) => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
    const block = (id: number, materialId: string, use: string) => ({ op: 'setMaterial', args: { material: { materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel: { id, use } } } });
    const group = (name: string, position: number[], components: Record<string, unknown>) => ({ op: 'createEntity', args: { sceneId: 'scene-main', kind: 'group', name, transform: T(position), components } });
    const house = (world: string) => ({
      voxelStructure: { world, footprint: [{ id: 'main', points: [[0, 0], [8, 0], [8, 6], [0, 6]] }], storeys: 1, storeyHeight: 6, foundationDepth: 1, roof: { shape: 'gable', overhang: 1, axis: 'x' }, materials: { wall: 1, floor: 1, roof: 1, foundation: 1, stair: 1 }, openings: [], stairs: [] },
    });
    const yard = [block(1, 'stone', 'construction'), block(2, 'grass', 'terrain'), { op: 'createVoxelWorld', args: { world: 'yard', start: { kind: 'flat', height: 0, material: 2, min: [-16, -16], max: [16, 16] } } }, group('Yard', [0, 0, 0], { voxelWorld: { world: 'yard' } }), group('House', [1, 0, -4], house('yard'))];
    writeSetup(true, [...yard, group('Shed', [-5, 0, 0], house('nowhere'))]);
    const res = await create('b4');
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain('createEntity Shed');
    expect(existsSync(join(dataRoot, 'projects', 'b4'))).toBe(false);
    writeSetup(true, yard);
    const again = await create('b4');
    expect(again.status, (await again.clone().text()).slice(0, 400)).toBe(201);
    const seen = await fetch(`${base}/api/v1/projects/b4/commands`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json', origin: AUTHORING_ORIGIN }, body: JSON.stringify({ op: 'queryVoxels', projectId: 'b4', args: { world: 'yard', points: [[3, 1.25, -0.75]] } }) });
    const at = (await seen.json()) as { points?: unknown[] };
    expect(at.points?.[0], JSON.stringify(at).slice(0, 900)).toMatchObject({ cell: { material: 1, roleName: 'wall' } });
  });

  it('in a game folder: unregisters it, removes only what creation made, keeps the user\'s files; the retry gets the agent skill', async () => {
    writeSetup(false);
    const game = mkdtempSync(join(testTempBase(), 'tl-game-'));
    try {
      writeFileSync(join(game, 'notes.txt'), 'mine');
      const res = await create('b2', game);
      expect(res.status).toBe(500);
      expect(((await res.json()) as { error: { message: string } }).error.message).toContain('setGraph');
      expect(readdirSync(game)).toEqual(['notes.txt']);
      expect(readFileSync(join(game, 'notes.txt'), 'utf8')).toBe('mine');
      expect(backend._test.service.registeredProjects().map((r) => r.projectId)).not.toContain('b2');
      writeSetup(true);
      const again = await create('b2', game);
      expect(again.status, (await again.clone().text()).slice(0, 400)).toBe(201);
      expect(Object.keys((await again.json()) as object)).toContain('skill');
      // A folder that was not there before goes again as a whole.
      writeSetup(false);
      const parent = mkdtempSync(join(testTempBase(), 'tl-games-'));
      try {
        const made = await create('b3', join(parent, 'new-game'));
        expect(made.status, (await made.clone().text()).slice(0, 400)).toBe(500);
        expect(readdirSync(parent)).toEqual([]);
      } finally {
        rmSync(parent, { recursive: true, force: true });
      }
    } finally {
      rmSync(game, { recursive: true, force: true });
    }
  });
});

describe('the 3D starters', () => {
  let backend: Backend;
  let teardown: () => Promise<void>;
  let base: string;
  let dataRoot: string;
  beforeAll(async () => {
    // The engine's own folders: the template, its setup and the Basic Kit pack as they ship.
    const t = await createTestBackend({ authoringOrigin: AUTHORING_ORIGIN, previewOrigin: PREVIEW_ORIGIN, authoringOrigins: [AUTHORING_ORIGIN], engineRoot: REPO_ROOT, tokens: [{ token: ADMIN, scope: 'admin' }] });
    backend = t.backend;
    teardown = t.teardown;
    dataRoot = join(t.root, 'data');
    base = `http://127.0.0.1:${backend.portAuthoring}`;
  }, 60000);
  afterAll(async () => {
    await teardown();
  });
  const callOn = async (projectId: string, op: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}): Promise<Record<string, any>> =>
    (await (await fetch(`${base}/api/v1/projects/${projectId}/commands`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json', origin: AUTHORING_ORIGIN },
      body: JSON.stringify({ op, projectId, args, ...extra }),
    })).json()) as Record<string, any>;

  it('is listed with its picture beside the 2D starter, and a project made from it is a voxel world with the Basic Kit\'s cover and nothing to undo', async () => {
    const res = await fetch(`${base}/api/v1/templates`, { headers: { authorization: `Bearer ${ADMIN}` } });
    const list = ((await res.json()) as { templates: Array<{ id: string; name: string; packs: string[]; picture?: string }> }).templates;
    const call = (op: string, args?: Record<string, unknown>, extra?: Record<string, unknown>): Promise<Record<string, any>> => callOn('w3', op, args, extra);
    expect(list.map((t) => t.id)).toEqual(expect.arrayContaining(['starter', 'starter-3d']));
    const t3 = list.find((t) => t.id === 'starter-3d')!;
    expect(t3).toMatchObject({ name: '3D starter', packs: ['basic-kit'] });
    expect(t3.picture).toMatch(/^data:image\/webp;base64,/);
    const made = await fetch(`${base}/api/v1/admin/projects`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'w3', name: 'World', template: 'starter-3d' }) });
    expect(made.status, (await made.clone().text()).slice(0, 600)).toBe(201);
    const read = backend._test.service.readCapturedV3('w3');
    if (!read.ok) throw new Error('no project');
    const content = read.read.content as unknown as Record<string, any>;
    // A 3D project: the retired setting is gone and its scene has no default plane.
    expect(content['settings']).not.toHaveProperty('physics_dimension');
    expect((read.read.scenes as { defaultPlane?: unknown }[]).every((sc) => sc.defaultPlane === undefined)).toBe(true);
    // Nothing of a retired format: no level kit, block type, trim sheet, block layer or terrain, nor the terrain's material.
    expect(content['kits']).toBeUndefined();
    expect(content['blockTypes']).toBeUndefined();
    const materialIds = content['materials'].map((m: { materialId: string }) => m.materialId);
    for (const gone of ['basic-trim', 'starter-ground', 'meadow-grass']) expect(materialIds).not.toContain(gone);
    expect((content['graphs'] ?? []).filter((g: { kind: string }) => g.kind === 'architecture-preset')).toEqual([]);
    // The two ground materials: terrain voxel materials naming the Basic Kit's Meadow and Gravel, which the kit added.
    const voxelMaterials = (content['materials'] as { materialId: string; voxel?: Record<string, unknown> }[]).filter((m) => m.voxel !== undefined);
    expect(voxelMaterials.map((m) => [m.materialId, m.voxel])).toEqual([
      ['starter-grass', { id: 1, use: 'terrain', dressing: 'basic-meadow' }],
      ['starter-gravel', { id: 2, use: 'terrain', dressing: 'basic-gravel' }],
    ]);
    expect(content['dressings'].map((d: { dressingId: string }) => d.dressingId)).toEqual(expect.arrayContaining(['basic-meadow', 'basic-gravel']));
    const entities = (read.read.scene as { entities: unknown }).entities as { id: string; name: string; components: Record<string, any> }[];
    const named = (n: string): { id: string; components: Record<string, any> } => entities.find((e) => e.name === n)!;
    expect(entities.some((e) => e.components['blockLayer'] !== undefined || e.components['terrain'] !== undefined)).toBe(false);
    expect(named('Ground').components['voxelWorld']).toEqual({ world: 'ground' });
    expect(named('Follow camera').components['virtualCamera']).toMatchObject({ rig: 'follow', target: named('Player').id });
    expect(named('Player').components['animator']).toBeDefined();
    expect(named('Spawn').components['playerSpawn']).toBeDefined();
    // The scene's look: the physical sky every new project starts with (never black above the horizon).
    const look = (read.read.scenes?.[0] as { environment?: { sky?: { mode: string }; post?: { antialias?: string } } } | undefined)?.environment;
    expect(look?.sky?.mode).toBe('procedural');
    // Edges smoothed by SMAA, not 4x MSAA (which dense ground cover makes too dear for a 60 Hz frame on WebGL 2).
    expect(look?.post?.antialias).toBe('smaa');
    expect((read.read.scene as unknown as { blocks?: unknown }).blocks).toBeUndefined();
    const problems = await fetch(`${base}/api/v1/projects/w3/problems`, { headers: { authorization: `Bearer ${ADMIN}`, origin: AUTHORING_ORIGIN } });
    // No problem at all: none of the retired systems' lines, nothing else.
    expect(((await problems.json()) as { problems: unknown[] }).problems).toEqual([]);
    expectCurrent('starter-3d', join(dataRoot, 'projects', 'w3'));
    // The world reads back as flat grass up to y = 0 over the 64 m square, and nothing past its edge.
    const read3 = await call('queryVoxels', { world: 'ground', points: [[0, 0], [31.75, 31.75], [-31.75, -31.75], [31.75, -20], [32.25, 0], [0, -40]] });
    const tops = (read3['points'] as { surface: { height: number; material: number; roleName: string } | null }[]).map((p) => p.surface);
    for (const top of tops.slice(0, 4)) expect(top).toMatchObject({ height: 0, material: 1, roleName: 'terrain' });
    expect(tops.slice(4)).toEqual([null, null]);
    // The template is where the project starts: undo has nothing to take, the world's making included.
    const q = await call('queryProject');
    const undo = await call('undo', {}, { expectedRevision: q['revision'], requestId: `req-${'c'.repeat(32)}` });
    expect(undo['error']?.code ?? undo['code'], JSON.stringify(undo).slice(0, 600)).toBe('history_empty');
    expect(existsSync(join(backend._test.service.projectDir('w3')!, VOXEL_WORLDS_FOLDER, 'ground', VOXEL_WORLD_MANIFEST))).toBe(true);
  }, 120000);

  it('the sprite starter: its setup draws the figures, builds the square with a house on it, and seats everything on the ground', async () => {
    const res = await fetch(`${base}/api/v1/templates`, { headers: { authorization: `Bearer ${ADMIN}` } });
    const listed = ((await res.json()) as { templates: Array<{ id: string; name: string; packs: string[]; picture?: string }> }).templates.find((t) => t.id === 'starter-sprites')!;
    expect(listed).toMatchObject({ name: 'Sprite starter', packs: [] });
    expect(listed.picture).toMatch(/^data:image\/webp;base64,/);
    const made = await fetch(`${base}/api/v1/admin/projects`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: JSON.stringify({ projectId: 'sq', name: 'Square', template: 'starter-sprites' }) });
    expect(made.status, (await made.clone().text()).slice(0, 600)).toBe(201);
    const call = (op: string, args?: Record<string, unknown>, extra?: Record<string, unknown>): Promise<Record<string, any>> => callOn('sq', op, args, extra);
    const read = backend._test.service.readCapturedV3('sq');
    if (!read.ok) throw new Error('no project');
    const content = read.read.content as unknown as Record<string, any>;
    expect(content['settings']).toMatchObject({ sharp_pixels: 1 });
    expect(content['spriteSheets'].map((s: { sheetId: string }) => s.sheetId).sort()).toEqual(['gardener', 'keeper', 'props', 'walker']);
    // A person is drawn from three sides, the fourth is one of them flipped.
    const walk = content['spriteSheets'].find((s: { sheetId: string }) => s.sheetId === 'walker').animations.find((a: { name: string }) => a.name === 'Walk');
    expect(Object.keys(walk.directions).sort()).toEqual(['back', 'front', 'left', 'right']);
    expect(walk.directions.left).toEqual({ mirror: 'right' });
    const entities = (read.read.scene as { entities: unknown }).entities as { id: string; name: string; components: Record<string, any> }[];
    const named = (n: string): { id: string; components: Record<string, any> } => entities.find((e) => e.name === n)!;
    const player = named('Player');
    expect(player.components['sprite']).toMatchObject({ sheet: 'walker', direction: 'movement' });
    expect(player.components['animator']).toMatchObject({ controller: 'person' });
    // The object is where the feet are: a sprite stands there, and the capsule on it.
    const { capsule } = player.components['controller'];
    expect(capsule.offset[1]).toBe(capsule.height / 2);
    expect(named('Follow camera').components['virtualCamera']).toMatchObject({ rig: 'follow', target: player.id, occlusion: 'seeThrough' });
    const look = (read.read.scenes?.[0] as { environment?: { post?: { dof?: unknown } } } | undefined)?.environment;
    expect(look?.post?.dof).toMatchObject({ enabled: true, followTarget: true });
    // What stands on the ground stands on it: neither in it nor over it, on the terrace too.
    const standing = entities.filter((e) => e.components['sprite'] !== undefined && e.components['sprite'].facing !== 'fixed');
    expect(standing.length).toBeGreaterThanOrEqual(10);
    const at = standing.map((e) => e.components['transform'].position as number[]);
    const under = (await call('queryVoxels', { world: 'square', points: at.map(([x, , z]) => [x, z]) }))['points'] as { surface: { height: number } | null }[];
    expect(under.map((p, i) => [standing[i]!.name, p.surface?.height])).toEqual(standing.map((e, i) => [e.name, at[i]![1]]));
    expect(new Set(at.map((p) => p[1]))).toEqual(new Set([0, 1]));
    // The house's own command wrote its blocks: its front wall stands behind the painted door and windows.
    const boards = entities.filter((e) => e.components['sprite']?.facing === 'fixed').map((e) => e.components['transform'].position as [number, number, number]);
    const walls = await call('queryVoxels', { world: 'square', points: boards.map(([x, y, z]) => [x, y + 0.75, z - 0.25]) });
    for (const p of walls['points']) expect(p, JSON.stringify(walls).slice(0, 900)).toMatchObject({ cell: { material: 4, roleName: 'wall' } });
    expect(boards).toHaveLength(3);
    const problems = await fetch(`${base}/api/v1/projects/sq/problems`, { headers: { authorization: `Bearer ${ADMIN}`, origin: AUTHORING_ORIGIN } });
    expect(((await problems.json()) as { problems: unknown[] }).problems).toEqual([]);
    expectCurrent('starter-sprites', join(dataRoot, 'projects', 'sq'));
    const q = await call('queryProject');
    const undo = await call('undo', {}, { expectedRevision: q['revision'], requestId: `req-${'d'.repeat(32)}` });
    expect(undo['error']?.code ?? undo['code'], JSON.stringify(undo).slice(0, 600)).toBe('history_empty');
  }, 120000);

  /** A project made from a template: what the picker lists of it, its content, its objects by name and a command on it. */
  const madeFrom = async (template: string, projectId: string) => {
    const res = await fetch(`${base}/api/v1/templates`, { headers: { authorization: `Bearer ${ADMIN}` } });
    const listed = ((await res.json()) as { templates: Array<{ id: string; name: string; packs: string[]; picture?: string }> }).templates.find((t) => t.id === template)!;
    const made = await fetch(`${base}/api/v1/admin/projects`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' }, body: JSON.stringify({ projectId, name: projectId, template }) });
    expect(made.status, (await made.clone().text()).slice(0, 600)).toBe(201);
    const read = backend._test.service.readCapturedV3(projectId);
    if (!read.ok) throw new Error('no project');
    const content = read.read.content as unknown as Record<string, any>;
    const entities = (read.read.scene as { entities: unknown }).entities as { id: string; name: string; components: Record<string, any> }[];
    return {
      listed,
      content,
      entities,
      asset: (id: string): Record<string, any> => content['assets'].find((a: { assetId: string }) => a.assetId === id),
      named: (n: string): { id: string; components: Record<string, any> } => entities.find((e) => e.name === n)!,
    };
  };
  /** The scripts a template brings, its own and its packs': published, their sources the readable files beside the setup (or in the pack), which compile and type-check. */
  const expectScripts = async (template: string, projectId: string, content: Record<string, any>, packs: readonly string[] = []): Promise<void> => {
    const from = [join(REPO_ROOT, 'templates', template, 'setup'), ...packs.map((id) => join(REPO_ROOT, 'packs', id))];
    const there = from.flatMap((folder) => readdirSync(join(folder, 'scripts')).map((behaviorId) => ({ behaviorId, source: join(folder, 'scripts', behaviorId, 'src') })));
    const listed = from.flatMap((folder) => readJson(join(folder, 'pack.json'))['scripts'] as { behaviorId: string; ownedTransforms?: string[] }[]);
    const published = new Map((content['behaviors'] as Record<string, any>[]).map((b) => [b['behaviorId'] as string, b['source'] as { sourceDigest: string } | null]));
    expect([...published.keys()].sort()).toEqual(there.map((s) => s.behaviorId).sort());
    for (const { behaviorId, source } of there) {
      const files = readdirSync(source).sort().map((name) => ({ path: `src/${name}`, text: readFileSync(join(source, name), 'utf8') }));
      const ownedTransforms = listed.find((l) => l.behaviorId === behaviorId)?.ownedTransforms;
      const check = await fetch(`${base}/api/v1/projects/${projectId}/content/behaviors/source`, { method: 'POST', headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json', origin: AUTHORING_ORIGIN }, body: JSON.stringify({ check: true, behaviorId, container: { files, ...(ownedTransforms !== undefined ? { ownedTransforms } : {}) } }) });
      const checked = (await check.json()) as Record<string, any>;
      expect(checked, `${behaviorId}: ${JSON.stringify(checked).slice(0, 900)}`).toMatchObject({ compiled: true, typeChecked: true });
      expect(published.get(behaviorId)?.sourceDigest, behaviorId).toBe(checked['sourceDigest']);
    }
  };
  /** How a starter leaves a new project: no problem to show, nothing to upgrade, nothing to undo. */
  const expectReady = async (template: string, projectId: string): Promise<void> => {
    const problems = await fetch(`${base}/api/v1/projects/${projectId}/problems`, { headers: { authorization: `Bearer ${ADMIN}`, origin: AUTHORING_ORIGIN } });
    expect(((await problems.json()) as { problems: unknown[] }).problems).toEqual([]);
    expectCurrent(template, join(dataRoot, 'projects', projectId));
    const q = await callOn(projectId, 'queryProject');
    const undo = await callOn(projectId, 'undo', {}, { expectedRevision: q['revision'], requestId: `req-${'e'.repeat(32)}` });
    expect(undo['error']?.code ?? undo['code'], JSON.stringify(undo).slice(0, 600)).toBe('history_empty');
  };

  type Clip = { assetId: string; clip: string; duration: number };
  type Motion = { kind: string; clip?: Clip; children?: { clip: Clip }[]; clips?: (Clip & { use?: string })[] };
  type State = { id: string; timeParameter?: string; motion: Motion };
  type Graph = { controllerId: string; states: State[]; transitions: { conditions: { parameter: string; value?: number }[] }[]; layers?: { states: State[] }[] };
  const byName = (clips: Iterable<Clip>): Clip[] => [...clips].sort((a, b) => a.clip.localeCompare(b.clip));
  const clipsOf = (assetId: string, ...path: string[]): Clip[] => clipsInGlb(readFileSync(join(REPO_ROOT, ...path))).map((c) => ({ assetId, ...c }));
  /** The clips of one of a starter's files, each as long as the file has it. */
  const drawnIn = (template: string, assetId: string, file: string): Clip[] => clipsOf(assetId, 'templates', template, 'setup', 'assets', file);
  /** The clips of a file that animators play in states of their own (what a matching state plays from left out), each once. */
  const playedOf = (assetId: string, animators: readonly Graph[]): Clip[] => {
    const states = animators.flatMap((a) => [...a.states, ...(a.layers ?? []).flatMap((l) => l.states)]);
    const played = states.flatMap(({ motion }) => (motion.clip !== undefined ? [motion.clip] : (motion.children ?? []).map((c) => c.clip)));
    return byName(new Map(played.filter((c) => c.assetId === assetId).map((c) => [c.clip, c])).values());
  };
  /** An animator's matching state plays from every clip of some files, and the character's own for a long fall; what all of them are for. */
  const expectMatched = (animator: Graph, first: readonly Clip[], then: readonly Clip[] = [], character = 'starter-character'): string[] => {
    const motion = animator.states.find((s) => s.motion.kind === 'match')!.motion;
    expect(motion).toMatchObject({ root: 'root', feet: ['foot_L', 'foot_R'] });
    expect(motion.clips!.map(({ use: _for, ...c }) => c)).toEqual([...first, expect.objectContaining({ assetId: character, clip: 'Airborne' }), ...then]);
    return [...new Set(motion.clips!.map((c) => c.use ?? 'on foot'))].sort();
  };

  it('the motion starter: its setup brings recorded and drawn motion on the character\'s rig, an animator that matches all of it and has a state for each move besides, and a yard of edges to hold and people to bump into', async () => {
    const { listed, content, entities, asset, named } = await madeFrom('starter-motion', 'mo');
    expect(listed).toMatchObject({ name: 'Motion starter', packs: [] });
    expect(listed.picture).toMatch(/^data:image\/webp;base64,/);
    const drawn = Object.fromEntries([['movement', 'Movement.glb'], ['pushes', 'Pushes.glb'], ['climbing', 'Climbing.glb'], ['usual', 'Usual.glb']].map(([assetId, file]) => {
      expect(asset(assetId!)).toMatchObject({ clipsFor: 'starter-character' });
      return [assetId!, drawnIn('starter-motion', assetId!, file!)];
    }));
    // One state matches every clip of the three files made for that: all it can do has one.
    const animator = content['animators'][0] as Graph;
    expect(expectMatched(animator, [...drawn['movement']!, ...drawn['pushes']!], drawn['climbing'])).toEqual(['air', 'climbUp', 'corner', 'grab', 'hang', 'jumpUp', 'leap', 'on foot', 'pushed', 'vault', 'wall']);
    // The states beside it, for the other way, play the fourth. Every move the engine tells of leads to one of them, but a corner (3): it keeps the one it comes from. Those with an end follow how far they are.
    expect(playedOf('usual', [animator])).toEqual(byName(drawn['usual']!));
    const moves = animator.transitions.flatMap((t) => t.conditions).filter((c) => c.parameter === 'parkour').map((c) => c.value);
    expect([...new Set(moves)].sort()).toEqual([0, 1, 2, 4, 5, 6, 7, 8]);
    expect(animator.states.filter((s) => s.timeParameter === 'parkourProgress').map((s) => s.id).sort()).toEqual(['jump-up', 'leap', 'pull-up', 'vault']);
    // Everybody moves by it: the player, and people who stand about, step aside, stand firm or are on their way.
    const player = named('Player');
    const people = entities.filter((e) => e.components['characterBody'] !== undefined);
    expect([...new Set([player, ...people].map((e) => e.components['animator']?.controller))]).toEqual(['walker']);
    expect(people.filter((e) => e.components['patrol'] !== undefined)).toHaveLength(7);
    expect(people.filter((e) => e.components['characterBody'].stepAside !== undefined).map((e) => e.name)).toEqual(['Somebody who steps aside', 'Somebody who steps aside']);
    expect(named('Guard').components['characterBody']).toMatchObject({ givesWay: false });
    // The course is the climbing starter's: what is held, climbed and jumped over is marked so.
    const marks = Object.fromEntries(entities.filter((e) => e.components['climbable'] !== undefined).map((e) => [e.name, e.components['climbable']]));
    expect(marks).toMatchObject({ Fence: { ledges: false }, 'Low wall': {}, Terrace: { vault: false }, 'Tower sill': { vault: false }, 'Climbing wall': { walls: true, vault: false } });
    expect(named('Follow camera').components['virtualCamera']).toMatchObject({ rig: 'follow', target: player.id });
    expect(player.components['behavior']).toMatchObject({ behaviorId: 'yard' });
    await expectScripts('starter-motion', 'mo', content);
    await expectReady('starter-motion', 'mo');
  }, 120000);

  it('the climbing starter: its setup brings recorded movement and the climbing moves on the character\'s rig, an animator that matches them all and a yard whose edges and walls are marked', async () => {
    const { listed, content, entities, asset, named } = await madeFrom('starter-climb', 'cl');
    expect(listed).toMatchObject({ name: 'Climbing starter', packs: [] });
    expect(listed.picture).toMatch(/^data:image\/webp;base64,/);
    for (const assetId of ['movement', 'climbing']) expect(asset(assetId)).toMatchObject({ clipsFor: 'starter-character' });
    // The animator is one state, with a clip for all that a climber does.
    const climber = content['animators'][0] as Graph;
    expect(climber.states).toHaveLength(1);
    expect(expectMatched(climber, drawnIn('starter-climb', 'movement', 'Movement.glb'), drawnIn('starter-climb', 'climbing', 'Climbing.glb'))).toEqual(['air', 'climbUp', 'corner', 'grab', 'hang', 'jumpUp', 'leap', 'on foot', 'vault', 'wall']);
    const player = named('Player');
    expect(player.components['animator']).toMatchObject({ controller: 'climber' });
    expect(player.components['behavior']).toMatchObject({ behaviorId: 'show-move' });
    expect(named('Follow camera').components['virtualCamera']).toMatchObject({ rig: 'follow', target: player.id });
    // What is held, climbed and jumped over is marked so; the tower's wall is not, only its sill.
    const marks = Object.fromEntries(entities.filter((e) => e.components['climbable'] !== undefined).map((e) => [e.name, e.components['climbable']]));
    expect(marks).toMatchObject({ Fence: { ledges: false }, 'Low wall': {}, Terrace: { vault: false }, 'Tower sill': { vault: false }, 'Climbing wall': { walls: true, vault: false }, Lift: { vault: false }, Crate: {} });
    expect(marks).not.toHaveProperty('Tower');
    await expectScripts('starter-climb', 'cl', content);
    await expectReady('starter-climb', 'cl');
  }, 120000);

  it('the co-op starter: its setup makes a course for several players at one machine or online, plates that hold open what has their color, and a HUD in each one\'s corner', async () => {
    const { listed, content, entities, asset, named } = await madeFrom('starter-coop', 'co');
    expect(listed).toMatchObject({ name: 'Co-op starter', packs: [] });
    expect(listed.picture).toMatch(/^data:image\/webp;base64,/);
    expect(content['players']).toMatchObject({ max: 4, joinAction: 'join', character: 'player', screen: { mode: 'dynamic' } });
    expect(content['online']).toBeDefined();
    const player = named('Player');
    expect(player.components['behavior']).toMatchObject({ behaviorId: 'player' });
    expect(named('Follow camera').components['virtualCamera']).toMatchObject({ rig: 'follow', target: player.id });
    expect(byName((content['animators'][0] as Graph).states.flatMap(({ motion }) => (motion.clip !== undefined ? [motion.clip] : motion.children!.map((c) => c.clip)))).map((c) => c.assetId)).toEqual(Array(6).fill(asset('starter-character')['assetId']));
    // What a plate sends is what the things of its color start and return on, and nothing else asks for either.
    const colorOf = (e: { components: Record<string, any> }): string => e.components['materials']['*'];
    const plates = entities.filter((e) => e.components['behavior']?.behaviorId === 'plate');
    const moved = entities.filter((e) => e.components['mover']?.returnOn !== undefined && e.name !== 'Lift');
    expect([...new Set(plates.map(colorOf))].sort()).toEqual(moved.map(colorOf).sort());
    for (const e of plates) expect(e.components['trigger'], e.name).toMatchObject({ mode: 'stay', signal: colorOf(e), exitSignal: `${colorOf(e)}-off` });
    for (const e of moved) expect(e.components['mover'], e.name).toMatchObject({ mode: 'once', startOn: colorOf(e), returnOn: `${colorOf(e)}-off` });
    const documents = content['uiDocuments'] as { uiDocumentId: string; perPlayer?: boolean; mirror?: boolean; root: unknown }[];
    expect(documents.find((d) => d.uiDocumentId === 'mine')).toMatchObject({ perPlayer: true, mirror: true });
    // As many as it says can be collected are there.
    const all = entities.filter((e) => e.components['collectible'] !== undefined).length;
    for (const id of ['ours', 'done']) expect(JSON.stringify(documents.find((d) => d.uiDocumentId === id)), id).toMatch(new RegExp(`\\{team\\.\\w+\\} of ${all}\\D`));
    await expectScripts('starter-coop', 'co', content);
    await expectReady('starter-coop', 'co');
  }, 120000);

  it('the shooter starter: its setup brings weapons held in the view with every movement their scripts ask for, its rules as scripts, targets and guns as copies of its prefabs, and guards as copies of the Guards pack\'s', async () => {
    const { listed, content, entities, named } = await madeFrom('starter-shooter', 'sh');
    expect(listed).toMatchObject({ name: 'Shooter starter', packs: ['guards'] });
    expect(listed.picture).toMatch(/^data:image\/webp;base64,/);
    const [player, eyes] = [named('Player'), named('Eyes')];
    expect(eyes.components['virtualCamera']).toMatchObject({ rig: 'firstPerson', target: player.id });
    expect(player.components['controller']).toMatchObject({ faceView: true, crouch: true, prone: true });
    // Every movement of a weapon is in its file, as long as the animator says, and has the moments its script waits for.
    const asked = [...readFileSync(join(REPO_ROOT, 'templates', 'starter-shooter', 'setup', 'scripts', 'weapon', 'src', 'index.ts'), 'utf8').matchAll(/e\.name === '(\w+)'/g)].map((m) => m[1]!);
    expect([...new Set(asked)].sort()).toEqual(['bolt', 'lands', 'magazineIn', 'magazineOut']);
    for (const [slot, name] of ['Rifle', 'Pistol', 'Knife'].entries()) {
      const id = name.toLowerCase();
      const weapon = named(name);
      expect(weapon.components['viewAttach'], name).toMatchObject({ camera: eyes.id });
      expect(weapon.components['behavior'], name).toMatchObject({ behaviorId: 'weapon', values: { slot: slot + 1, player: player.id, eyes: eyes.id } });
      const hands = content['animators'].find((a: { controllerId: string }) => a.controllerId === id) as { states: { motion: { clip: unknown } }[]; events: { name: string; clip: string; time: number }[] };
      const drawn = clipsInGlb(readFileSync(join(REPO_ROOT, 'templates', 'starter-shooter', 'setup', 'assets', `${id}.glb`)));
      expect(hands.states.map((s) => s.motion.clip), name).toEqual(drawn.map((c) => ({ assetId: id, ...c })));
      const movements = name === 'Knife' ? ['Strike', 'StrikeBack'] : ['Fire1', 'Fire2', 'Fire3', 'FireLast', 'Reload', 'ReloadEmpty', 'Strike', 'Empty'];
      expect(drawn.map((c) => c.clip), name).toEqual(expect.arrayContaining(['Idle', 'Draw', 'Stow', ...movements]));
      expect([...new Set(hands.events.map((e) => e.name))].sort(), name).toEqual(name === 'Knife' ? ['lands'] : [...new Set(asked)].sort());
      for (const e of hands.events) expect(e.time, `${name} ${e.clip} ${e.name}`).toBeLessThan(drawn.find((c) => c.clip === e.clip)!.duration);
    }
    // What is put down is copies of prefabs, named and counted for their part of the course.
    const groups = (behaviorId: string): string[] => entities.filter((e) => e.components['behavior']?.behaviorId === behaviorId).map((e) => String(e.components['behavior'].values.group)).sort();
    expect(groups('target')).toEqual([...Array<string>(5).fill('range'), ...Array<string>(7).fill('yard')]);
    expect(groups('sentry')).toEqual(['sentries', 'sentries', 'yard', 'yard', 'yard']);
    expect(groups('guard')).toEqual(Array<string>(4).fill('guards'));
    expect((content['prefabs'] as { prefabId: string }[]).map((p) => p.prefabId).sort()).toEqual(['board-left', 'board-right', 'guard', 'guard-ally', 'guard-gun', 'guard-hole', 'target', 'training-gun']);
    for (const name of ['Target 1', 'Target 5, moving', 'Pop-up 7', 'Training gun 5', 'Guard 4']) expect(named(name), name).toBeDefined();
    expect((content['libraries'] ?? content['scriptLibraries']).map((l: Record<string, any>) => l['libraryId'])).toEqual(['combat', 'guards']);
    // Two of the guards walk a round, which their copies got here.
    for (const [guard, points] of [['Guard 1', 2], ['Guard 2', 3], ['Guard 3', undefined]] as const) expect(named(guard).components['patrol']?.waypoints?.length, guard).toBe(points);
    await expectScripts('starter-shooter', 'sh', content, ['guards']);
    await expectReady('starter-shooter', 'sh');
  }, 120000);

  it('the street starter: the Townspeople pack and its setup make a street where everybody has a home and a day, with animals and things that can be knocked about, all of it tagged for the player\'s shove', async () => {
    const { listed, content, entities, asset, named } = await madeFrom('starter-street', 'st');
    expect(listed).toMatchObject({ name: 'Street starter', packs: ['townspeople'] });
    expect(listed.picture).toMatch(/^data:image\/webp;base64,/);
    for (const assetId of ['town-movement', 'town-pushes', 'town-clips']) expect(asset(assetId)).toMatchObject({ clipsFor: 'town-character' });
    // The player, and everybody who is on their way or thrown off balance, is matched from every clip of the two files made for that.
    const animators = content['animators'] as Graph[];
    const ofPeople = (assetId: string, file: string): Clip[] => clipsOf(assetId, 'packs', 'townspeople', 'assets', file);
    const recorded = [...ofPeople('town-movement', 'Movement.glb'), ...ofPeople('town-pushes', 'Pushes.glb')];
    for (const id of ['player', 'town-person']) expect(expectMatched(animators.find((a) => a.controllerId === id)!, recorded, [], 'town-character'), id).toEqual(['air', 'on foot', 'pushed']);
    // What people do besides, and all that animals do, is in states of its own: every movement of the four files.
    expect(playedOf('town-clips', animators)).toEqual(byName(ofPeople('town-clips', 'Townspeople.glb')));
    for (const [assetId, file] of [['cow', 'Cow.glb'], ['dog', 'Dog.glb'], ['hen', 'Hen.glb']] as const) expect(playedOf(assetId, animators), file).toEqual(byName(drawnIn('starter-street', assetId, file)));
    // Everybody has a day (their own, or their trade's) and a home behind one of the doors.
    const scripted = (behaviorId: string): typeof entities => entities.filter((e) => e.components['behavior']?.behaviorId === behaviorId);
    const [people, doors] = [scripted('town-person'), new Set(scripted('town-door').map((e) => e.id))];
    expect([people.length > 50, doors.size]).toEqual([true, 20]);
    for (const { name, components } of people) {
      expect(components['behavior'].values.day, name).toMatch(/^\d+(:\d\d)? \w+/);
      expect(doors.has(components['behavior'].values.home), name).toBe(true);
    }
    // Whoever is walked into and whatever is run into can be shoved too.
    const [bodies, loose] = ['characterBody', 'physicsBody'].map((c) => entities.filter((e) => e.components[c] !== undefined && e.name !== 'Firecracker')) as [typeof entities, typeof entities];
    expect([bodies.length, loose.length].map((n) => n > 25)).toEqual([true, true]);
    const tagged = (e: object, name: string): boolean => ((((e as { tags?: number }).tags ?? 0) >> (content['tags'] as { bit: number; name: string }[]).find((t) => t.name === name)!.bit) & 1) === 1;
    expect([...bodies, ...loose].filter((e) => !tagged(e, 'movable')).map((e) => e.name)).toEqual([]);
    expect(entities.filter((e) => tagged(e, 'ramp')).map((e) => [e.name, e.components['physicsBody']?.startAsleep])).toEqual(Array.from({ length: 5 }, () => ['Barrel', true]));
    for (const guard of ['Guard', 'Night guard']) expect(named(guard).components['characterBody'], guard).toMatchObject({ givesWay: false });
    const player = named('Player');
    expect(player.components['behavior']).toMatchObject({ behaviorId: 'street' });
    expect(named('Follow camera').components['virtualCamera']).toMatchObject({ rig: 'follow', target: player.id });
    await expectScripts('starter-street', 'st', content, listed.packs);
    await expectReady('starter-street', 'st');
  }, 120000);
});
