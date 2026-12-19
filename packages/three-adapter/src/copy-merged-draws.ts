/**
 * Merged render objects for stored copies' rows (WebGPU `first-instance` path).
 *
 * Rows that share the complete group key — material instance, canonical vertex
 * layout, pool chunk, world frame, occlusion role, shadow class, near-shadow
 * flag, `receiveShadow`, layers mask, material `side`, and `renderOrder` — draw
 * through one `THREE.Mesh` on the pool chunk's shared `BufferGeometry`. Before
 * each pass, each active group refills its kept per-pass `indirectOffset` array
 * with the argument offsets of its listed member rows; empty groups are never
 * handed to three for that pass.
 *
 * Rows that bind anything per object outside the key and per-draw table (paint
 * streams, depth pyramid reads), multi-material meshes, transparent draws, and
 * unpooled rows remain individual render objects. When `mergedPath` is
 * `per-row`, no merged group objects are created or handed.
 */
import * as THREE from 'three';
import { DECAL_LAYERS_ALL } from '@thirdlight/project-model';
import type { IndirectStorageBufferAttribute } from 'three/webgpu';

import { COPY_POOL_CHUNK_KEY, type CopyGeometryChunk } from './copy-geometry-pool';
import type { CopyRow } from './copy-rows';
import { COPY_MERGED_GROUP_KEY, COPY_ROW_KEY, COPY_ROWS_ATTRIBUTE, rowsPlacement, type CopyRowDraw, type CopyRowPools } from './copy-rows-draw';
import { SHARED_ROWS_KEY } from './copy-share';
import { COVER_DRAW_KEY } from './cover-gpu';
import { disposeSharingGeometry } from './dispose';
import { INSTANCE_SET_KEY } from './instancing';
import type { CopyRowBinding } from './occlusion-instances';
import type { CopyMergedPath } from './occlusion-instances-rule';
import { DECAL_LAYERS_KEY } from './projected-decals';
import { markStaticDraw } from './static-draws';
import { PAINT_COPIES_KEY, PAINT_STREAM_KEY } from './vertex-paint-draw';

export { COPY_MERGED_GROUP_KEY };

/** World key shared by model shares whose holder sits at the origin. */
export const SHARED_ORIGIN_WORLD_KEY = 'origin';

/** Occlusion pass role of a copy row. */
export type CopyOcclusionRole = 'first' | 'both' | 'second';

/** Shadow casting classification of a copy row. */
export type CopyShadowClass = 'static' | 'moving' | 'none';

/** Pass for which merged indirect offsets are gathered. */
export type CopyMergedPass = 'first' | 'second' | 'other' | 'static';

/** All fields that uniquely identify one merged render object group. */
export interface CopyMergedGroupKey {
  readonly materialId: number;
  readonly materialUuid: string;
  readonly layoutKey: string;
  readonly chunkId: number;
  readonly worldKey: string;
  readonly occlusionRole: CopyOcclusionRole;
  readonly shadowClass: CopyShadowClass;
  readonly nearShadow: boolean;
  readonly receiveShadow: boolean;
  readonly layersMask: number;
  readonly side: THREE.Side;
  readonly renderOrder: number;
}

/** Indirect argument layout constants supplied by the culled-instance table. */
export interface CopyMergedArgsLayout {
  readonly argsStride: number;
  readonly argsPass: number;
  readonly argsOther: number;
  staticArgsOffset(tableIndex: number): number;
}

/** Pass-level state used when collecting offsets for all active groups. */
export interface CopyMergedCollectOptions extends CopyMergedArgsLayout {
  readonly ran: boolean;
  readonly ranEarly: boolean;
  readonly ranLate: boolean;
  readonly bothPasses: (row: CopyRow) => boolean;
  readonly isRowListed?: (row: CopyRow, pass: CopyMergedPass) => boolean;
}

/** Pass-level buffers and flags supplied when preparing a group for drawing. */
export interface CopyMergedPassContext {
  readonly argsBuffer: IndirectStorageBufferAttribute;
  readonly staticArgsBuffer: IndirectStorageBufferAttribute;
  readonly ranEarly: boolean;
  readonly ranLate: boolean;
}

const IDENTITY_ELEMENTS = new THREE.Matrix4().elements;

let nextObjectId = 1;
const materialIds = new WeakMap<THREE.Material, number>();
const worldIds = new WeakMap<object, number>();

function materialIdOf(material: THREE.Material): number {
  let id = materialIds.get(material);
  if (id === undefined) {
    id = nextObjectId++;
    materialIds.set(material, id);
  }
  return id;
}

function worldIdOf(world: THREE.Matrix4): number {
  let id = worldIds.get(world);
  if (id === undefined) {
    id = nextObjectId++;
    worldIds.set(world, id);
  }
  return id;
}

/** Whether `matrix` is an exact identity transform (an unmoved holder at the origin). */
function isIdentityMatrix(matrix: THREE.Matrix4): boolean {
  const e = matrix.elements;
  for (let i = 0; i < 16; i += 1) {
    if (e[i] !== IDENTITY_ELEMENTS[i]) return false;
  }
  return true;
}

/** Whether three draws `material` among the transparent draws. */
function isTransparentMaterial(material: THREE.Material): boolean {
  const m = material as THREE.Material & {
    transmission?: number;
    transmissionNode?: { isNode?: boolean } | null;
    backdropNode?: { isNode?: boolean } | null;
  };
  return (
    m.transparent ||
    (m.transmission ?? 0) > 0 ||
    m.transmissionNode?.isNode === true ||
    m.backdropNode?.isNode === true
  );
}

/** Canonical world key for a row: origin shares merge across models; own sets stay isolated. */
export function copyRowWorldKey(world: THREE.Matrix4, sharedWorld: boolean): string {
  if (sharedWorld && isIdentityMatrix(world)) return SHARED_ORIGIN_WORLD_KEY;
  return `w:${worldIdOf(world)}`;
}

/** Shadow class for a copy row. */
export function copyRowShadowClass(row: Pick<CopyRow, 'staticAll' | 'mesh'>): CopyShadowClass {
  if (!row.mesh.castShadow) return 'none';
  return row.staticAll ? 'static' : 'moving';
}

/** Occlusion role for a copy row. */
export function copyRowOcclusionRole(firstPass: boolean, bothPasses: boolean): CopyOcclusionRole {
  if (!firstPass) return 'second';
  return bothPasses ? 'both' : 'first';
}

/** Whether a copy row may join a merged render object group. */
export function isCopyRowMergeEligible(row: CopyRow): boolean {
  if (row.poolLease === null) return false;
  const mesh = row.mesh;
  if (Array.isArray(mesh.material)) return false;
  if (isTransparentMaterial(mesh.material)) return false;
  if (mesh.userData[PAINT_STREAM_KEY] !== undefined) return false;
  if (mesh.userData[PAINT_COPIES_KEY] !== undefined) return false;
  const decalLayers = mesh.userData[DECAL_LAYERS_KEY] as number | undefined;
  if (decalLayers !== undefined && decalLayers !== DECAL_LAYERS_ALL) return false;
  if (row.depth !== null) return false;
  return true;
}

/** Compute the complete group key for an eligible row, or null when it must stay unmerged. */
export function copyMergedGroupKeyOf(
  row: CopyRow,
  firstPass: boolean,
  bothPasses: boolean,
): { key: string; parts: CopyMergedGroupKey } | null {
  if (!isCopyRowMergeEligible(row)) return null;
  const lease = row.poolLease!;
  const material = row.mesh.material as THREE.Material;
  const parts: CopyMergedGroupKey = {
    materialId: materialIdOf(material),
    materialUuid: material.uuid,
    layoutKey: lease.chunk.layout.key,
    chunkId: lease.chunk.id,
    worldKey: copyRowWorldKey(row.world, row.sharedWorld),
    occlusionRole: copyRowOcclusionRole(firstPass, bothPasses),
    shadowClass: copyRowShadowClass(row),
    nearShadow: row.otherOnly,
    receiveShadow: row.mesh.receiveShadow,
    layersMask: row.mesh.layers.mask,
    side: material.side,
    renderOrder: row.mesh.renderOrder,
  };
  const key = [
    parts.materialId,
    parts.materialUuid,
    parts.layoutKey,
    parts.chunkId,
    parts.worldKey,
    parts.occlusionRole,
    parts.shadowClass,
    parts.nearShadow ? 1 : 0,
    parts.receiveShadow ? 1 : 0,
    parts.layersMask,
    parts.side,
    parts.renderOrder,
  ].join('|');
  return { key, parts };
}

/** Build a lightweight geometry wrapper sharing a chunk's buffers with the row-draw marker attribute. */
function buildMergedGeometry(chunk: CopyGeometryChunk): THREE.InstancedBufferGeometry {
  const source = chunk.geometry;
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.name = `merged-chunk-${chunk.id}`;
  for (const [name, attr] of Object.entries(source.attributes)) {
    geometry.setAttribute(name, attr);
  }
  if (source.index !== null) geometry.setIndex(source.index);
  if (geometry.getAttribute(COPY_ROWS_ATTRIBUTE) === undefined) {
    const pos = geometry.getAttribute('position');
    if (pos !== undefined) geometry.setAttribute(COPY_ROWS_ATTRIBUTE, pos);
  }
  // Keep instanceCount >= 1 so three's draw parameter builder never skips the indirect draw whole.
  geometry.instanceCount = 1;
  geometry.userData[COPY_POOL_CHUNK_KEY] = chunk;
  return geometry;
}

/** One merged render object shared by every copy row matching {@link CopyMergedGroupKey}. */
export class CopyMergedGroup {
  readonly geometry: THREE.InstancedBufferGeometry;
  readonly mesh: THREE.Mesh;
  readonly binding: CopyRowBinding = { mode: 0, list: 0, row: null };
  readonly members = new Set<CopyRow>();
  /** Reused per-pass indirect byte offset arrays (refilled in place, never reallocated). */
  readonly offsets: Record<CopyMergedPass, number[]> = {
    first: [],
    second: [],
    other: [],
    static: [],
  };
  private readonly world: THREE.Matrix4;
  private boundsDirty = true;

  constructor(
    readonly key: string,
    readonly keyParts: CopyMergedGroupKey,
    readonly material: THREE.Material,
    readonly chunk: CopyGeometryChunk,
    world: THREE.Matrix4,
    getPools: () => CopyRowPools | null,
    mergedPath: CopyMergedPath,
  ) {
    this.world = world;
    this.geometry = buildMergedGeometry(chunk);
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.name = `copy-merged:${keyParts.chunkId}:${keyParts.occlusionRole}`;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = keyParts.shadowClass !== 'none';
    this.mesh.receiveShadow = keyParts.receiveShadow;
    this.mesh.layers.mask = keyParts.layersMask;
    this.mesh.renderOrder = keyParts.renderOrder;
    this.mesh.matrixAutoUpdate = false;
    this.syncWorld();
    markStaticDraw(this.mesh, true);

    const rowDraw: CopyRowDraw = {
      binding: this.binding,
      local: new THREE.Matrix4(),
      bend: 1,
      mergedPath,
      pools: getPools,
    };
    this.mesh.userData[COPY_ROW_KEY] = rowDraw;
    this.mesh.userData[COVER_DRAW_KEY] = rowsPlacement;
    this.mesh.userData[SHARED_ROWS_KEY] = true;
    this.mesh.userData[INSTANCE_SET_KEY] = true;
    this.mesh.userData[COPY_MERGED_GROUP_KEY] = this;
    // Picking always runs against the owning copy sets or shares, never the pool buffer.
    this.mesh.raycast = () => undefined;
  }

  /** Copy the group's world transform onto its mesh when the group does not sit at the origin. */
  syncWorld(): void {
    if (this.keyParts.worldKey === SHARED_ORIGIN_WORLD_KEY) {
      this.mesh.matrix.identity();
      this.mesh.matrixWorld.identity();
    } else {
      this.mesh.matrix.copy(this.world);
      this.mesh.matrixWorld.copy(this.world);
    }
  }

  /** Keep the wrapper geometry's bounding sphere from its members so decals never bound the raw pool chunk. */
  syncBounds(): void {
    const all = this.geometry.boundingSphere ?? new THREE.Sphere();
    all.makeEmpty();
    for (const r of this.members) {
      const mg = r.mesh.geometry;
      if (mg.boundingSphere === null) mg.computeBoundingSphere();
      if (mg.boundingSphere !== null && !mg.boundingSphere.isEmpty()) all.union(mg.boundingSphere);
    }
    if (all.isEmpty()) all.set(new THREE.Vector3(), 0);
    this.geometry.boundingSphere = all;
    this.boundsDirty = false;
  }

  addMember(row: CopyRow): void {
    this.members.add(row);
    this.binding.row ??= row;
    this.boundsDirty = true;
  }

  removeMember(row: CopyRow): void {
    this.members.delete(row);
    this.boundsDirty = true;
    if (this.binding.row === row) {
      const next = this.members.values().next();
      this.binding.row = next.done ? null : next.value;
    }
  }

  /** Clear every pass offset array in place (retaining allocated capacity). */
  resetOffsets(): void {
    this.offsets.first.length = 0;
    this.offsets.second.length = 0;
    this.offsets.other.length = 0;
    this.offsets.static.length = 0;
  }

  /**
   * Bind pass-level mode, list flag, indirect buffer, and refilled offset array.
   * Returns false when this group has no offsets for `pass` and must not be handed to three.
   */
  preparePass(
    pass: CopyMergedPass,
    indirectBuffer: IndirectStorageBufferAttribute,
    mode: number,
    useList: boolean,
  ): boolean {
    const list = this.offsets[pass];
    if (list.length === 0) return false;
    this.binding.mode = mode;
    this.binding.list = useList ? 1 : 0;
    const g = this.geometry as THREE.BufferGeometry & {
      indirect: unknown;
      indirectOffset: number | number[];
      instanceCount: number;
    };
    g.indirect = indirectBuffer;
    g.indirectOffset = list;
    // Never let instanceCount reach 0, or three skips the indirect draw entirely.
    if (g.instanceCount < 1) g.instanceCount = 1;
    this.syncWorld();
    if (this.boundsDirty) this.syncBounds();
    return true;
  }

  dispose(): void {
    this.members.clear();
    this.resetOffsets();
    this.binding.row = null;
    delete this.mesh.userData[COPY_MERGED_GROUP_KEY];
    delete this.mesh.userData[COPY_ROW_KEY];
    delete this.mesh.userData[COVER_DRAW_KEY];
    delete this.mesh.userData[SHARED_ROWS_KEY];
    delete this.mesh.userData[INSTANCE_SET_KEY];
    disposeSharingGeometry(this.geometry, []);
  }
}

/** Manages all active {@link CopyMergedGroup}s for one culled-instance table. */
export class CopyMergedDraws {
  private readonly byKey = new Map<string, CopyMergedGroup>();
  private readonly byObject = new Map<THREE.Object3D, CopyMergedGroup>();
  private readonly rowKey = new Map<CopyRow, string>();
  private readonly emitted: Record<CopyMergedPass, Set<CopyMergedGroup>> = {
    first: new Set(),
    second: new Set(),
    other: new Set(),
    static: new Set(),
  };
  private issuedCount = 0;

  constructor(
    private readonly getPools: () => CopyRowPools | null,
    readonly mergedPath: CopyMergedPath,
    private readonly getPassContext?: () => CopyMergedPassContext,
    private readonly getCollectOpts?: () => CopyMergedCollectOptions,
  ) {}

  /** Number of active merged group render objects. */
  get size(): number {
    return this.byKey.size;
  }

  /** Total indirect offsets handed across passes during the current frame. */
  get offsetsIssued(): number {
    return this.issuedCount;
  }

  /** Reset per-frame diagnostics counters and per-pass emit tracking. */
  beginFrame(): void {
    this.issuedCount = 0;
    this.emitted.first.clear();
    this.emitted.second.clear();
    this.emitted.other.clear();
    this.emitted.static.clear();
  }

  /** Reset emit tracking and refresh offsets for `pass` if configured. */
  beginPass(pass: CopyMergedPass, isRowListed?: (row: CopyRow, pass: CopyMergedPass) => boolean): void {
    this.emitted[pass].clear();
    if (this.mergedPath === 'first-instance' && this.getCollectOpts !== undefined) {
      const base = this.getCollectOpts();
      this.collectPassOffsets(pass, isRowListed !== undefined ? { ...base, isRowListed } : base);
    }
  }

  /** Active merged group owning `object`, or null when `object` draws individually. */
  groupOfObject(object: THREE.Object3D): CopyMergedGroup | null {
    return this.byObject.get(object) ?? null;
  }

  /** All live merged groups. */
  groups(): IterableIterator<CopyMergedGroup> {
    return this.byKey.values();
  }

  /**
   * Synchronize group membership with the current frame's copy rows and any
   * static-only rows. On the `per-row` path, all groups are cleared so every
   * row keeps its own render object.
   */
  sync(
    frameRows: readonly CopyRow[],
    opts: {
      firstPass(row: CopyRow): boolean;
      bothPasses(row: CopyRow): boolean;
      extraStaticRows?: readonly CopyRow[];
    },
  ): void {
    if (this.mergedPath !== 'first-instance') {
      if (this.byKey.size > 0) this.clear();
      return;
    }

    const active = new Set<CopyRow>();
    const syncRow = (row: CopyRow): void => {
      if (active.has(row)) return;
      active.add(row);
      const first = opts.firstPass(row);
      const both = opts.bothPasses(row);
      const computed = copyMergedGroupKeyOf(row, first, both);
      if (computed === null) {
        this.detachRow(row);
        return;
      }
      const prevKey = this.rowKey.get(row);
      if (prevKey === computed.key) return;
      if (prevKey !== undefined) this.detachRow(row);

      let group = this.byKey.get(computed.key);
      if (group === undefined) {
        group = new CopyMergedGroup(
          computed.key,
          computed.parts,
          row.mesh.material as THREE.Material,
          row.poolLease!.chunk,
          row.world,
          this.getPools,
          this.mergedPath,
        );
        this.byKey.set(computed.key, group);
      }
      group.addMember(row);
      this.rowKey.set(row, computed.key);
      this.byObject.set(row.mesh, group);
    };

    for (const row of frameRows) syncRow(row);
    if (opts.extraStaticRows !== undefined) {
      for (const row of opts.extraStaticRows) syncRow(row);
    }

    for (const row of [...this.rowKey.keys()]) {
      if (!active.has(row)) this.detachRow(row);
    }
  }

  /**
   * Refill every group's per-pass `indirectOffset` arrays in place from the
   * current frame's listed rows (never allocating new arrays).
   */
  collectOffsets(opts: CopyMergedCollectOptions): void {
    for (const pass of ['first', 'second', 'other', 'static'] as const) {
      this.collectPassOffsets(pass, opts);
    }
  }

  /**
   * Refill every group's `indirectOffset` array for one `pass` in place
   * (never allocating a new array).
   */
  collectPassOffsets(pass: CopyMergedPass, opts: CopyMergedCollectOptions): void {
    for (const group of this.byKey.values()) {
      const list = group.offsets[pass];
      list.length = 0;
      for (const row of group.members) {
        if (row.cap <= 0 || row.copies < 0) continue;

        if (pass === 'static') {
          if (row.staticAll && (opts.isRowListed === undefined || opts.isRowListed(row, 'static'))) {
            list.push(opts.staticArgsOffset(row.tableIndex));
          }
          continue;
        }

        if (!opts.ran || row.row < 0) continue;

        if (pass === 'other') {
          if (opts.isRowListed === undefined || opts.isRowListed(row, 'other')) {
            list.push((row.row * opts.argsStride + opts.argsOther) * 4);
          }
          continue;
        }

        if (row.otherOnly) continue;

        if (pass === 'first') {
          if (row.firstPass && (opts.isRowListed === undefined || opts.isRowListed(row, 'first'))) {
            list.push(row.row * opts.argsStride * 4);
          }
          continue;
        }

        if ((!row.firstPass || opts.bothPasses(row)) && (opts.isRowListed === undefined || opts.isRowListed(row, 'second'))) {
          const offset = opts.ranLate
            ? (row.row * opts.argsStride + opts.argsPass) * 4
            : row.row * opts.argsStride * 4;
          list.push(offset);
        }
      }
    }
  }

  /**
   * Intercept a render-object call for `object` during `pass`:
   * - `'none'`: `object` does not belong to a merged group (draw it individually).
   * - `'suppress'`: its group was already emitted in this pass or has no offsets.
   * - `CopyMergedGroup`: first member seen in this pass with non-empty offsets;
   *   its pass state, indirect buffer, and offset array are ready to hand to three.
   */
  takeForPass(object: THREE.Object3D, pass: CopyMergedPass, ctxOverride?: CopyMergedPassContext): 'none' | 'suppress' | CopyMergedGroup {
    if (this.mergedPath !== 'first-instance') return 'none';
    const ctx = ctxOverride ?? this.getPassContext?.();
    if (ctx === undefined) return 'none';
    const group = this.byObject.get(object);
    if (group === undefined) return 'none';
    const seen = this.emitted[pass];
    if (seen.has(group)) return 'suppress';
    seen.add(group);

    let buffer = ctx.argsBuffer;
    let mode = 0;
    let useList = false;
    if (pass === 'first') {
      mode = 0;
      useList = ctx.ranEarly;
    } else if (pass === 'second') {
      mode = 0;
      useList = ctx.ranLate;
    } else if (pass === 'other') {
      mode = 2;
      useList = false;
    } else {
      buffer = ctx.staticArgsBuffer;
      mode = 1;
      useList = false;
    }

    if (!group.preparePass(pass, buffer, mode, useList)) return 'suppress';
    this.issuedCount += group.offsets[pass].length;
    return group;
  }

  /** Remove all groups and dispose their wrapper geometries. */
  clear(): void {
    for (const group of this.byKey.values()) group.dispose();
    this.byKey.clear();
    this.byObject.clear();
    this.rowKey.clear();
    this.emitted.first.clear();
    this.emitted.second.clear();
    this.emitted.other.clear();
    this.emitted.static.clear();
    this.issuedCount = 0;
  }

  dispose(): void {
    this.clear();
  }

  private detachRow(row: CopyRow): void {
    const key = this.rowKey.get(row);
    if (key === undefined) return;
    this.rowKey.delete(row);
    this.byObject.delete(row.mesh);
    const group = this.byKey.get(key);
    if (group === undefined) return;
    group.removeMember(row);
    if (group.members.size === 0) {
      this.byKey.delete(key);
      group.dispose();
    }
  }
}
