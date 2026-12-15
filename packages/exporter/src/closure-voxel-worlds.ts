/**
 * The voxel worlds an export ships.
 *
 * Every world a scene's `voxelWorld` component names ships its listed
 * region files whole, each as a content-addressed file
 * (`content/sha256/<digest>`), and the build's catalog lists the world
 * (`voxelWorlds`: its manifest fields and every file's name, digest and
 * length), and its far cache's files beside them when it is built (the far field's nodes,
 * as built at the world's revision). The exported game reads them through
 * its content reader, never by range (it has no backend). A world a scene names that the project
 * does not hold, or whose listed file is missing, fails the export.
 *
 * Its large plants ship as the row's `plants`: the generated lists with
 * the overrides applied (the overrides file is authoring data, never
 * read here); their species' models ship with the dressings that name
 * them, and their cells are in the flattened region files.
 *
 * Each structure grid the project's structure objects place ships its
 * region files the same way, with where it stands (the row's `grids`);
 * never resampled into the world grid. A structure's definition and its
 * overrides are authoring data: the scenes ship without the `voxelStructure`
 * component and the overrides files are never read; a fog body's definition
 * likewise. What a game's fluids read ships: a water body's record whole
 * (level, seed, reach, material, source) and a spline's flow guide and the
 * kind and liquid of its `voxels` section (its bed, shoulders and clearance
 * are authoring data).
 *
 * The files are found here, not read: the output copies them one at a
 * time and checks each against the digest the backend gave, so a world
 * edited while the export runs fails it instead of shipping mixed files.
 */
import { VOXEL_FAR_CACHE_BUILDING_PROBLEM, type ShippedPlant, type ShippedVoxelWorld } from '@thirdlight/project-model';

/** One listed region file of a world, where the backend has it. */
export interface ExportVoxelFile {
  readonly name: string;
  /** Its path on disk. */
  readonly path: string;
  /** SHA-256 of its bytes as the backend last read or wrote them. */
  readonly digest: string;
  readonly byteLength: number;
}

/** A world as the backend holds it now. */
export type ExportVoxelWorldAnswer =
  | {
      readonly ok: true;
      readonly world: Omit<ShippedVoxelWorld, 'files' | 'far'>;
      readonly files: readonly ExportVoxelFile[];
      /** The placed structure grids: each one's id, place, structure's box and region files (absent: none). */
      readonly grids?: ReadonlyArray<{ readonly id: number; readonly position: readonly [number, number, number]; readonly yawRad: number; readonly box: NonNullable<ShippedVoxelWorld['grids']>[number]['box']; readonly files: readonly ExportVoxelFile[] }>;
      /** The world's far cache at that revision (`L<level>/<name>` files): shipped beside its region files, for the far field. */
      readonly far?: { readonly minLevel: number; readonly maxLevel: number; readonly files: readonly ExportVoxelFile[]; readonly bakeLevel?: number };
      /** Why the world ships without its far cache (still being built when the backend stopped waiting). */
      readonly farNote?: string;
      /** Its large plants with the overrides applied (absent: none): the row's `plants`, drawn as stored copies. */
      readonly plants?: readonly ShippedPlant[];
    }
  | { readonly ok: false; readonly code: string; readonly message: string };

/** The backend's voxel worlds, for an export (injected; the exporter never opens a world folder itself). */
export interface ExportVoxelWorlds {
  files(projectId: string, world: string): Promise<ExportVoxelWorldAnswer>;
}

/** A region file to copy into the output. */
export interface ShippedVoxelFileCopy {
  /** Its path in the output (`content/sha256/<digest>`). */
  readonly path: string;
  readonly digest: string;
  readonly byteLength: number;
  /** Where it is read from. */
  readonly source: string;
}

/** The world names the scenes' `voxelWorld` components name, sorted, each once. */
export function referencedVoxelWorlds(scenes: readonly unknown[]): string[] {
  const names = new Set<string>();
  for (const sc of scenes) {
    const entities = (sc as { entities?: unknown } | null)?.entities;
    if (!Array.isArray(entities)) continue;
    for (const e of entities) {
      const world = (e as { components?: { voxelWorld?: { world?: unknown } } } | null)?.components?.voxelWorld?.world;
      if (typeof world === 'string') names.add(world);
    }
  }
  return [...names].sort();
}

/** Components that are only authoring definitions of voxels (a building, a fog body): an export ships their voxels, never them. */
const VOXEL_DEFINITIONS: readonly string[] = ['voxelStructure', 'fogBody'];

/** What a shipped spline keeps of its `voxels` section: the kind (a river is one) and its material (a river's liquid; the section requires one). */
const SHIPPED_SPLINE_VOXELS: readonly string[] = ['kind', 'material'];

/** A scene as an export ships it: its structure and fog body objects without their definitions, its splines' `voxels` sections down to their kind and material (the voxels ship). */
export function withoutStructureDefinitions<T>(scene: T): T {
  const entities = (scene as { entities?: unknown } | null)?.entities;
  const comps = (e: unknown): Record<string, unknown> | undefined => (e as { components?: Record<string, unknown> } | null)?.components;
  const splineVoxels = (e: unknown): boolean => (comps(e)?.['spline'] as { voxels?: unknown } | undefined)?.voxels !== undefined;
  const holds = (e: unknown): boolean => VOXEL_DEFINITIONS.some((k) => comps(e)?.[k] !== undefined) || splineVoxels(e);
  if (!Array.isArray(entities) || !entities.some(holds)) return scene;
  return {
    ...scene,
    entities: entities.map((e) => {
      if (!holds(e)) return e;
      const c = Object.fromEntries(Object.entries(comps(e)!).filter(([k]) => !VOXEL_DEFINITIONS.includes(k)));
      if (splineVoxels(e)) {
        const spline = c['spline'] as Record<string, unknown>;
        const voxels = Object.fromEntries(Object.entries(spline['voxels'] as Record<string, unknown>).filter(([k]) => SHIPPED_SPLINE_VOXELS.includes(k)));
        c['spline'] = { ...spline, voxels };
      }
      return { ...(e as object), components: c };
    }),
  } as T;
}

/**
 * The worlds the scenes name, with their files: the catalog rows and the
 * files to copy (a file two worlds hold byte for byte is copied once).
 */
export async function shipVoxelWorlds(
  port: ExportVoxelWorlds | undefined,
  projectId: string,
  names: readonly string[],
): Promise<{ ok: true; worlds: ShippedVoxelWorld[]; files: ShippedVoxelFileCopy[]; notes: Array<{ code: string; message: string }> } | { ok: false; message: string }> {
  if (names.length === 0) return { ok: true, worlds: [], files: [], notes: [] };
  if (port === undefined) return { ok: false, message: `the scenes name voxel world ${names[0]!}, and this backend gives the export no voxel worlds` };
  const worlds: ShippedVoxelWorld[] = [];
  const files = new Map<string, ShippedVoxelFileCopy>();
  const notes: Array<{ code: string; message: string }> = [];
  for (const name of names) {
    const got = await port.files(projectId, name);
    if (!got.ok) return { ok: false, message: `voxel world ${name}: ${got.message} (${got.code})` };
    if (got.farNote !== undefined) notes.push({ code: VOXEL_FAR_CACHE_BUILDING_PROBLEM, message: got.farNote });
    const row = (f: ExportVoxelFile): { name: string; digest: string; byteLength: number } => ({ name: f.name, digest: f.digest, byteLength: f.byteLength });
    const grids = (got.grids ?? []).map((g) => ({ id: g.id, position: [g.position[0], g.position[1], g.position[2]] as const, yawRad: g.yawRad, box: { minX: g.box.minX, minY: g.box.minY, minZ: g.box.minZ, maxX: g.box.maxX, maxY: g.box.maxY, maxZ: g.box.maxZ }, files: g.files.map(row) }));
    worlds.push({ ...got.world, world: name, files: got.files.map(row), ...(got.far !== undefined ? { far: { minLevel: got.far.minLevel, maxLevel: got.far.maxLevel, files: got.far.files.map(row), ...(got.far.bakeLevel !== undefined ? { bakeLevel: got.far.bakeLevel } : {}) } } : {}), ...(grids.length > 0 ? { grids } : {}), ...(got.plants !== undefined && got.plants.length > 0 ? { plants: got.plants } : {}) });
    for (const f of [...got.files, ...(got.far?.files ?? []), ...(got.grids ?? []).flatMap((g) => g.files)]) if (!files.has(f.digest)) files.set(f.digest, { path: `content/sha256/${f.digest}`, digest: f.digest, byteLength: f.byteLength, source: f.path });
  }
  return { ok: true, worlds, files: [...files.values()].sort((a, b) => (a.path < b.path ? -1 : 1)), notes };
}
