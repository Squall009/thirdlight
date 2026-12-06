/**
 * Stamped objects through the commands: after a project command, and after
 * each undo or redo of one, the prop overlays of every world whose stamped
 * objects, model records or structure grids it changed are written again
 * from the records (voxel-props.ts), as one write a world after the
 * structures', splines', water's and fog's. The overlay is on no line of
 * strokes: it is what the records make, so stepping the records writes it.
 *
 * **A model's first stamp** in a project (a stamped object whose model has a
 * stamp and no `voxelStamp` yet) makes its two stamp materials in the same
 * undo step: one `setMaterial` each (plain terrain materials named after the
 * model in the mean colour of its solid and its cover parts, the next free
 * voxel ids) and the model's `voxelStamp` by `setAssetOptions`, run after the
 * command and grouped with it into one step.
 */
import { randomBytes } from 'node:crypto';
import {
  freeVoxelId,
  materialMeanAlbedo,
  modelColourSources,
  modelStampAlbedo,
  newMaterialId,
  readModelGeometry,
  resolveMaterialInstances,
  sceneStructures,
  stampColourPicks,
  stampedObjects,
  stampMaterialRecord,
  structureDefinitionOf,
  structurePlacementOf,
  largePlantTable,
  changedPlantTiles,
  tableHasPlants,
  type DressingDef,
  type MaterialDef,
  type PlacedPlant,
} from '@thirdlight/project-model';
import { chunkGrid, type ChunkEdge, type PropStamp, type StructureDefinition, type StructureGenerator } from '@thirdlight/voxel';
import type { MutationResult } from '@thirdlight/commands';
import { ensurePropStamp, type StampImageDecode } from './prop-stamps';
import { heldMaterialIds } from './plant-materials';
import type { WorkspaceService } from './types';
import { propChunkWrites, propPlacements, readStampFile, stampMaterialsOf, stampedWorlds, type PropGrid, type PropModel, type PropRecords } from './voxel-props';
import type { VoxelCommandApplied, VoxelWorldError, VoxelWorlds } from './voxel-worlds';

/** A project as the writer reads it: every scene once, its content block (model records, materials, dressings), and its worlds' large plants as their files hold them. */
export interface ProjectRecords {
  readonly scenes: readonly unknown[];
  readonly content: unknown;
  /** Each world's large plants, overrides applied (voxel-plants.ts; absent: none read). */
  readonly plants?: ReadonlyMap<string, readonly PlacedPlant[]>;
}

/** The model a plant's species places, and the piece of it (null: its dressing or species is gone). */
function plantModel(content: unknown, p: Pick<PlacedPlant, 'dressing' | 'species'>): { readonly model: string; readonly piece?: string } | null {
  const dressings = ((content as { dressings?: unknown } | null)?.dressings ?? []) as DressingDef[];
  const s = dressings.find((d) => d.dressingId === p.dressing)?.species[p.species];
  return s === undefined ? null : { model: s.model, ...(s.piece !== undefined ? { piece: s.piece } : {}) };
}

type AssetLike = { assetId?: unknown; kind?: unknown; displayName?: unknown; currentVersion?: unknown; versions?: Array<{ version?: unknown; sourceDigest?: unknown }>; voxelStamp?: PropModel['voxelStamp'] };

/** The project's scenes and content block as stored now (null: not open). */
export function projectRecords(service: Pick<WorkspaceService, 'readCapturedV3'>, projectId: string): ProjectRecords | null {
  const captured = service.readCapturedV3(projectId);
  if (!captured.ok) return null;
  return { scenes: captured.read.scenes ?? [captured.read.scene], content: captured.read.content };
}

/** The voxel worlds the scenes' `voxelWorld` objects name. */
export function scenesWorlds(scenes: readonly unknown[]): Set<string> {
  const out = new Set<string>();
  for (const sc of scenes) {
    for (const e of ((sc as { entities?: Array<{ components?: Record<string, unknown> } | null> } | null)?.entities ?? [])) {
      const w = (e?.components?.['voxelWorld'] as { world?: unknown } | undefined)?.world;
      if (typeof w === 'string') out.add(w);
    }
  }
  return out;
}

/** Whether any scene holds a stamped object in its one voxel world. */
export function scenesHoldStampedObjects(scenes: readonly unknown[]): boolean {
  return stampedObjects(scenes).length > 0;
}

function modelsOf(content: unknown): Map<string, PropModel & { displayName: string }> {
  const out = new Map<string, PropModel & { displayName: string }>();
  const assets = (content as { assets?: unknown } | null)?.assets;
  for (const a of (Array.isArray(assets) ? assets : []) as AssetLike[]) {
    if (a?.kind !== 'model' || typeof a.assetId !== 'string') continue;
    const v = a.versions?.find((x) => x.version === a.currentVersion);
    if (typeof v?.version !== 'number' || typeof v.sourceDigest !== 'string') continue;
    out.set(a.assetId, { version: v.version, digest: v.sourceDigest, displayName: typeof a.displayName === 'string' ? a.displayName : a.assetId, ...(a.voxelStamp !== undefined ? { voxelStamp: a.voxelStamp } : {}) });
  }
  return out;
}

/** What the writer needs to place stamped objects, read from a project's records (stamps from its import cache). */
export class PropRecordSource {
  /** Stamps decoded by file digest (a digest names its bytes for good). */
  private readonly stamps = new Map<string, PropStamp | null>();

  constructor(
    private readonly service: WorkspaceService,
    private readonly generator: StructureGenerator<StructureDefinition>,
    private readonly decode: StampImageDecode,
  ) {}

  records(projectId: string, read: ProjectRecords): PropRecords {
    const models = modelsOf(read.content);
    const gen = this.generator;
    return {
      scenes: read.scenes,
      models,
      plants: (world) => (read.plants?.get(world) ?? []).flatMap((p) => {
        const m = plantModel(read.content, p);
        return m === null ? [] : [{ id: p.id, assetId: m.model, ...(m.piece !== undefined ? { piece: m.piece } : {}), at: p.at, yaw: p.yaw, scale: p.scale }];
      }),
      grids: (world) => {
        const out = new Map<number, PropGrid>();
        for (const s of sceneStructures(read.scenes)) {
          if (s.component.world !== world || s.transform === null || out.has(s.component.grid)) continue;
          try {
            out.set(s.component.grid, { place: structurePlacementOf(s.component.grid, s.transform), box: gen.box(gen.canonical(structureDefinitionOf(s.component as unknown as Record<string, unknown>))) });
          } catch {
            // A definition the generator refuses writes no grid: nothing stands in it.
          }
        }
        return out;
      },
      stamp: async (assetId, model, piece) => {
        const held = piece === undefined ? model.digest : `${model.digest}\u0000${piece}`;
        if (this.stamps.has(held)) return this.stamps.get(held)!;
        const made = await ensurePropStamp(this.service, projectId, model.digest, () => {
          const r = this.service.readBlob(projectId, { assetId, version: model.version });
          return r.ok ? r.bytes : null;
        }, this.decode, piece);
        const stamp = made.ok ? readStampFile(made.file?.real ?? null) : null;
        // A failure is not kept: the file may be readable on the next step.
        if (made.ok) this.stamps.set(held, stamp);
        return stamp;
      },
    };
  }

  /**
   * The commands that give each model a stamped object of `read` stands for its first stamp materials: two
   * `setMaterial` and one `setAssetOptions` a model, in that order (empty: none due).
   */
  async firstStampCommands(projectId: string, read: ProjectRecords): Promise<Array<{ op: string; args: Record<string, unknown> }>> {
    const models = modelsOf(read.content);
    const materials = ((read.content as { materials?: unknown } | null)?.materials ?? []) as Array<{ materialId: string; voxel?: { id: number } }>;
    const ids = [...materials];
    // Ids the worlds' cells hold with no record are taken too, read only once a model is due its materials.
    let taken: Set<number> | null = null;
    const out: Array<{ op: string; args: Record<string, unknown> }> = [];
    const records = this.records(projectId, read);
    // The models of the large species a world can grow are stamped as its plants: theirs are made with the objects'.
    const table = largePlantTable(read.content as Parameters<typeof largePlantTable>[0]);
    const plantModels = !tableHasPlants(table) || scenesWorlds(read.scenes).size === 0 ? [] : table.dressings.flatMap((d) => d.species.filter((x) => x.class === 'large').map((x) => x.model));
    for (const assetId of [...new Set([...stampedObjects(read.scenes).map((o) => o.assetId), ...plantModels])].sort()) {
      const model = models.get(assetId);
      if (model === undefined || stampMaterialsOf(model.voxelStamp) !== null) continue;
      if ((await records.stamp(assetId, model)) === null) continue;
      const colours = await this.albedo(projectId, assetId, model, read.content);
      const made: number[] = [];
      for (const [part, colour] of [['solid', colours.solid], ['cover', colours.cover]] as const) {
        if (taken === null) {
          const dir = this.service.projectDir(projectId);
          taken = dir === null ? new Set<number>() : heldMaterialIds(dir);
        }
        const voxelId = freeVoxelId(materials, taken);
        if (voxelId === null) return out;
        taken.add(voxelId);
        const name = `${model.displayName} ${part}`;
        const materialId = newMaterialId(ids, name);
        ids.push({ materialId });
        out.push({ op: 'setMaterial', args: { material: stampMaterialRecord(materialId, name, voxelId, colour) } });
        made.push(voxelId);
      }
      out.push({ op: 'setAssetOptions', args: { assetId, voxelStamp: { solid: made[0]!, cover: made[1]! } } });
    }
    return out;
  }

  /**
   * The mean colour of a model's solid and cover parts (mid grey where its file cannot be read), each of its materials
   * read as the page draws it (`stampColourPicks`): its mapped project material's colour × its map's mean, else its
   * extracted texture's mean × its factor, else its own image's.
   */
  private async albedo(projectId: string, assetId: string, model: PropModel, content: unknown): Promise<ReturnType<typeof modelStampAlbedo>> {
    const grey = { solid: [0.5, 0.5, 0.5] as [number, number, number], cover: [0.5, 0.5, 0.5] as [number, number, number] };
    const r = this.service.readBlob(projectId, { assetId, version: model.version });
    if (!r.ok) return grey;
    const g = readModelGeometry(r.bytes, { surface: true });
    const sources = modelColourSources(r.bytes);
    if (!g.ok || typeof sources === 'string') return grey;
    const c = (content ?? {}) as { assets?: unknown; materials?: unknown };
    const assets = (Array.isArray(c.assets) ? c.assets : []) as AssetLike[];
    const own = assets.find((a) => a?.assetId === assetId) as (AssetLike & { materials?: Record<string, string>; textures?: Record<string, string> }) | undefined;
    const materials = resolveMaterialInstances((Array.isArray(c.materials) ? c.materials : []) as MaterialDef[]);
    const picks = stampColourPicks(sources, { ...(own?.materials !== undefined ? { materials: own.materials } : {}), ...(own?.textures !== undefined ? { textures: own.textures } : {}) }, materials);
    // Each material's factor times its texture's mean texel (a texture that cannot be read or decoded: the factor).
    const albedos: Array<[number, number, number]> = [];
    for (const p of picks) {
      const bytes = p.texture === null ? null : p.texture.kind === 'embedded' ? p.texture.bytes : this.textureBytes(projectId, assets, p.texture.assetId);
      const d = bytes === null ? null : await this.decode(bytes);
      albedos.push(materialMeanAlbedo(p, d !== null && d.ok ? d.data : null));
    }
    return modelStampAlbedo(g.geometry, albedos);
  }

  /** A texture asset's current file (null: not a texture of the project, or unreadable). */
  private textureBytes(projectId: string, assets: readonly AssetLike[], assetId: string): Uint8Array | null {
    const a = assets.find((x) => x?.assetId === assetId && x.kind === 'texture');
    const version = a?.currentVersion;
    if (typeof version !== 'number') return null;
    const r = this.service.readBlob(projectId, { assetId, version });
    return r.ok ? r.bytes : null;
  }
}

/** What a step's prop writes answered: each world's write, the ms the writer took and the placements it resampled. */
export interface PropWritesOutcome {
  readonly voxels: VoxelCommandApplied[];
  readonly ms: number;
  readonly resampled: number;
}

/**
 * The prop overlays of every world a step could change written again from the records after it: the worlds the
 * stamped objects stood in before or stand in now, each world's placements compared and its changed chunks written
 * in one write. A refusal other than `no_change` answers why (what was written stands: it is the records' own).
 */
export async function writePropChanges(worlds: VoxelWorlds, source: PropRecordSource, projectId: string, before: ProjectRecords, after: ProjectRecords): Promise<{ ok: true; outcome: PropWritesOutcome } | { ok: false; error: VoxelWorldError }> {
  const names = [...new Set([...stampedWorlds(before.scenes), ...stampedWorlds(after.scenes), ...(before.plants?.keys() ?? []), ...(after.plants?.keys() ?? [])])].sort();
  const voxels: VoxelCommandApplied[] = [];
  let ms = 0;
  let resampled = 0;
  if (names.length === 0) return { ok: true, outcome: { voxels, ms, resampled } };
  const was = source.records(projectId, before);
  const now = source.records(projectId, after);
  for (const world of names) {
    const info = await worlds.info(projectId, world);
    if (!info.ok) continue;
    const grid = chunkGrid(info.manifest.edge as ChunkEdge);
    const t0 = performance.now();
    const plan = propChunkWrites(grid, await propPlacements(was, world), await propPlacements(now, world));
    ms += performance.now() - t0;
    resampled += plan.resampled;
    if (plan.writes.length === 0) continue;
    const r = await worlds.writeProps(projectId, world, plan.writes, null);
    // The plant tiles whose drawn plants the step changed go with the write: a page reads those tiles' rows again.
    const tiles = changedPlantTiles(before.plants?.get(world) ?? [], after.plants?.get(world) ?? []);
    if (r.ok) voxels.push(tiles.length > 0 ? { ...r, plantTiles: tiles } : r);
    else if (r.error.code !== 'no_change') return { ok: false, error: r.error };
  }
  return { ok: true, outcome: { voxels, ms, resampled } };
}

/**
 * Runs a model's first stamp materials after a command (`firstStampCommands`), each as its own project command, and
 * groups them with the command into one undo step. The results in order (each moved the project's revision); a
 * refusal stops there and answers the results so far.
 */
export function runFirstStampCommands(service: Pick<WorkspaceService, 'runCommand' | 'groupHistory' | 'dropRedoTail'>, projectId: string, commands: ReadonlyArray<{ op: string; args: Record<string, unknown> }>, origin: unknown, revision: number): MutationResult[] {
  const out: MutationResult[] = [];
  let at = revision;
  for (const c of commands) {
    const r = service.runCommand({ op: c.op, projectId, requestId: `req-${randomBytes(16).toString('hex')}`, expectedRevision: at, ...(origin !== undefined ? { origin } : {}), args: c.args });
    if (r.ok) at = r.revision;
    out.push(r);
    if (!r.ok) break;
  }
  if (out.length > 0 && out.every((r) => r.ok)) service.groupHistory(projectId, out.length + 1);
  else {
    // One refused: those applied are taken back (the model is stamped on a later step, once its materials can be made).
    for (const r of out.filter((x) => x.ok).reverse()) {
      const u = service.runCommand({ op: 'undo', projectId, requestId: `req-${randomBytes(16).toString('hex')}`, expectedRevision: at, args: {} });
      if (u.ok) at = u.revision;
      void r;
    }
    service.dropRedoTail(projectId);
  }
  return out;
}
