/**
 * `deleteResources` through the real service and filesystem: many assets,
 * resources and folders in one command and one undo. What only the selection
 * itself uses goes with it; what anything else still uses stays and is
 * listed with its uses, exactly where the single delete refuses it; the
 * files go and an undo brings back every byte; a folder goes when nothing is
 * left in it, and a file the project does not track is never deleted. A
 * model takes along the pictures its import wrote (with real imports:
 * `glb-import-settings.test.ts` of the backend).
 */
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import type { DeleteResourcesChange } from '@thirdlight/commands';
import { newEffectSystemGraph } from '@thirdlight/project-model';

import { openWorkspaceService } from './service';
import type { StageInspector, WorkspaceService } from './index';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const bytesOf = (text: string): Uint8Array => new TextEncoder().encode(text);
const MODEL = {
  importRecipe: { profile: 'gltf-glb', recipeVersion: 1, toolchain: { three: '0.186.0' }, extensions: [] },
  metrics: { nodes: 1, meshes: 1, primitives: 1, materials: 1, images: 0, textures: 0, vertices: 3, triangles: 1, animations: 0, animationChannels: 0, clipDurationMs: 0, decodedGeometryBytes: 36, decodedImageBytes: 0 },
};
const FACTS: Readonly<Record<string, { importRecipe: unknown; metrics: unknown }>> = {
  model: MODEL,
  texture: { importRecipe: { profile: 'image', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } }, metrics: { format: 'png', width: 64, height: 64, decodedBytes: 16384 } },
  audio: { importRecipe: { profile: 'audio', recipeVersion: 1, toolchain: { 'asset-pipeline': '0.1.0' } }, metrics: { format: 'wav', channels: 1, sampleRate: 48000, bitsPerSample: 16, durationMs: 2 } },
};
/** The stub reads an asset's kind from its bytes ("texture: …"). */
const stubInspector: StageInspector = (bytes, job) => {
  const kind = new TextDecoder().decode(bytes).split(':')[0]!;
  return {
    status: 'ok',
    kind,
    proposalId: job.proposalId(),
    stageId: job.stageId(),
    expiresAt: job.expiresAt(),
    sourceDigest: sha(bytes),
    sourceByteLength: bytes.length,
    ...(FACTS[kind] ?? MODEL),
    diagnostics: [],
    diagnosticCount: 0,
    suggestedDisplayName: 'asset',
    inspection: { nodeNames: [], materialNames: [], clipNames: [], sceneCount: 1, truncated: false },
  } as unknown as ReturnType<StageInspector>;
};

const PID = 'demo';
let seq = 0;

function project(tag: string): { dir: string; open: () => WorkspaceService } {
  const root = join(tmpdir(), `tl-deletes-${tag}-${process.pid}-${Date.now().toString(36)}-${roots.length}`);
  mkdirSync(root, { recursive: true });
  roots.push(root);
  const open = (): WorkspaceService => openWorkspaceService({ root, assetInspector: stubInspector });
  const s = open();
  expect(s.createProject(PID, 'Demo').ok).toBe(true);
  s.close();
  return { dir: join(root, 'projects', PID), open };
}

type Refusal = { code: string; path?: string; message: string; detailCount?: number };
type Result = { ok: boolean; error?: Refusal; change?: DeleteResourcesChange; createdId?: string };
function revision(s: WorkspaceService): number {
  return (s.query({ op: 'queryProject', projectId: PID }) as unknown as { revision: number }).revision;
}
function run(s: WorkspaceService, op: string, args: Record<string, unknown>): Result {
  seq += 1;
  return s.runCommand({ op, projectId: PID, expectedRevision: revision(s), requestId: `req-${(0xd000 + seq).toString(16).padStart(32, '0')}`, args }) as unknown as Result;
}
function ok(s: WorkspaceService, op: string, args: Record<string, unknown>): Result {
  const r = run(s, op, args);
  expect(r.ok, `${op} ${JSON.stringify(r).slice(0, 900)}`).toBe(true);
  return r;
}
/** The id of the object a create made (a prefab copy's root). */
const madeId = (r: Result): string => r.createdId ?? (r.change as unknown as { rootId: string }).rootId;
/** The refusal of a command that must not pass. */
function refused(s: WorkspaceService, op: string, args: Record<string, unknown>): Refusal {
  const at = revision(s);
  const r = run(s, op, args);
  expect(r.ok, `${op} passed`).toBe(false);
  expect(revision(s)).toBe(at);
  return r.error!;
}
interface Entry {
  kind: string;
  id: string;
  path: string | null;
}
function entries(s: WorkspaceService): Entry[] {
  const r = s.query({ op: 'queryIndex', projectId: PID, args: { refs: false, limit: 500 } }) as unknown as { ok: boolean; total: number; entries: Entry[] };
  expect(r.ok, JSON.stringify(r).slice(0, 400)).toBe(true);
  expect(r.entries.length).toBe(r.total);
  return r.entries;
}
const ids = (s: WorkspaceService): string[] => entries(s).filter((e) => e.kind !== 'scene').map((e) => `${e.kind}:${e.id}`).sort();
const gone = (r: Result): string[] => r.change!.removed.flatMap((x) => x.ids.map((id) => `${x.kind}:${id}`)).sort();
const kept = (r: Result): Record<string, string> => Object.fromEntries(r.change!.kept.map((k) => [`${k.kind}:${k.id}`, k.why]));

/** Every file of the game folder with its bytes' digest (the project's own bookkeeping left out). */
function tree(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (rel: string): void => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const at = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.name.startsWith('.') || ['cache', 'content.json', 'project.json', 'scenes'].includes(at)) continue;
      if (e.isDirectory()) walk(at);
      else out[at] = sha(readFileSync(join(dir, at)));
    }
  };
  walk('');
  return out;
}

function asset(s: WorkspaceService, kind: 'model' | 'texture' | 'audio', assetId: string, folder = 'assets', bytes = bytesOf(`${kind}: ${assetId}`)): void {
  s.holdAssetBytes(PID, bytes);
  ok(s, 'publishAsset', { mode: 'create', assetId, kind, displayName: assetId, sourceDigest: sha(bytes), sourceByteLength: bytes.length, ...FACTS[kind], importedAt: '2026-09-30T10:00:00Z', folder });
}
const material = (id: string, map?: string): Record<string, unknown> => ({ material: { materialId: id, name: id, shader: 'standard', params: { color: '#808080' }, textures: map === undefined ? {} : { map } } });
const prefabOf = (s: WorkspaceService, prefabId: string, entity: Record<string, unknown>): void => {
  const made = ok(s, 'createEntity', { sceneId: 'scene-main', name: prefabId, ...entity });
  const id = madeId(made);
  ok(s, 'createPrefab', { prefabId, displayName: prefabId, sourceEntityId: id });
  ok(s, 'deleteEntity', { entityId: id });
};

/** A project with every kind of resource, some used by the scene or the project's settings, some by each other, some by nothing. */
function stocked(tag: string): { dir: string; open: () => WorkspaceService } {
  const p = project(tag);
  const s = p.open();
  try {
    for (const id of ['crate', 'barrel', 'rig', 'moves', 'tuft', 'log-end']) asset(s, 'model', id, 'models');
    for (const id of ['rock-map', 'moss-map', 'spare-map', 'logo', 'badge', 'face', 'sky', 'star', 'button', 'hero-page', 'cape-page']) asset(s, 'texture', id, 'textures');
    for (const id of ['step', 'voice', 'door', 'hum']) asset(s, 'audio', id, 'sounds');
    ok(s, 'setAssetOptions', { assetId: 'moves', clipsFor: 'rig' });
    ok(s, 'setMaterial', material('rock', 'rock-map'));
    ok(s, 'setMaterial', material('moss', 'moss-map'));
    ok(s, 'setMaterial', material('plain'));
    ok(s, 'setMaterial', { material: { materialId: 'wet-rock', name: 'Wet rock', shader: 'standard', params: { roughness: 0.1 }, textures: {}, instanceOf: 'rock' } });
    ok(s, 'setGraph', { graph: { graphId: 'tint', kind: 'material-function', name: 'Tint', graph: { nodes: [], edges: [] } } });
    ok(s, 'setGraph', { graph: { graphId: 'unused-tint', kind: 'material-function', name: 'Unused', graph: { nodes: [], edges: [] } } });
    ok(s, 'setMaterial', { material: { materialId: 'graphed', name: 'Graphed', shader: 'standard', params: {}, textures: {}, graph: { nodes: [{ id: 'out', type: 'pbr', position: [400, 0] }, { id: 'f', type: 'call', position: [0, 0], data: { function: 'tint' } }], edges: [] } } });
    const base = newEffectSystemGraph();
    ok(s, 'setEffect', { effect: { effectId: 'sparks', name: 'Sparks', duration: 2, loop: true, seed: 1, bounds: { center: [0, 1, 0], size: [4, 4, 4] }, systems: [{ systemId: 'main', name: 'Main', maxParticles: 100, space: 'world', graph: { nodes: [...base.nodes, { id: 'bb', type: 'output.billboard', position: [200, 600], data: { texture: 'star' } }], edges: [{ id: 'e', from: { node: 'output', port: 'then' }, to: { node: 'bb', port: 'in' } }] } }] } });
    ok(s, 'setEffect', { effect: { effectId: 'smoke', name: 'Smoke', duration: 2, loop: true, seed: 1, bounds: { center: [0, 1, 0], size: [4, 4, 4] }, systems: [] } });
    const clip = { kind: 'clip', clip: { assetId: 'moves', clip: 'idle', duration: 1 } };
    for (const id of ['walker', 'swimmer']) ok(s, 'setAnimator', { controller: { controllerId: id, name: id, parameters: [], states: [{ id: 'idle', name: 'Idle', motion: clip, speed: 1, loop: true }], transitions: [], entry: 'idle', events: [] } });
    ok(s, 'setScriptLibrary', { libraryId: 'sounds', name: 'Sounds', files: [{ path: 'src/index.ts', text: 'export const DOOR = "door";\nexport const CAPE = "cape";\n' }] });
    ok(s, 'setScriptLibrary', { libraryId: 'maths', name: 'Maths', files: [{ path: 'src/index.ts', text: 'export const TWO = 2;\n' }] });
    for (const id of ['spinner', 'idler']) ok(s, 'publishBehavior', { behaviorId: id, displayName: id, mode: 'declaration-create', declaration: { properties: [] } });
    ok(s, 'setUiTheme', { theme: { uiThemeId: 'dark', name: 'Dark', styles: { button: { fontSize: 24 } }, icons: { badge: { asset: 'badge' } } } });
    ok(s, 'setUiTheme', { theme: { uiThemeId: 'light', name: 'Light', styles: {}, icons: {} } });
    ok(s, 'setUiDocument', { document: { uiDocumentId: 'hud', name: 'HUD', theme: 'dark', root: { type: 'panel', style: 'button', children: [{ type: 'image', image: 'logo' }] } } });
    ok(s, 'setUiDocument', { document: { uiDocumentId: 'credits', name: 'Credits', root: { type: 'text', text: 'made by us' } } });
    ok(s, 'setSpeaker', { speaker: { speakerId: 'guide', name: 'Guide', portraits: { neutral: 'face' } } });
    ok(s, 'setDialogue', { dialogue: { dialogueId: 'talk', name: 'Talk' } });
    ok(s, 'graphEdit', { owner: { kind: 'dialogue', id: 'talk' }, ops: [{ op: 'addNodes', nodes: [{ id: 'l', type: 'line', position: [0, 100], data: { speaker: 'guide', text: 'Hi', voice: 'voice' } }] }] });
    ok(s, 'setDialogue', { dialogue: { dialogueId: 'intro', name: 'Intro', graph: { nodes: [{ id: 'start', type: 'start', position: [0, 0] }, { id: 'j', type: 'jump', position: [0, 100], data: { dialogue: 'talk' } }], edges: [{ id: 'w', from: { node: 'start', port: 'next' }, to: { node: 'j', port: 'in' } }] } } });
    ok(s, 'setEnvironment', { environment: { quality: 'medium', presets: [{ presetId: 'night', name: 'Night', sky: { mode: 'texture', texture: 'sky' } }, { presetId: 'noon', name: 'Noon', lightmap: { intensity: 0.6 } }] } });
    ok(s, 'setTimeline', { timeline: { timelineId: 'opening', name: 'Opening', duration: 3, slots: [], tracks: [{ trackId: 'talks', type: 'dialogue', keys: [{ time: 1, dialogue: 'intro' }] }] } });
    ok(s, 'setTimeline', { timeline: { timelineId: 'ending', name: 'Ending', duration: 3, slots: [], tracks: [{ trackId: 'sig', type: 'signal', keys: [{ time: 1, name: 'end' }] }] } });
    ok(s, 'setVoxelKit', { kit: { kitFormat: 1, voxelKitId: 'log', name: 'Log', version: 1, materialType: 'wood', materials: [2], slots: { 'edge-out-top': { meshes: [{ mesh: { assetId: 'log-end', digest: 'c'.repeat(64), node: 'Edge' } }] } } } });
    ok(s, 'setDressing', { dressing: { dressingFormat: 1, dressingId: 'meadow', name: 'Meadow', species: [{ model: 'tuft', class: 'cover', density: 1.5 }] } });
    ok(s, 'setMaterial', { material: { materialId: 'grass', name: 'Grass', shader: 'standard', params: {}, textures: {}, voxel: { id: 3, use: 'terrain' } } });
    ok(s, 'setMaterial', { material: { materialId: 'water', name: 'Water', shader: 'standard', params: {}, textures: {}, voxel: { id: 40, use: 'liquid' } } });
    ok(s, 'setBiome', { biome: { biomeFormat: 1, biomeId: 'hills', name: 'Hills', colour: '#5a8f3c', depthM: 1, rules: [], fallback: 3 } });
    // Prefabs: `stack` holds a copy of `box`, which wears the crate; `spare` is in nothing.
    prefabOf(s, 'box', { kind: 'model', model: { asset: { assetId: 'crate' } } });
    const stack = ok(s, 'createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Stack' });
    const stackId = madeId(stack);
    ok(s, 'instantiatePrefab', { sceneId: 'scene-main', prefabId: 'box', parentId: stackId });
    ok(s, 'createPrefab', { prefabId: 'stack', displayName: 'Stack', sourceEntityId: stackId });
    ok(s, 'deleteEntity', { entityId: stackId });
    prefabOf(s, 'painted', { kind: 'box' });
    prefabOf(s, 'spare', { kind: 'group' });
    // Sprite sheets: one the scene shows, one only a prefab shows, one only a placed copy of it changed to, one only a script names, one in nothing.
    const sheet = (sheetId: string, color: string): Result => ok(s, 'setSpriteSheet', { sheet: { spriteSheetFormat: 1, sheetId, name: sheetId, pages: [{ color, size: [64, 64] }], pixelsPerMetre: 16, frames: [['f', 0, 0, 0, 16, 16]], animations: [] } });
    for (const id of ['hero', 'villager', 'winter', 'spare-sheet']) sheet(id, 'hero-page');
    sheet('cape', 'cape-page');
    const flat = (name: string, sheetId: string): string => {
      const id = madeId(ok(s, 'createEntity', { sceneId: 'scene-main', kind: 'group', name }));
      ok(s, 'setComponent', { entityId: id, component: 'sprite', value: { sheet: sheetId } });
      return id;
    };
    flat('Hero', 'hero');
    const guard = flat('Guard', 'villager');
    ok(s, 'createPrefab', { prefabId: 'guard', displayName: 'Guard', sourceEntityId: guard });
    ok(s, 'deleteEntity', { entityId: guard });
    // What the scene and the project's settings use.
    ok(s, 'setComponent', { entityId: madeId(ok(s, 'instantiatePrefab', { sceneId: 'scene-main', prefabId: 'guard' })), component: 'sprite', value: { sheet: 'winter' } });
    ok(s, 'instantiatePrefab', { sceneId: 'scene-main', prefabId: 'stack' });
    // A placed copy that wears another material than its prefab, and an object that gives a graph material another texture.
    const copy = ok(s, 'instantiatePrefab', { sceneId: 'scene-main', prefabId: 'painted' });
    ok(s, 'setComponent', { entityId: madeId(copy), component: 'materials', value: { Body: 'moss' } });
    const figure = ok(s, 'createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Figure', model: { asset: { assetId: 'rig' } } });
    const figureId = madeId(figure);
    ok(s, 'setComponent', { entityId: figureId, component: 'animator', value: { controller: 'walker' } });
    ok(s, 'setComponent', { entityId: figureId, component: 'materials', value: { Body: 'wet-rock' } });
    ok(s, 'setBehaviorProperties', { entityId: figureId, behaviorId: 'spinner', values: {} });
    ok(s, 'setComponent', { entityId: figureId, component: 'effect', value: { effectId: 'sparks' } });
    const world = ok(s, 'createEntity', { sceneId: 'scene-main', kind: 'group', name: 'World' });
    ok(s, 'setComponent', { entityId: madeId(world), component: 'voxelWorld', value: { world: 'w', sea: { level: 2, material: 40 } } });
    ok(s, 'setEventCues', { cues: [{ on: 'signal', name: 'stepped', assetId: 'step' }] });
    ok(s, 'setShell', { shell: { hud: ['hud'] } });
  } finally {
    s.close();
  }
  return p;
}

/** The op that deletes one item of a kind (an environment preset has none of its own). */
const SINGLE: Readonly<Record<string, [op: string, idKey: string]>> = {
  model: ['deleteAsset', 'assetId'],
  texture: ['deleteAsset', 'assetId'],
  audio: ['deleteAsset', 'assetId'],
  prefab: ['deletePrefab', 'prefabId'],
  behavior: ['deleteBehavior', 'behaviorId'],
  material: ['deleteMaterial', 'materialId'],
  animator: ['deleteAnimator', 'controllerId'],
  graph: ['deleteGraph', 'graphId'],
  effect: ['deleteEffect', 'effectId'],
  library: ['deleteScriptLibrary', 'libraryId'],
  ui: ['deleteUiDocument', 'uiDocumentId'],
  uitheme: ['deleteUiTheme', 'uiThemeId'],
  dialogue: ['deleteDialogue', 'dialogueId'],
  timeline: ['deleteTimeline', 'timelineId'],
  voxelkit: ['deleteVoxelKit', 'voxelKitId'],
  dressing: ['deleteDressing', 'dressingId'],
  biome: ['deleteBiome', 'biomeId'],
  spritesheet: ['deleteSpriteSheet', 'sheetId'],
};

describe('deleting many items in one command', () => {
  it('keeps one item exactly when the delete of that item alone is refused, for every kind', () => {
    const { open } = stocked('alone');
    const s = open();
    try {
      const verdicts: Record<string, string> = {};
      for (const e of entries(s).filter((x) => x.kind !== 'scene' && x.kind !== 'envpreset')) {
        const [op, key] = SINGLE[e.kind]!;
        const single = run(s, op, { [key]: e.id });
        if (single.ok) ok(s, 'undo', {});
        const batch = run(s, 'deleteResources', { items: [{ kind: e.kind, id: e.id }] });
        if (batch.ok) ok(s, 'undo', {});
        expect(batch.ok, `${e.kind} ${e.id}: ${JSON.stringify(batch.error ?? single.error ?? null).slice(0, 500)}`).toBe(single.ok);
        if (!batch.ok) expect(batch.error!.code, e.id).toBe('reference_in_use');
        verdicts[`${e.kind}:${e.id}`] = batch.ok ? 'goes' : batch.error!.message;
      }
      // Each kind has something that goes; what stays says what uses it.
      expect(verdicts).toMatchObject({
        'texture:spare-map': 'goes',
        'model:crate': 'asset "crate" cannot be deleted: used by prefab box',
        'material:moss': 'material "moss" cannot be deleted: used by scene Main (a copy of painted)',
        'material:plain': 'goes',
        'texture:rock-map': 'asset "rock-map" cannot be deleted: used by material rock',
        'material:rock': 'material "rock" cannot be deleted: used by material wet-rock',
        'material:wet-rock': 'material "wet-rock" cannot be deleted: used by scene Main (Figure)',
        'audio:door': 'asset "door" cannot be deleted: used by library sounds (src/index.ts)',
        'uitheme:dark': 'uitheme "dark" cannot be deleted: used by ui hud',
        'prefab:box': 'prefab "box" cannot be deleted: used by prefab stack',
        'spritesheet:hero': 'spritesheet "hero" cannot be deleted: used by scene Main (Hero)',
        'spritesheet:villager': 'spritesheet "villager" cannot be deleted: used by prefab guard',
        'spritesheet:winter': 'spritesheet "winter" cannot be deleted: used by scene Main (a copy of guard)',
        'spritesheet:cape': 'spritesheet "cape" cannot be deleted: used by library sounds (src/index.ts)',
        'spritesheet:spare-sheet': 'goes',
        'texture:cape-page': 'asset "cape-page" cannot be deleted: used by spritesheet cape',
      });
    } finally {
      s.close();
    }
  });

  it('deletes everything nothing else uses in one command, keeps the rest with its reasons, and one undo brings back every byte', () => {
    const { dir, open } = stocked('all');
    let s = open();
    const files = tree(dir);
    const all = ids(s);
    try {
      const at = revision(s);
      const r = ok(s, 'deleteResources', { items: entries(s).map((e) => ({ kind: e.kind, id: e.id })) });
      expect(revision(s)).toBe(at + 1);
      const stays = kept(r);
      // What only the selection used went with it, however long the chain: timeline, dialogue, dialogue, voice.
      for (const id of ['timeline:opening', 'dialogue:intro', 'dialogue:talk', 'asset:voice', 'material:graphed', 'graph:tint', 'animator:swimmer', 'library:sounds', 'asset:door', 'envpreset:night', 'asset:sky', 'prefab:spare', 'voxelkit:log', 'spritesheet:cape', 'asset:cape-page']) expect(gone(r), id).toContain(id);
      expect(stays).toEqual({
        'scene:scene-main': 'a scene is deleted on its own, once it is empty (deleteScene)',
        'prefab:stack': 'used by scene Main (a copy of stack)',
        'prefab:box': 'used by prefab stack',
        'asset:crate': 'used by prefab box',
        'prefab:painted': 'used by scene Main (a copy of painted)',
        'material:moss': 'used by scene Main (a copy of painted)',
        'asset:moss-map': 'used by material moss',
        'asset:rig': 'used by scene Main (Figure)',
        'animator:walker': 'used by scene Main (Figure)',
        'asset:moves': 'used by animator walker',
        'material:wet-rock': 'used by scene Main (Figure)',
        'material:rock': 'used by material wet-rock',
        'asset:rock-map': 'used by material rock',
        'behavior:spinner': 'used by scene Main (Figure)',
        'effect:sparks': 'used by scene Main (Figure)',
        'asset:star': 'used by effect sparks',
        'material:water': 'used by scene Main (World)',
        'asset:step': "used by the project's eventCues",
        'ui:hud': "used by the project's shell",
        'uitheme:dark': 'used by ui hud',
        'asset:logo': 'used by ui hud',
        'asset:badge': 'used by uitheme dark',
        'asset:face': "used by the project's speakers",
        'spritesheet:hero': 'used by scene Main (Hero)',
        'prefab:guard': 'used by scene Main (a copy of guard)',
        'spritesheet:villager': 'used by prefab guard',
        'spritesheet:winter': 'used by scene Main (a copy of guard)',
        'asset:hero-page': 'used by spritesheet winter',
      });
      expect(r.change!.keptCount).toBe(Object.keys(stays).length);
      // Every selected item either went or stayed, and the index and the game folder have exactly what stayed.
      const assetKind = (key: string): string => key.replace(/^(model|texture|audio):/, 'asset:');
      expect([...gone(r), ...Object.keys(stays)].sort()).toEqual([...all.map(assetKind), 'scene:scene-main'].sort());
      expect(ids(s).map(assetKind).sort()).toEqual(Object.keys(stays).filter((k) => !k.startsWith('scene:')).sort());
      const left = tree(dir);
      expect(Object.keys(left).every((f) => files[f] === left[f])).toBe(true);
      expect(Object.keys(files).length - Object.keys(left).length).toBe(gone(r).length + gone(r).filter((k) => k.startsWith('asset:')).length);

      ok(s, 'undo', {});
      expect(ids(s)).toEqual(all);
      expect(tree(dir)).toEqual(files);
      const again = ok(s, 'redo', {});
      expect(gone(again)).toEqual(gone(r));
      expect(tree(dir)).toEqual(left);
    } finally {
      s.close();
    }
    // The project left behind is whole: it opens without a problem and takes edits.
    s = open();
    try {
      expect(s.takeOpenProblems(PID)).toEqual([]);
      ok(s, 'setMaterial', material('after'));
    } finally {
      s.close();
    }
  });

  it('puts back a file whose bytes another deleted file had too', () => {
    const { dir, open } = project('same-bytes');
    const s = open();
    try {
      for (const id of ['a', 'b', 'c']) asset(s, 'texture', id, 'textures', bytesOf('texture: the same picture'));
      const files = tree(dir);
      expect(Object.keys(files).filter((f) => !f.endsWith('.tlasset'))).toHaveLength(3);
      ok(s, 'deleteResources', { items: ['a', 'b', 'c'].map((id) => ({ kind: 'asset', id })) });
      expect(tree(dir)).toEqual({});
      ok(s, 'undo', {});
      expect(tree(dir)).toEqual(files);
      ok(s, 'redo', {});
      ok(s, 'undo', {});
      expect(tree(dir)).toEqual(files);
    } finally {
      s.close();
    }
  });

  it('deletes folders with what the project holds in them, keeps a folder with a file it does not track, and an undo makes them again', () => {
    const { dir, open } = project('folders');
    const s = open();
    try {
      asset(s, 'texture', 'top', 'old/props');
      asset(s, 'model', 'deep', 'old/props/wood/oak');
      asset(s, 'audio', 'note', 'old/notes');
      ok(s, 'setMaterial', { ...material('skin', 'top'), folder: 'old/props' });
      ok(s, 'createFolder', { folder: 'old/props/empty' });
      writeFileSync(join(dir, 'old', 'notes', 'todo.txt'), 'mine');
      writeFileSync(join(dir, 'old', 'props', 'wood', '.DS_Store'), 'x');
      const files = tree(dir);

      const r = ok(s, 'deleteResources', { folders: ['old', 'old/props'] });
      expect(gone(r)).toEqual(['asset:deep', 'asset:note', 'asset:top', 'material:skin']);
      expect(r.change!.folders.map((f) => f.from)).toEqual(['old/props', 'old/props/empty', 'old/props/wood', 'old/props/wood/oak']);
      expect(kept(r)).toEqual({ 'folder:old': "1 file in it stays (notes/todo.txt): still used, or not the project's" });
      expect(readdirSync(join(dir, 'old'))).toEqual(['notes']);
      expect(readdirSync(join(dir, 'old', 'notes'))).toEqual(['todo.txt']);

      ok(s, 'undo', {});
      expect(tree(dir)).toEqual(files);
      expect(existsSync(join(dir, 'old', 'props', 'empty'))).toBe(true);
      ok(s, 'redo', {});
      expect(existsSync(join(dir, 'old', 'props'))).toBe(false);

      // Only empty folders: nothing of the project changes but its revision, one undo.
      ok(s, 'createFolder', { folder: 'spare/inner' });
      const empty = ok(s, 'deleteResources', { folders: ['spare'] });
      expect(empty.change).toMatchObject({ removed: [], folders: [{ from: 'spare', to: null }, { from: 'spare/inner', to: null }], kept: [] });
      expect(existsSync(join(dir, 'spare'))).toBe(false);
      ok(s, 'undo', {});
      expect(existsSync(join(dir, 'spare', 'inner'))).toBe(true);
    } finally {
      s.close();
    }
  });

  it('refuses a request nothing of which can go, what the project does not have, and folders that are not its own; nothing changes', () => {
    const { dir, open } = stocked('refused');
    const s = open();
    try {
      const files = tree(dir);
      const used = refused(s, 'deleteResources', { items: [{ kind: 'asset', id: 'rock-map' }, { kind: 'material', id: 'wet-rock' }, { kind: 'scene', id: 'scene-main' }] });
      expect(used).toMatchObject({ code: 'reference_in_use', detailCount: 3 });
      expect(used.message).toContain('used by material rock');
      expect(refused(s, 'deleteResources', { items: [{ kind: 'asset', id: 'spare-map' }, { kind: 'texture', id: 'nothing' }] }).path).toBe('/args/items/1');
      expect(refused(s, 'deleteResources', { items: [{ kind: 'sofa', id: 'spare-map' }] }).path).toBe('/args/items/0/kind');
      expect(refused(s, 'deleteResources', { items: [] }).code).toBe('field_value');
      expect(refused(s, 'deleteResources', { items: [{ kind: 'asset' }] }).path).toBe('/args/items/0/id');
      expect(refused(s, 'deleteResources', { files: ['a'] }).code).toBe('field_unexpected');
      mkdirSync(join(dir, '.git'));
      for (const folder of ['.git', '.thirdlight', 'cache', 'nowhere', '../demo', '']) refused(s, 'deleteResources', { folders: [folder] });
      expect(tree(dir)).toEqual(files);
      expect(existsSync(join(dir, '.git'))).toBe(true);
    } finally {
      s.close();
    }
  });

  it('moves the deleted files out by renaming them: none is read or written', () => {
    const { dir, open } = project('renamed');
    const s = open();
    try {
      asset(s, 'model', 'heavy', 'models');
      const name = readdirSync(join(dir, 'models')).find((f) => !f.endsWith('.tlasset'))!;
      const before = lstatSync(join(dir, 'models', name)).ino;
      ok(s, 'deleteResources', { items: [{ kind: 'asset', id: 'heavy' }] });
      const held = join(dir, '.thirdlight', 'held');
      expect(readdirSync(held).map((f) => lstatSync(join(held, f)).ino)).toContain(before);
      ok(s, 'undo', {});
      expect(lstatSync(join(dir, 'models', name)).ino).toBe(before);
    } finally {
      s.close();
    }
  });
});

describe('what the import of a deleted model made for it', () => {
  /** A model that draws with these textures as the images of its file, as its import leaves it. */
  function character(s: WorkspaceService, assetId: string, folder: string, pictures: readonly string[]): void {
    const bytes = bytesOf(`model: ${assetId}`);
    s.holdAssetBytes(PID, bytes);
    ok(s, 'publishAsset', { mode: 'create', assetId, kind: 'model', displayName: assetId, sourceDigest: sha(bytes), sourceByteLength: bytes.length, ...MODEL, importedAt: '2026-09-30T10:00:00Z', folder, extractTextures: true, textures: Object.fromEntries(pictures.map((id, i) => [String(i), id])) });
  }

  it('takes the pictures the import wrote, and none that somebody put there', () => {
    const { dir, open } = project('pictures');
    const s = open();
    try {
      // Where the import writes them: this version's picture and an earlier one's, beside one of somebody's own.
      for (const id of ['skin', 'skin-2', 'mask']) asset(s, 'texture', id, 'cast/ada_textures');
      // Kept beside the model, or in a folder only named like an import's, which holds other files.
      asset(s, 'texture', 'cloth', 'cast/textures');
      asset(s, 'texture', 'oak', 'cast/wood_textures');
      writeFileSync(join(dir, 'cast', 'wood_textures', 'oak.psd'), 'mine');
      // What the import of a model deleted since left for the others that share it.
      asset(s, 'texture', 'eyes', 'old/bo_textures');
      character(s, 'ada', 'cast', ['skin-2', 'cloth', 'oak', 'eyes']);
      const files = tree(dir);

      const r = ok(s, 'deleteAsset', { assetId: 'ada' });
      expect(gone(r)).toEqual(['asset:ada', 'asset:eyes', 'asset:skin', 'asset:skin-2']);
      expect(r.change!.folders).toEqual([{ from: 'old/bo_textures', to: null }]);
      expect(kept(r)).toEqual({});
      expect(ids(s)).toEqual(['texture:cloth', 'texture:mask', 'texture:oak']);
      expect(existsSync(join(dir, 'old', 'bo_textures'))).toBe(false);
      expect(existsSync(join(dir, 'cast', 'ada_textures', 'mask.png'))).toBe(true);
      ok(s, 'undo', {});
      expect(tree(dir)).toEqual(files);
      expect(refused(s, 'deleteAsset', { assetId: 'ada', force: true }).code).toBe('field_unexpected');
    } finally {
      s.close();
    }
  });

  it('stays with a model that stays, and a picture that is needed stays without a word', () => {
    const { open } = project('stays');
    const s = open();
    try {
      for (const id of ['skin', 'skin-2']) asset(s, 'texture', id, 'cast/ada_textures');
      asset(s, 'texture', 'coat', 'cast/bo_textures');
      asset(s, 'texture', 'spare', 'cast');
      character(s, 'ada', 'cast', ['skin-2']);
      character(s, 'bo', 'cast', ['coat']);
      ok(s, 'setMaterial', material('sail', 'coat'));
      ok(s, 'createEntity', { sceneId: 'scene-main', kind: 'model', name: 'Ada', model: { asset: { assetId: 'ada' } } });
      const r = ok(s, 'deleteResources', { items: ['ada', 'bo', 'spare'].map((id) => ({ kind: 'asset', id })) });
      expect(gone(r)).toEqual(['asset:bo', 'asset:spare']);
      expect(kept(r)).toEqual({ 'asset:ada': 'used by scene Main (Ada)' });
      expect(r.change!.folders).toEqual([]);
    } finally {
      s.close();
    }
  });

  it('leaves a picture a packed texture was made of', () => {
    const { open } = project('packed');
    const s = open();
    try {
      asset(s, 'texture', 'skin', 'cast/ada_textures');
      character(s, 'ada', 'cast', ['skin']);
      const bytes = bytesOf('texture: packed');
      s.holdAssetBytes(PID, bytes);
      ok(s, 'publishAsset', {
        mode: 'create', assetId: 'packed', kind: 'texture', displayName: 'packed', sourceDigest: sha(bytes), sourceByteLength: bytes.length, folder: 'packed', importedAt: '2026-09-30T10:00:00Z',
        importRecipe: FACTS['texture']!.importRecipe, metrics: { format: 'ktx2', width: 64, height: 64, decodedBytes: 16384, codec: 'uastc', levels: 7 },
        packedFrom: { layers: [[{ assetId: 'skin', digest: sha(bytesOf('texture: skin')), channel: 'r' }, { value: 0 }, { value: 0 }, { value: 255 }]], converter: { name: 'ktx2-encoder', version: '1.0' }, encoding: 'data' },
      });
      ok(s, 'deleteAsset', { assetId: 'ada' });
      expect(ids(s)).toEqual(['texture:packed', 'texture:skin']);
    } finally {
      s.close();
    }
  });
});
