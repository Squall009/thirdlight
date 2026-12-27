/**
 * Engine content packs: directories under `<engineRoot>/packs/<id>` holding a
 * `pack.json` and the asset files it lists (the Basic Kit: a placeholder
 * door, starter ground cover (four plant models and the dressings that grow
 * them) and starter large plants (a tree, a bush, a rock and their dressing)).
 *
 * Adding a pack to a project makes its items ordinary project items through
 * the one mutation path: each asset file is held and inspected as an upload
 * is, then published through the same step as an upload (a model's images
 * become texture assets; `publishAsset`, into the pack's folder of the game
 * folder); the pack's own commands follow (`setMaterial`, `setDressing`, …),
 * then the models' material mappings (`setAssetOptions`), which name the
 * pack's materials. A pack's scripts (TypeScript as anyone would write it,
 * under `scripts/<id>/`) are published before its commands, so those can put
 * them on objects, and the libraries they share (`libraries/<id>/`) before
 * them. The engine ships them, so adding the pack is the trust a user's own
 * source is asked for.
 * Every command is an ordinary one on the change feed; together they are one
 * history step (`groupHistory`), so one undo takes the whole pack out again.
 * The copies are the project's: an exported game carries their bytes like
 * any asset's, and the engine's pack itself never changes.
 *
 * A pack is added once: a project that has any of its ids is refused (named),
 * so a second add never replaces what the project changed in its copies.
 * What there is one of in a project, its tags and its input actions, a pack
 * names (`needs`): the add puts those the project lacks beside its own.
 * An add is whole or nothing: checked first, and taken back when a command
 * is refused partway. The one exception: a command making a format the voxel
 * world retired is left out (with what names it) and listed as skipped.
 *
 * A template's own setup is a pack too (`templates/<id>/setup/`): what a v3
 * captured project cannot hold (materials, a voxel world, the scene's look)
 * is made by ordinary commands when a project is created from it. A voxel
 * world op (`createVoxelWorld`, a stroke) runs on the project's undo line,
 * not in the project history a pack's add is grouped into, so only a caller
 * that hands the add what runs them ({@link PackVoxels}: a new project's
 * setup, whose history starts afresh after it) may send one; a pack added to
 * an existing project is refused one before anything runs. The same caller's
 * commands that write voxels beside the project (a building, water, a road)
 * write them, as a client's do.
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { InputAction, InputConfig, TagDefinition } from '@thirdlight/project-model';
import { defaultInputFor } from '@thirdlight/project-model/input';
import { ID_RE } from '@thirdlight/project-model/limits';
import { isVoxelWorldOp } from '@thirdlight/protocol';
import { RETIRED_FORMAT_CODE, type CommandError, type MutationSuccess, type StructureCommandOutcome, type VoxelCommandResult, type WorkspaceService } from '@thirdlight/workspace';

import { runCommandNow } from './asset-files';
import { factsOfBytes, type Facts } from './asset-jobs';
import { publishBehaviorSource } from './behavior';
import { containerBytesOf } from './behavior-source-routes';
import type { TextureExtraction } from './model-textures';

export interface PackAsset {
  assetId: string;
  kind: 'texture' | 'model' | 'audio';
  displayName: string;
  /** Relative to the pack's `assets/` folder. */
  file: string;
  sha256: string;
  bytes: number;
  /** A model's material mapping (source material name → material id). */
  materials?: Record<string, string>;
}

/** A script the pack brings; what its code declares are its properties. */
export interface PackScript {
  behaviorId: string;
  displayName: string;
  /** Its files' paths in the script (`src/index.ts` is what runs), kept in the pack's `scripts/<behaviorId>/` folder. */
  files: string[];
  /** The objects it moves (`@self`); absent: none. */
  ownedTransforms?: string[];
}

/** Code the pack's scripts share: they import it as `@lib/<libraryId>`. */
export interface PackLibrary {
  libraryId: string;
  /** Shown in the editor. */
  name: string;
  /** Its files' paths in the library (`src/index.ts` is what an import gets), kept in the pack's `libraries/<libraryId>/` folder. */
  files: string[];
}

/** A source file's key among the pack's files: where it lies in the pack's folder. */
const scriptFile = (s: PackScript, path: string): string => `scripts/${s.behaviorId}/${path}`;
const libraryFile = (l: PackLibrary, path: string): string => `libraries/${l.libraryId}/${path}`;

/**
 * What a pack's objects and scripts go by that is one of a kind in a project: tags, and input actions. Those the
 * project lacks are added to its own; one of the same name stays as the project has it.
 */
export interface PackNeeds {
  tags?: string[];
  actions?: InputAction[];
}

export interface Pack {
  format: 1;
  packId: string;
  name: string;
  description: string;
  /** Where its files go in the game folder. */
  folder: string;
  assets: PackAsset[];
  libraries?: PackLibrary[];
  scripts?: PackScript[];
  needs?: PackNeeds;
  /**
   * Run in order. `ref` names the object a `createEntity` makes (or the copy
   * an `instantiatePrefab` places), and a later argument `"$ref:<name>"`
   * stands for its id (a template's setup sculpts the terrain it made). So
   * does the `ref` of each object a `createEntities` makes, which is many
   * times quicker than as many commands.
   * `"$ref:scene"` is there from the start: the project's start scene, where
   * a pack makes the objects its prefabs are taken from (and deletes them).
   */
  commands: PackCommand[];
}

export interface PackCommand {
  op: string;
  args: Record<string, unknown>;
  ref?: string;
}

/** Every source file a pack lists, and what it belongs to. */
const sourceFiles = (pack: Pack): { key: string; path: string; of: string }[] => [
  ...(pack.libraries ?? []).flatMap((l) => l.files.map((path) => ({ key: libraryFile(l, path), path, of: `the library ${l.libraryId}` }))),
  ...(pack.scripts ?? []).flatMap((s) => s.files.map((path) => ({ key: scriptFile(s, path), path, of: `the script ${s.behaviorId}` }))),
];

const REF_PREFIX = '$ref:';
/** The name every pack may use before it has made anything: the project's start scene. */
const SCENE_REF = 'scene';
const startSceneOf = (content: Record<string, unknown>): string | undefined => (content['startScenes'] as string[] | undefined)?.[0] ?? (content['scenes'] as { sceneId: string }[] | undefined)?.[0]?.sceneId;

/** The names later commands have for what a command makes, in the order it is made (undefined: none). */
function namesMadeBy(c: PackCommand): (string | undefined)[] {
  const { entities } = c.args as { entities?: { ref?: string }[] };
  return c.op === 'createEntities' && Array.isArray(entities) ? entities.map((e) => e.ref) : [c.ref];
}

/** The names every `"$ref:<name>"` string in `value` stands for. */
function refsIn(value: unknown): string[] {
  if (typeof value === 'string') return value.startsWith(REF_PREFIX) ? [value.slice(REF_PREFIX.length)] : [];
  if (Array.isArray(value)) return value.flatMap(refsIn);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(refsIn);
  return [];
}

/** `args` with every `"$ref:<name>"` string replaced by the id made under that name (an unknown name is left: the command refuses it). */
function withRefs(value: unknown, refs: ReadonlyMap<string, string>): unknown {
  if (typeof value === 'string') return value.startsWith(REF_PREFIX) ? (refs.get(value.slice(REF_PREFIX.length)) ?? value) : value;
  if (Array.isArray(value)) return value.map((v) => withRefs(v, refs));
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withRefs(v, refs)]));
  return value;
}

export interface PackInfo {
  packId: string;
  name: string;
  description: string;
}

const ROOT = 'packs';

function packDir(engineRoot: string, id: string): string | null {
  if (!ID_RE.test(id)) return null;
  const dir = join(engineRoot, ROOT, id);
  return existsSync(join(dir, 'pack.json')) ? dir : null;
}

/** The packs this engine ships. */
export function listPacks(engineRoot: string): PackInfo[] {
  let entries: string[] = [];
  try {
    entries = readdirSync(join(engineRoot, ROOT)).sort();
  } catch {
    return [];
  }
  const out: PackInfo[] = [];
  for (const id of entries) {
    const loaded = loadPack(engineRoot, id);
    if (loaded.ok) out.push({ packId: loaded.pack.packId, name: loaded.pack.name, description: loaded.pack.description });
  }
  return out;
}

export type LoadedPack = { ok: true; pack: Pack; files: ReadonlyMap<string, Uint8Array> } | { ok: false; message: string };

/** A pack and its files: the assets, each checked against the digest `pack.json` records, and the sources of its scripts and libraries. */
export function loadPack(engineRoot: string, id: string): LoadedPack {
  const dir = packDir(engineRoot, id);
  if (dir === null) return { ok: false, message: `no pack "${id}"` };
  return loadPackDir(dir, id);
}

/** A pack in folder `dir` (its `pack.json`, its files under `assets/`): an engine pack, or a template's own setup. */
export function loadPackDir(dir: string, id: string): LoadedPack {
  let pack: Pack;
  try {
    pack = JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')) as Pack;
  } catch {
    return { ok: false, message: `pack "${id}" has an unreadable pack.json` };
  }
  if (pack.format !== 1 || pack.packId !== id || !Array.isArray(pack.assets) || !Array.isArray(pack.commands)) return { ok: false, message: `pack "${id}": pack.json is not a format 1 pack` };
  const files = new Map<string, Uint8Array>();
  for (const a of pack.assets) {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(readFileSync(join(dir, 'assets', a.file)));
    } catch {
      return { ok: false, message: `pack "${id}": ${a.file} is missing` };
    }
    if (createHash('sha256').update(bytes).digest('hex') !== a.sha256) return { ok: false, message: `pack "${id}": ${a.file} is not the file pack.json records` };
    files.set(a.file, bytes);
  }
  for (const { key, path, of } of sourceFiles(pack)) {
    try {
      files.set(key, new Uint8Array(readFileSync(join(dir, key))));
    } catch {
      return { ok: false, message: `pack "${id}": ${of}'s ${path} is missing` };
    }
  }
  return { ok: true, pack, files };
}

/** What was wrong and where, for a refusal that says only that the result is not valid. */
function firstReason(error: CommandError | undefined): string {
  const first = error?.details?.[0];
  return first === undefined ? '' : ` (${first.path}: ${first.message})`;
}

/** The ids a pack adds, per content list, for the "already there" check. */
function packIds(pack: Pack): { list: string; key: string; id: string }[] {
  const out = [
    ...pack.assets.map((a) => ({ list: 'assets', key: 'assetId', id: a.assetId })),
    ...(pack.libraries ?? []).map((l) => ({ list: 'scriptLibraries', key: 'libraryId', id: l.libraryId })),
    ...(pack.scripts ?? []).map((s) => ({ list: 'behaviors', key: 'behaviorId', id: s.behaviorId })),
  ];
  /** Where an op's args hold the id: in a field, or in the record it saves. */
  const kinds: Record<string, [list: string, field: string | null, key: string]> = {
    createPrefab: ['prefabs', null, 'prefabId'],
    setAnimator: ['animators', 'controller', 'controllerId'],
    setUiDocument: ['uiDocuments', 'document', 'uiDocumentId'],
    setMaterial: ['materials', 'material', 'materialId'],
    setGraph: ['graphs', 'graph', 'graphId'],
    setBlockType: ['blockTypes', 'block', 'blockId'],
    setKit: ['kits', 'kit', 'kitId'],
    setDressing: ['dressings', 'dressing', 'dressingId'],
    setSpriteSheet: ['spriteSheets', 'sheet', 'sheetId'],
    setEffect: ['effects', 'effect', 'effectId'],
  };
  for (const c of pack.commands) {
    const k = kinds[c.op];
    const id = k === undefined ? undefined : (k[1] === null ? c.args : (c.args[k[1]] as Record<string, unknown> | undefined))?.[k[2]];
    if (k !== undefined && typeof id === 'string') out.push({ list: k[0], key: k[2], id });
  }
  return out;
}

/** The part of a project's content that `needed` adds to. */
interface ProjectWide { readonly tags?: readonly TagDefinition[]; readonly input?: InputConfig }

/** The commands that add to a project what a pack needs of it and it has not (`added`: their names). */
function needed(needs: PackNeeds | undefined, content: ProjectWide, sideView: boolean): { op: string; args: Record<string, unknown>; added: string }[] {
  const tags = content.tags ?? [];
  const input = content.input ?? defaultInputFor(sideView);
  // A tag is the same however it is written.
  const newTags = (needs?.tags ?? []).filter((name) => !tags.some((t) => t.name.toLowerCase() === name.toLowerCase()));
  const newActions = (needs?.actions ?? []).filter((a) => !input.actions.some((own) => own.name === a.name));
  return [
    ...(newTags.length > 0 ? [{ op: 'setTags', args: { tags: [...tags, ...newTags.map((name) => ({ name }))] }, added: newTags.join(', ') }] : []),
    ...(newActions.length > 0 ? [{ op: 'setInput', args: { input: { ...input, actions: [...input.actions, ...newActions] } }, added: newActions.map((a) => a.name).join(', ') }] : []),
  ];
}

export type PackAddResult =
  | { ok: true; packId: string; revision: number; added: { op: string; id: string }[]; skipped?: { op: string; id: string }[] }
  | { ok: false; status: number; code: string; message: string; added?: { op: string; id: string }[] };

type Origin = { kind: 'admin' | 'browser' | 'mcp'; clientId: string };

/** What writes a new project's voxel worlds while its setup runs, on the project's undo line (the backend's command route does the same). */
export interface PackVoxels {
  /** Runs a voxel world op's envelope. */
  readonly run: (projectId: string, envelope: Record<string, unknown>) => Promise<VoxelCommandResult>;
  /** Runs a project command that writes voxels with it (a building, water, a road); null: this one writes none. */
  readonly withProject: (projectId: string, envelope: Record<string, unknown>) => Promise<StructureCommandOutcome> | null;
}

export interface PackInstallerDeps {
  service: WorkspaceService;
  engineRoot: string | undefined;
  now: () => number;
  /** A command the add ran was applied (the change feed). */
  onApplied: (projectId: string, result: MutationSuccess, origin: { kind: 'admin' | 'browser' | 'mcp'; clientId: string }) => void;
  /** The publish step every asset goes through (a model's images extracted as texture assets). */
  textures?: TextureExtraction;
  /** The modules a script may import (the script API's), as its source names them. */
  scriptModules?: readonly string[];
}

export function createPackInstaller(deps: PackInstallerDeps) {
  const { service } = deps;
  /** Add pack `packId` to the project: all of it, or nothing (see `install`). */
  const add = async (projectId: string, packId: string, origin: Origin): Promise<PackAddResult> => {
    if (deps.engineRoot === undefined) return { ok: false, status: 503, code: 'unavailable', message: 'packs need the engine root (THIRDLIGHT_ENGINE_ROOT)' };
    const loaded = loadPack(deps.engineRoot, packId);
    if (!loaded.ok) return { ok: false, status: 404, code: 'not_found', message: loaded.message };
    return await install(projectId, loaded.pack, loaded.files, origin);
  };
  /**
   * Add a loaded pack (an engine pack, a template's setup) to the project:
   * every command, as one undo step, or none. What can be known beforehand
   * is checked first (the ids it makes are free, every `$ref` names an
   * earlier command's object, every file is there and accepted by the
   * importer); a command refused partway takes back what ran before it, so
   * no half-added pack outlives the in-memory undo history (a restart).
   */
  const install = async (projectId: string, pack: Pack, files: ReadonlyMap<string, Uint8Array>, origin: Origin, voxels?: PackVoxels): Promise<PackAddResult> => {
    const r = await addCommands(projectId, pack, files, origin, voxels);
    // A voxel world op is a step of the undo line, not of the project history: neither grouped nor undone here (a
    // new project's setup that stops is taken back whole, its folder with it).
    const historyOf = (added: readonly { op: string }[]): { op: string; id: string }[] => (added as { op: string; id: string }[]).filter((a) => !isVoxelWorldOp(a.op));
    if (r.ok) {
      const steps = historyOf(r.added).length;
      if (steps > 1) service.groupHistory(projectId, steps);
      return r;
    }
    const ran = historyOf(r.added ?? []);
    if (ran.length === 0) return r;
    // Newest first: each undo takes back the command applied last.
    let left = ran.length;
    while (left > 0) {
      const u = runCommandNow(service, projectId, 'undo', {}, origin);
      if (!u.ok) break;
      deps.onApplied(projectId, u.result, origin);
      left -= 1;
    }
    if (left === 0) return { ...r, added: [], message: `${r.message} (nothing of ${pack.name} was added)` };
    const stay = ran.slice(0, left);
    return { ...r, added: stay, message: `${r.message}; taking back what ran before it stopped failed, so these stay: ${stay.map((a) => `${a.op} ${a.id}`).join(', ')}` };
  };
  /** Why the pack cannot be added before anything runs (null: nothing found). */
  const refusal = (content: Record<string, unknown>, pack: Pack, files: ReadonlyMap<string, Uint8Array>): PackAddResult | null => {
    const ids = packIds(pack);
    const taken = ids.filter(({ list, key, id }) => Array.isArray(content[list]) && (content[list] as Record<string, unknown>[]).some((r) => r[key] === id));
    if (taken.length > 0) {
      const named = taken.map((t) => `${t.id} (${t.list})`).join(', ');
      const message =
        taken.length === ids.length
          ? `the project already has ${pack.name} (a pack is added once; its copies are the project's to change)`
          : `${pack.name} uses ids the project's own items already have: ${named}. Rename those items (or delete them) and add ${pack.name} again; a pack is added once and never replaces an item.`;
      return { ok: false, status: 409, code: 'pack_present', message };
    }
    for (const file of [...pack.assets.map((a) => a.file), ...sourceFiles(pack).map((f) => f.key)]) {
      if (!files.has(file)) return { ok: false, status: 400, code: 'pack_invalid', message: `pack "${pack.packId}": ${file} is missing` };
    }
    const made = new Set<string>([SCENE_REF]);
    for (const c of pack.commands) {
      const unknown = refsIn(c.args).find((name) => !made.has(name));
      if (unknown !== undefined) return { ok: false, status: 400, code: 'pack_invalid', message: `pack "${pack.packId}": ${c.op} names "${REF_PREFIX}${unknown}", which no earlier command makes` };
      for (const name of namesMadeBy(c)) if (name !== undefined) made.add(name);
    }
    return null;
  };
  const addCommands = async (projectId: string, pack: Pack, files: ReadonlyMap<string, Uint8Array>, origin: Origin, voxels: PackVoxels | undefined): Promise<PackAddResult> => {
    const packId = pack.packId;
    const captured = service.readCapturedV3(projectId);
    if (!captured.ok) return { ok: false, status: 404, code: captured.error.code, message: captured.error.message ?? captured.error.code };
    const refused = refusal(captured.read.content as unknown as Record<string, unknown>, pack, files);
    if (refused !== null) return refused;
    const voxelOp = pack.commands.find((c) => isVoxelWorldOp(c.op));
    if (voxelOp !== undefined && voxels === undefined) return { ok: false, status: 400, code: 'pack_invalid', message: `pack "${packId}": ${voxelOp.op} is a voxel world op, which only a new project's template setup runs` };
    // Every file held and inspected before the first command: a file the importer refuses stops the add with nothing run.
    const inspected: ({ asset: PackAsset } & Facts)[] = [];
    for (const a of pack.assets) {
      const bytes = files.get(a.file)!;
      const held = service.holdAssetBytes(projectId, bytes);
      if (!held.ok) return { ok: false, status: 500, code: held.error.code, message: `${a.file}: ${held.error.message ?? held.error.code}` };
      const p = factsOfBytes(bytes, a.kind);
      if ('code' in p) return { ok: false, status: 400, code: p.code, message: `${a.file}: ${p.message}` };
      inspected.push({ asset: a, ...p });
    }
    const added: { op: string; id: string }[] = [];
    let revision = captured.read.revision;
    const refs = new Map<string, string>();
    const scene = startSceneOf(captured.read.content as unknown as Record<string, unknown>);
    if (scene !== undefined) refs.set(SCENE_REF, scene);
    let lastChange: unknown = null;
    const applied = (r: MutationSuccess, id: string, names: readonly (string | undefined)[] = []): void => {
      deps.onApplied(projectId, r, origin);
      revision = r.revision;
      lastChange = r.change;
      added.push({ op: r.op, id });
      const { change } = r;
      const made = change.type === 'pasteEntities' ? change.entities.map((e) => e.id) : [r.createdId ?? (change.type === 'instantiatePrefab' ? change.rootId : undefined)];
      names.forEach((name, i) => {
        if (name !== undefined && made[i] !== undefined) refs.set(name, made[i]);
      });
    };
    const run = (op: string, args: Record<string, unknown>, id: string, names?: readonly (string | undefined)[]): PackAddResult | null => {
      const r = runCommandNow(service, projectId, op, withRefs(args, refs) as Record<string, unknown>, origin);
      if (!r.ok) return { ok: false, status: 400, code: r.code, message: `${op} ${id}: ${r.message}${firstReason(r.error)}`, added };
      applied(r.result, id, names);
      return null;
    };
    const envelope = (c: PackCommand): Record<string, unknown> => ({ op: c.op, projectId, requestId: `req-${randomBytes(16).toString('hex')}`, origin, args: withRefs(c.args, refs) });
    /** A command that writes voxels with it, where the caller can write them; undefined: it is an ordinary one. */
    const runWithVoxels = async (c: PackCommand, id: string): Promise<PackAddResult | null | undefined> => {
      const running = voxels?.withProject(projectId, { ...envelope(c), expectedRevision: revision });
      if (running === undefined || running === null) return undefined;
      const { result, followed } = await running;
      if (!result.ok) return { ok: false, status: 400, code: result.error.code, message: `${c.op} ${id}: ${result.error.message ?? result.error.code}`, added };
      applied(result, id, namesMadeBy(c));
      // What the command brought with it (a stamped model's first materials) moved the revision too.
      for (const r of followed ?? []) if (r.ok) applied(r, id);
      return null;
    };
    const text = (key: string): string => new TextDecoder().decode(files.get(key));
    /** The user trusts a source by its digest. */
    const trust = (bytes: Uint8Array, id: string): PackAddResult | null => run('acknowledgeBehaviorTrust', { sourceDigest: createHash('sha256').update(bytes).digest('hex') }, id);
    /** A library by the steps a user's own takes: saved, and its source trusted, as every script that imports it needs. */
    const saveLibrary = (l: PackLibrary): PackAddResult | null => {
      const libraryFiles = l.files.map((path) => ({ path, text: text(libraryFile(l, path)) }));
      // A library's container is a script's, with neither modules nor objects of its own.
      const source = containerBytesOf({ files: libraryFiles }, []);
      if (!source.ok) return { ok: false, status: 400, code: source.error.code, message: `library ${l.libraryId}: ${source.error.message}`, added };
      return run('setScriptLibrary', { libraryId: l.libraryId, name: l.name, files: libraryFiles }, l.libraryId) ?? trust(source.bytes, l.libraryId);
    };
    /** A script by the steps a user's own takes: its record, its source trusted, its source published. */
    const publishScript = async (s: PackScript): Promise<PackAddResult | null> => {
      const failed = (code: string, message: string): PackAddResult => ({ ok: false, status: 400, code, message: `script ${s.behaviorId}: ${message}`, added });
      const source = containerBytesOf({ files: s.files.map((path) => ({ path, text: text(scriptFile(s, path)) })), ownedTransforms: s.ownedTransforms ?? [] }, deps.scriptModules ?? []);
      if (!source.ok) return failed(source.error.code, source.error.message);
      const { behaviorId, displayName } = s;
      const declaration = { properties: [] };
      const stopped =
        run('publishBehavior', { behaviorId, displayName, mode: 'declaration-create', declaration }, behaviorId) ??
        trust(source.bytes, behaviorId);
      if (stopped !== null) return stopped;
      const r = await publishBehaviorSource(service, { projectId, bytes: source.bytes, behaviorId, displayName, declaration, expectedRevision: revision, requestId: `req-${randomBytes(16).toString('hex')}`, origin });
      if (!r.ok) return r.kind === 'compile' ? failed(r.failure.code, r.failure.diagnostics[0]?.message ?? r.failure.reason) : failed(r.error.code, r.error.message ?? r.error.code);
      applied(r.result, behaviorId);
      return null;
    };
    const begins = (captured.read.scenes as readonly { sceneId: string; defaultPlane?: unknown }[] | undefined)?.find((sc) => sc.sceneId === scene);
    for (const { op, args, added: names } of needed(pack.needs, captured.read.content as ProjectWide, begins?.defaultPlane !== undefined)) {
      const stopped = run(op, args, names);
      if (stopped !== null) return stopped;
    }
    for (const { asset: a, ...p } of inspected) {
      const importedAt = new Date(deps.now()).toISOString().replace(/\.\d{3}Z$/, 'Z');
      const args = { mode: 'create', assetId: a.assetId, kind: a.kind, displayName: a.displayName, ...p, importedAt, folder: pack.folder };
      // The publish step every asset goes through: a model's images become texture assets, as an upload's do.
      let failed: PackAddResult | null = null;
      const prepared = deps.textures === undefined ? null : await deps.textures.extractForPublish(projectId, args, (op, a2) => {
        failed = run(op, a2, a.assetId);
        return failed === null ? { ok: true, revision, change: lastChange } : { ok: false, code: failed.ok ? '' : failed.code, message: failed.ok ? '' : failed.message };
      });
      if (failed !== null) return failed;
      if (prepared !== null && !prepared.ok) return { ok: false, status: 400, code: prepared.code, message: `${a.file}: ${prepared.message}`, added };
      const stopped = run('publishAsset', prepared?.args ?? args, a.assetId);
      if (stopped !== null) return stopped;
    }
    for (const l of pack.libraries ?? []) {
      const stopped = saveLibrary(l);
      if (stopped !== null) return stopped;
    }
    for (const s of pack.scripts ?? []) {
      const stopped = await publishScript(s);
      if (stopped !== null) return stopped;
    }
    // A command that makes a format the voxel world retired is refused (retired_format): the pack goes on without
    // it, and without the commands that name what it would have made.
    const skipped: { op: string; id: string }[] = [];
    const skippedRefs = new Set<string>();
    for (const c of pack.commands) {
      const id = packIds({ ...pack, assets: [], libraries: [], scripts: [], commands: [c] })[0]?.id ?? c.ref ?? [c.args['world'], c.args['name']].find((v) => typeof v === 'string') ?? c.op;
      if (isVoxelWorldOp(c.op) && voxels !== undefined && !refsIn(c.args).some((name) => skippedRefs.has(name))) {
        const v = await voxels.run(projectId, envelope(c));
        if (!v.ok) return { ok: false, status: 400, code: v.error.code, message: `${c.op} ${id}: ${v.error.message}`, added };
        added.push({ op: c.op, id });
        continue;
      }
      if (refsIn(c.args).some((name) => skippedRefs.has(name))) {
        skipped.push({ op: c.op, id });
        if (c.ref !== undefined) skippedRefs.add(c.ref);
        continue;
      }
      const written = await runWithVoxels(c, id);
      const stopped = written === undefined ? run(c.op, c.args, id, namesMadeBy(c)) : written;
      if (stopped !== null && !stopped.ok && stopped.code === RETIRED_FORMAT_CODE) {
        skipped.push({ op: c.op, id });
        if (c.ref !== undefined) skippedRefs.add(c.ref);
        continue;
      }
      if (stopped !== null) return stopped;
    }
    // Material mappings last: they name the pack's materials, made just above.
    for (const a of pack.assets) {
      if (a.materials === undefined) continue;
      const stopped = run('setAssetOptions', { assetId: a.assetId, materials: a.materials }, a.assetId);
      if (stopped !== null) return stopped;
    }
    return { ok: true, packId, revision, added, ...(skipped.length > 0 ? { skipped } : {}) };
  };
  return { add, install };
}

export type PackInstaller = ReturnType<typeof createPackInstaller>;
