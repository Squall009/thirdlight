/**
 * The import settings a model file brings itself, so that nothing has to be set by hand after its import:
 *
 *     extras.thirdlight.import = {
 *       version: 1,
 *       lod: { screenSizes: [0.5, 0.25, 0.12], cullSize: 0.01 },
 *       capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9, 0] },
 *       materials: {
 *         bark: { shader: "foliage", windDistance: 40 },
 *         hair: { shader: "graph", name: "Hair", graph: {nodes, edges}, parameters: [{key: "colour", type: "texture", default: ""}],
 *                 textures: { colour: "baseColorTexture" } }
 *       }
 *     }
 *
 * in the glTF document's own `extras`. `lod` and `capsule` are what `setAssetOptions` takes. `materials` names materials of the
 * file that are drawn as foliage (moved by the wind out to `windDistance` metres) with the file's own textures; the
 * models of a project share one project material per distance, made when the first of them comes in. A material drawn by a
 * `graph` becomes one project material too, shared by every file that brings the same graph, and an instance of it for the
 * model, whose texture parameters are the file's own images (`textures`: parameter → the slot of the file's material).
 *
 * They are the settings of a new asset only: afterwards the asset's record holds them, to be changed like any other, and
 * a re-import leaves the record as it is. A setting that is not valid is left out and reported, never a reason to
 * refuse the file.
 */
import { MATERIAL_PARAMS, canonicalModelCapsule, canonicalModelLod, modelCapsuleProblems, modelLodProblems, type ModelCapsule, type ModelLodSettings } from '@thirdlight/project-model';
import { isPlainObject, readGlb } from '@thirdlight/shared';

import { sha256HexNative } from './digest';

export const GLB_IMPORT_SETTINGS_VERSION = 1;

/** What a model file asks for. */
export interface GlbImportSettings {
  lod?: ModelLodSettings;
  /** The collision capsule of a character. */
  capsule?: ModelCapsule;
  /** Material name in the file → how far the wind moves it (metres). */
  foliage: Record<string, number>;
  /** Material name in the file → the graph that draws it. */
  graphs: Record<string, GraphMaterialAsk>;
  /** Settings of the file that were not taken, and why. */
  ignored: string[];
}

/** A material of the file drawn by a graph the file brings (its graph and parameters are checked by `setMaterial`). */
export interface GraphMaterialAsk {
  name: string;
  graph: Record<string, unknown>;
  parameters: Record<string, unknown>[];
  /** Texture parameter → the texture slot of the file's material whose image it takes (`baseColorTexture`, …). */
  textures: Record<string, string>;
}

/** A project material foliage models share. */
export interface FoliageMaterial {
  materialId: string;
  name: string;
  shader: 'foliage';
  params: { windDistance: number };
  textures: Record<string, never>;
}

/** A project material drawn by a graph that model files bring. */
export interface SharedGraphMaterial {
  materialId: string;
  name: string;
  shader: 'standard';
  params: Record<string, never>;
  textures: Record<string, never>;
  graph: Record<string, unknown>;
  parameters: Record<string, unknown>[];
}

/** Whether the engine's foliage takes this wind distance. */
function inRange(windDistance: number): boolean {
  const spec = MATERIAL_PARAMS.foliage['windDistance'];
  return spec?.kind === 'number' && windDistance >= spec.min && windDistance <= spec.max;
}

/** A graph material as the file gives it (null: not one). */
function graphOf(m: Record<string, unknown>): GraphMaterialAsk | null {
  const { name = 'Graph', graph, parameters = [], textures = {} } = m;
  if (typeof name !== 'string' || !isPlainObject(graph) || !Array.isArray(parameters) || !parameters.every(isPlainObject) || !isPlainObject(textures)) return null;
  const pictured = new Set(parameters.filter((p) => p['type'] === 'texture').map((p) => p['key']));
  if (!Object.entries(textures).every(([key, slot]) => pictured.has(key) && typeof slot === 'string')) return null;
  return { name, graph, parameters, textures: textures as Record<string, string> };
}

/** The file's own import settings (null: it has none, or is no readable GLB). */
export function readGlbImportSettings(glb: Uint8Array): GlbImportSettings | null {
  const parts = readGlb(glb);
  if (typeof parts === 'string') return null;
  const extras = parts.json['extras'];
  const own = isPlainObject(extras) && isPlainObject(extras['thirdlight']) ? extras['thirdlight']['import'] : undefined;
  if (own === undefined) return null;
  const out: GlbImportSettings = { foliage: {}, graphs: {}, ignored: [] };
  if (!isPlainObject(own) || own['version'] !== GLB_IMPORT_SETTINGS_VERSION) {
    out.ignored.push(`thirdlight.import: version ${GLB_IMPORT_SETTINGS_VERSION} is read`);
    return out;
  }
  if (own['lod'] !== undefined) {
    const problem = modelLodProblems(own['lod'], 'lod')[0];
    const lod = problem === undefined ? canonicalModelLod(own['lod'] as ModelLodSettings) : undefined;
    if (problem !== undefined) out.ignored.push(`lod: ${problem.message}`);
    else if (lod !== undefined) out.lod = lod;
  }
  if (own['capsule'] !== undefined) {
    const problem = modelCapsuleProblems(own['capsule'], 'capsule')[0];
    if (problem !== undefined) out.ignored.push(`capsule: ${problem.message}`);
    else out.capsule = canonicalModelCapsule(own['capsule'] as ModelCapsule);
  }
  if (own['materials'] === undefined) return out;
  if (!isPlainObject(own['materials'])) {
    out.ignored.push('materials: an object {<material name>: {shader, …}} is read');
    return out;
  }
  const list = parts.json['materials'];
  const names = new Set((Array.isArray(list) ? list : []).map((m) => (isPlainObject(m) ? m['name'] : undefined)));
  for (const [name, m] of Object.entries(own['materials'])) {
    const far = isPlainObject(m) ? m['windDistance'] : undefined;
    const drawn = isPlainObject(m) && m['shader'] === 'graph' ? graphOf(m) : undefined;
    if (!names.has(name)) out.ignored.push(`materials: the file has no material "${name}"`);
    else if (drawn === null) out.ignored.push(`materials: "${name}" is not {shader: "graph", graph: {nodes, edges}, parameters: [{key, type, default}], textures: {<texture parameter>: <slot>}}`);
    else if (drawn !== undefined) out.graphs[name] = drawn;
    else if (!isPlainObject(m) || m['shader'] !== 'foliage' || typeof far !== 'number' || !inRange(far)) out.ignored.push(`materials: "${name}" is not {shader: "foliage", windDistance: metres}`);
    else out.foliage[name] = far;
  }
  return out;
}

/** The project material of a wind distance: one id for every file that asks for it. */
export function foliageMaterialOf(windDistance: number): FoliageMaterial {
  return { materialId: `foliage-wind-${String(windDistance).replace('.', '-')}`, name: `Foliage, wind to ${windDistance} m`, shader: 'foliage', params: { windDistance }, textures: {} };
}

/** The project material of a graph: one id for every file that brings the same one. */
export function graphMaterialOf(ask: GraphMaterialAsk): SharedGraphMaterial {
  const digest = sha256HexNative(new TextEncoder().encode(JSON.stringify([ask.graph, ask.parameters])));
  return { materialId: `graph-${digest.slice(0, 16)}`, name: ask.name, shader: 'standard', params: {}, textures: {}, graph: ask.graph, parameters: ask.parameters };
}

/** Whether an id is one `graphMaterialOf` gives. */
export const isGraphMaterialId = (id: string): boolean => /^graph-[0-9a-f]{16}$/.test(id);

const ID_MAX = 64;

/** The id of a model's own instance of a graph material, for one material of its file (`-2`, `-3` … after it when another material has it: room is left for that). */
export function graphInstanceId(assetId: string, slot: string): string {
  return `${assetId}-${slot}`.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, ID_MAX - 4);
}

/** The publish fields a file's settings give a new model's record. */
export function recordFieldsOf(settings: GlbImportSettings): { lod?: ModelLodSettings; capsule?: ModelCapsule; materials?: Record<string, string> } {
  const bound = Object.entries(settings.foliage).map(([name, far]) => [name, foliageMaterialOf(far).materialId]);
  return { ...(settings.lod !== undefined ? { lod: settings.lod } : {}), ...(settings.capsule !== undefined ? { capsule: settings.capsule } : {}), ...(bound.length > 0 ? { materials: Object.fromEntries(bound) as Record<string, string> } : {}) };
}
