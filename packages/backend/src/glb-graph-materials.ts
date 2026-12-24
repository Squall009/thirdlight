/**
 * The graph materials that model files ask for (`GlbImportSettings.graphs`): one project material for every file that
 * brings the same graph, and an instance of it for each model, with the images of the model's own file.
 *
 * They are bound after the import, because an instance names texture assets the import makes: the shared material and the
 * instance (`setMaterial`), then the model's `materials` (`setAssetOptions`), each its own command. What cannot be made is
 * answered, and the model keeps the file's plain material.
 *
 * A re-import leaves the record as it is, but an instance that still shows the old file's images takes the new file's.
 */
import { createHash } from 'node:crypto';

import { readGlb } from '@thirdlight/shared';
import type { GlbImportSettings, GraphMaterialAsk, WorkspaceService } from '@thirdlight/workspace';

import type { FolderImportReport } from './folder-import';
import { materialImages } from './glb-images';
import type { TextureExtractionReport } from './model-textures';

type Result = { ok: true; revision: number } | { ok: false; code: string; message: string };
type RunOp = (op: string, args: Record<string, unknown>) => Result;

/** A model's material drawn by a graph, with the images its texture parameters take. */
export interface GraphBinding {
  slot: string;
  ask: GraphMaterialAsk;
  /** Texture parameter → image index in the file. */
  images: Record<string, number>;
}

interface ModelRecord {
  assetId: string;
  kind?: string;
  currentVersion: number;
  materials?: Record<string, string>;
  textures?: Record<string, string>;
  versions: { version: number; sourcePath?: string; convertedFrom?: { sourcePath?: string } }[];
}
interface MaterialRecord {
  materialId: string;
  name: string;
  shader: string;
  instanceOf?: string;
  values?: Record<string, unknown>;
}

const ID_MAX = 64;
const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '');

/** The project material of a graph: one id for every file that brings the same one. */
export function graphMaterialId(ask: GraphMaterialAsk): string {
  return `graph-${createHash('sha256').update(JSON.stringify([ask.graph, ask.parameters])).digest('hex').slice(0, 16)}`;
}

/** The graph materials of a model file, with the images they draw (a slot the file's material does not have is reported in `ignored`). */
export function graphBindings(glb: Uint8Array, settings: GlbImportSettings): GraphBinding[] {
  const parts = readGlb(glb);
  if (typeof parts === 'string') return [];
  const out: GraphBinding[] = [];
  for (const [slot, ask] of Object.entries(settings.graphs)) {
    const has = materialImages(parts.json, slot);
    const missing = Object.values(ask.textures).filter((t) => has[t] === undefined);
    if (missing.length > 0) settings.ignored.push(`materials: "${slot}" has no ${missing.join(', ')} in the file`);
    else out.push({ slot, ask, images: Object.fromEntries(Object.entries(ask.textures).map(([key, t]) => [key, has[t]!])) });
  }
  return out;
}

function content(service: WorkspaceService, projectId: string): { assets: ModelRecord[]; materials: MaterialRecord[] } {
  const captured = service.readCapturedV3(projectId);
  const c = captured.ok ? (captured.read as unknown as { content?: { assets?: ModelRecord[]; materials?: MaterialRecord[] } }).content : undefined;
  return { assets: c?.assets ?? [], materials: c?.materials ?? [] };
}

/** The texture assets of a binding's images (null: an image is not a texture asset). */
function valuesOf(b: GraphBinding, textures: Record<string, string> | undefined): Record<string, string> | null {
  const values = Object.entries(b.images).map(([key, image]) => [key, textures?.[String(image)]] as const);
  return values.every(([, id]) => id !== undefined) ? (Object.fromEntries(values) as Record<string, string>) : null;
}

const same = (a: Record<string, unknown> | undefined, b: Record<string, unknown>): boolean => a !== undefined && Object.keys(a).length === Object.keys(b).length && Object.entries(b).every(([k, v]) => a[k] === v);

/** Make and bind the graph materials of one new model (`find`: its record). Answers what could not be done. */
export function bindGraphMaterials(service: WorkspaceService, projectId: string, find: (r: ModelRecord) => boolean, bindings: readonly GraphBinding[], run: RunOp): string[] {
  const failed: string[] = [];
  const bound: Record<string, string> = {};
  const model = content(service, projectId).assets.find((a) => (a.kind ?? 'model') === 'model' && find(a));
  if (model === undefined) return failed;
  for (const b of bindings) {
    // What the import request bound itself stays.
    if (model.materials?.[b.slot] !== undefined) continue;
    const refuse = (why: string): void => void failed.push(`materials: "${b.slot}" keeps the file's plain material: ${why}`);
    const values = valuesOf(b, model.textures);
    if (values === null) {
      refuse('its images are not texture assets (import the model with extractTextures)');
      continue;
    }
    const { materials } = content(service, projectId);
    const parent = graphMaterialId(b.ask);
    if (!materials.some((m) => m.materialId === parent)) {
      const made = run('setMaterial', { material: { materialId: parent, name: b.ask.name, shader: 'standard', params: {}, textures: {}, graph: b.ask.graph, parameters: b.ask.parameters } });
      if (!made.ok) {
        refuse(made.message);
        continue;
      }
    }
    const base = slug(`${model.assetId}-${b.slot}`).slice(0, ID_MAX - 4);
    let id = base;
    let there = materials.find((m) => m.materialId === id);
    for (let n = 2; there !== undefined && !(there.instanceOf === parent && same(there.values, values)); n += 1) {
      id = `${base}-${n}`;
      there = materials.find((m) => m.materialId === id);
    }
    if (there === undefined) {
      const made = run('setMaterial', { material: { materialId: id, name: `${model.assetId}: ${b.ask.name}`.slice(0, 128), shader: 'standard', params: {}, textures: {}, instanceOf: parent, values } });
      if (!made.ok) {
        refuse(made.message);
        continue;
      }
    }
    bound[b.slot] = id;
  }
  if (Object.keys(bound).length === 0) return failed;
  const set = run('setAssetOptions', { assetId: model.assetId, materials: { ...model.materials, ...bound } });
  if (!set.ok) failed.push(`materials: ${set.message}`);
  return failed;
}

/**
 * Before a changed model file is imported again with `next` as its image textures: its instances that show the images of
 * the version before take the new ones. An instance whose textures were changed by hand stays.
 */
export function followImages(service: WorkspaceService, projectId: string, assetId: string, bindings: readonly GraphBinding[], next: Record<string, string>, run: RunOp): Result | null {
  const { assets, materials } = content(service, projectId);
  const model = assets.find((a) => a.assetId === assetId);
  const before = new Set(Object.values(model?.textures ?? {}));
  let last: Result | null = null;
  for (const b of bindings) {
    const instance = materials.find((m) => m.materialId === model?.materials?.[b.slot]);
    const values = valuesOf(b, next);
    if (instance?.instanceOf === undefined || values === null || same(instance.values, { ...instance.values, ...values })) continue;
    if (!Object.keys(values).every((key) => before.has(String(instance.values?.[key])))) continue;
    last = run('setMaterial', { material: { ...instance, values: { ...instance.values, ...values } } });
    if (!last.ok) return last;
  }
  return last;
}

/**
 * After an import command the route ran: the graph materials of its new models, each command at the revision after the
 * one before it. What could not be done joins the import's `settingsIgnored`.
 */
export function bindAfterImport(
  service: WorkspaceService,
  projectId: string,
  envelope: Record<string, unknown>,
  revision: number,
  models: readonly { path?: string; bindings: GraphBinding[] }[],
  run: (request: Record<string, unknown>) => Result,
  report: FolderImportReport | TextureExtractionReport,
): void {
  let expectedRevision = revision;
  const args = envelope['args'] as Record<string, unknown>;
  const step: RunOp = (op, a) => {
    const id = createHash('sha256').update(`${String(envelope['requestId'])}:${op}:${JSON.stringify(a)}`).digest('hex').slice(0, 32);
    const r = run({ ...envelope, op, args: a, requestId: `req-${id}`, expectedRevision });
    if (r.ok) expectedRevision = r.revision;
    return r;
  };
  for (const { path, bindings } of models) {
    const failed = bindGraphMaterials(service, projectId, (r) => (path === undefined ? r.assetId === args['assetId'] : fileOf(r) === path), bindings, step);
    if (failed.length === 0) continue;
    if ('folder' in report) (report.settingsIgnored ??= []).push({ path: path!, settings: failed });
    else (report.settingsIgnored ??= []).push(...failed);
  }
}

/** The game folder file of a record's current version. */
function fileOf(r: ModelRecord): string | undefined {
  const v = r.versions.find((x) => x.version === r.currentVersion);
  return v?.convertedFrom?.sourcePath ?? v?.sourcePath;
}
