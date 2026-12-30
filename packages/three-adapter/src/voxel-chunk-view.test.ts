/**
 * The voxel chunk view against the voxel package's real derive and join: a
 * chunk drawn from its 16³ sections joined is one surface mesh holding the
 * whole-chunk derive's triangles and a shader grid
 * uploaded with the whole-chunk derive's entries (or its one solid entry
 * passed, no region); a shader-only change uploads the grid again and
 * builds no mesh; a floating-origin re-base moves every chunk to its new
 * 32-bit position; a chunk 8 km out, its origin never moved (Play), draws
 * with a model-view made in 64 bits, its vertices as exact as near the
 * origin, the surface and its kit pieces alike; a batch from the draw batcher replaces a swap's chunks in the task
 * that announces them and counts their bytes against the stream budget. With mip levels: a node of level L is one
 * object at its corner with its derive scaled to the level's cells and its grid read in them; a seam is one
 * object at its coarse node's corner shaded from whichever draw that node has; a change of the levels drawn (the
 * streamer's `seams` and `levels` events of one task) is applied as one batch, the old level drawn until then;
 * a node's new result replaces its draw, and level-0 events for chunks not drawn at level 0 draw nothing.
 * Pieces: a chunk's at high detail, a level-1 node's at low, from a kit's meshes when the view is given them.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Backend, Renderer } from 'three/webgpu';
import {
  ALL_DERIVED_PARTS,
  DERIVED_PART,
  buildApron,
  ChunkDrawBatcher,
  chunkGrid,
  deriveMipNode,
  MipTree,
  createWorldStore,
  deriveFromStore,
  deriveSectionsWithApron,
  deriveWithApron,
  FloatingOrigin,
  WORLD_RULES,
  worldPieceTable,
  jobRadius,
  joinChangedSurfaces,
  joinSectionsForDraw,
  MATERIAL_BITS,
  MESH_CHANGED,
  SHADER_CONSTRUCTION_BIT,
  PLACEHOLDER_RULES,
  SHADER_BORDER_CELLS,
  SHADER_READ_DEPTH_CELLS,
  shaderGridEntries,
  shaderGridSide,
  shaderSolidEntry,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WETNESS_MAX,
  type CellBox,
  type ChunkDrawBatch,
  type DerivedData,
  type FaceSeam,
  type JoinedDraw,
  type PaletteStore,
  type StreamEvent,
  type SurfaceBuffer,
} from '@thirdlight/voxel';

import { drawsRound, VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { voxelSurfaceGeometry } from './voxel-surface-geometry';
import { applyChunkDrawBatch, VoxelBatchStage } from './voxel-batch-stage';
import { evalCameraRelativeModelView32 } from './camera-relative';
import { VoxelKitMeshes, type VoxelKitRecordLike } from './voxel-kit-pieces';
import { observerOf, wgslOf, wgslRenderer } from './test-wgsl';
import type { VoxelGridRenderer } from './voxel-grid-store';
import type { VoxelGroundPool } from './voxel-ground-pool';
import { createVoxelSurface, VOXEL_SURFACE_KEY, type VoxelSurfaceObject } from './voxel-surface';
import { isStaticCaster, StaticShadowRevision } from './shadow-casters';
import { viewsHolding } from './shadow-atlas-draw';
import { placeCubeFace } from './shadow-cube';
import { viewsLeftOut } from './view-hidden';

const grid = chunkGrid(32);
const R = jobRadius(PLACEHOLDER_RULES);
const SECTION = 16;

/** A renderer that records each region upload's bytes (the WebGL 2 path: a copy from a data texture holding them). */
function recorder(): VoxelGridRenderer & { uploads: Array<{ at: THREE.Vector3; entries: Uint16Array }> } {
  const uploads: Array<{ at: THREE.Vector3; entries: Uint16Array }> = [];
  return {
    uploads,
    backend: {
      isWebGLBackend: true,
      get: () => ({}),
      copyTextureToTexture: (src, _dst, _r, at) => {
        const b = (src.image as { data: Uint8Array }).data;
        uploads.push({ at: at.clone(), entries: new Uint16Array(b.slice().buffer) });
      },
    },
    initTexture: () => undefined,
    copyTextureToTexture: () => undefined,
  };
}

/**
 * Ground sloping in x across a chunk corner at the origin, a stone wall with
 * a timber beam one cell out, and a timber banister (posts and a rail):
 * terrain, walls and pieces in chunks that meet at x = 0 and z = 0.
 */
function world(): PaletteStore {
  const s = createWorldStore(grid);
  const set = (x: number, y: number, z: number, material: number, role: number): void => s.setVoxel(x, y, z, { material, role, shape: 15, wetness: 0 });
  for (let x = -24; x < 24; x++) for (let z = -24; z < 24; z++) {
    const top = 4 + (x >> 3);
    for (let y = -6; y < top; y++) set(x, y, z, y < top - 2 ? 2 : 1, VOXEL_ROLE.terrain);
  }
  for (let x = -6; x < 6; x++) for (let y = 4; y < 12; y++) set(x, y, 0, 3, VOXEL_ROLE.wall);
  for (let x = -6; x < 6; x++) set(x, 9, -1, 4, VOXEL_ROLE.wall);
  for (let x = -4; x < 4; x++) {
    if ((x & 1) === 0) set(x, 5 + (x >> 3), 7, 4, VOXEL_ROLE.wall);
    set(x, 6 + (x >> 3), 7, 4, VOXEL_ROLE.wall);
  }
  return s;
}

/** What a chunk's event says when `changed` (DERIVED_PART bits) is another than it was, somewhere in it. */
const news = (changed: number) => ({ shaderOnly: (changed & DERIVED_PART.mesh) === 0, reliefOnly: false, parts: changed, changed, within: { minX: 0, minY: 0, minZ: 0, maxX: 31, maxY: 31, maxZ: 31 }, surfaces: new Map<number, number>() });

/** A chunk's 16³ sections derived with one apron (the worker's path). */
function derived(s: PaletteStore, cx: number, cy: number, cz: number): (DerivedData | null)[] {
  const n = grid.edge / SECTION;
  const ids = Array.from({ length: n * n * n }, (_, i) => i);
  return deriveSectionsWithApron(grid, PLACEHOLDER_RULES, buildApron(s, cx, cy, cz, R), (out) => s.exportChunk(cx, cy, cz, out), SECTION, ids).map((r) => r.assembly);
}

/** They joined for drawing. */
const joined = (s: PaletteStore, cx: number, cy: number, cz: number, cells: Uint16Array): JoinedDraw => joinSectionsForDraw(grid.edge, SECTION, derived(s, cx, cy, cz), cells);

/** A geometry's triangles (those with an area) as sorted position triples (cm), to compare as multisets. */
function triangles(geo: THREE.BufferGeometry | null): string[] {
  if (geo === null) return [];
  const p = geo.getAttribute('position');
  const idx = geo.index!;
  const out: string[] = [];
  const v = (i: number): string => [p.getX(i), p.getY(i), p.getZ(i)].map((c) => Math.round(c * 1000)).join(',');
  for (let t = 0; t < idx.count; t += 3) if (idx.getX(t) !== idx.getX(t + 1)) out.push([v(idx.getX(t)), v(idx.getX(t + 1)), v(idx.getX(t + 2))].join('|'));
  return out.sort();
}

function setup(staticShadows: StaticShadowRevision | null = null, sharedGround: VoxelGroundPool | null = null): { view: VoxelChunkView; r: ReturnType<typeof recorder>; origin: FloatingOrigin } {
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  const origin = new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } });
  const r = recorder();
  return { view: new VoxelChunkView({ grid, origin, surface, renderer: r, staticShadows, sharedGround }), r, origin };
}

const surfaceOf = (g: THREE.Object3D): THREE.Mesh => g.children.find((c) => c.userData['voxelKitPiece'] !== true) as THREE.Mesh;

describe('the voxel chunk view', () => {
  it('draws a chunk joined from 16³ sections as one surface mesh with the whole-chunk derive\'s triangles and shader grid (no kit: no pieces)', () => {
    const s = world();
    const { view, r } = setup();
    let grids = 0;
    let solids = 0;
    let pieces = 0;
    /** Each drawn chunk's materials as its whole-chunk grid holds them (by its centre), against the view's uses. */
    const materialsAt = new Map<string, number[]>();
    const centre = (cx: number, cy: number, cz: number): string => [cx, cy, cz].map((c) => (c + 0.5) * 32 * VOXEL_SIZE_M).join(',');
    for (let cx = -1; cx <= 0; cx++) for (let cy = -1; cy <= 0; cy++) for (let cz = -1; cz <= 0; cz++) {
      const at = `chunk (${cx}, ${cy}, ${cz})`;
      const whole = deriveFromStore(s, cx, cy, cz, PLACEHOLDER_RULES);
      const uploads = r.uploads.length;
      const bytes = view.set(cx, cy, cz, joined(s, cx, cy, cz, view.cells));
      const g = view.root.children.find((c) => c.name === `voxel-chunk ${cx},${cy},${cz}`);
      const wholeTris = whole.ground.indices.length + whole.base.indices.length;
      if (wholeTris === 0 && whole.instances.count === 0) {
        expect(g, at).toBeUndefined();
        expect(bytes, at).toBe(0);
        continue;
      }
      expect(bytes, at).toBeGreaterThan(0);
      // One surface mesh (ground and base in one draw); no kit, so no piece.
      const surfaces = g!.children.filter((c) => c.userData['voxelKitPiece'] !== true);
      expect(surfaces.length, at).toBe(wholeTris > 0 ? 1 : 0);
      if (wholeTris > 0) {
        const { geometry } = surfaces[0] as THREE.Mesh;
        expect(triangles(geometry), at).toEqual(triangles(voxelSurfaceGeometry([whole.ground, whole.base])));
        // Its bounds are found as it is made: they are three's.
        const plain = geometry.clone();
        plain.computeBoundingBox();
        plain.computeBoundingSphere();
        expect([geometry.boundingBox, geometry.boundingSphere], at).toEqual([plain.boundingBox, plain.boundingSphere]);
      }
      const drawnPieces = view.piecesOf(cx, cy, cz);
      expect(drawnPieces, at).toBe(whole.instances.count);
      pieces += drawnPieces;
      // Placed at the chunk's corner relative to the origin.
      expect(g!.position.toArray(), at).toEqual([cx * 32 * VOXEL_SIZE_M, cy * 32 * VOXEL_SIZE_M, cz * 32 * VOXEL_SIZE_M]);
      if (wholeTris === 0) continue;
      const values = surfaces[0]!.userData[VOXEL_SURFACE_KEY] as VoxelSurfaceObject;
      const solid = shaderSolidEntry(whole.shader);
      const entries = solid >= 0 ? [solid] : [...shaderGridEntries(whole.shader, new Uint16Array(34 ** 3))];
      materialsAt.set(centre(cx, cy, cz), [...new Set(entries.map((e) => e & ((1 << MATERIAL_BITS) - 1)).filter((m) => m !== 0))].sort((a, b) => a - b));
      if (solid >= 0) {
        solids++;
        expect(r.uploads.length, at).toBe(uploads);
        expect(values.slot.w, at).toBe(solid);
      } else {
        grids++;
        expect(r.uploads.length, at).toBe(uploads + 1);
        const up = r.uploads[r.uploads.length - 1]!;
        const want = shaderGridEntries(whole.shader, new Uint16Array(34 ** 3));
        expect(up.entries.length, at).toBe(want.length);
        expect(up.entries.every((e, i) => e === want[i]), `${at} grid entries`).toBe(true);
        expect([values.slot.x, values.slot.y, values.slot.z, values.slot.w], at).toEqual([up.at.x, up.at.y, up.at.z, -1]);
      }
    }
    expect(view.count).toBeGreaterThanOrEqual(4);
    expect(grids).toBeGreaterThan(0);
    // The placeholder rules' beams and rails are plain voxels: the base surface draws them, no piece stands in.
    expect(pieces).toBe(0);
    expect(grids + solids).toBe(view.count);
    expect(view.regions).toBe(grids);
    // The material pool's uses: every drawn surface once, at its centre, with its grid's materials from the palettes.
    const uses = [...view.materialUses()];
    expect(uses.length).toBe(grids + solids);
    for (const u of uses) {
      expect(u.radius).toBeCloseTo(8 * Math.sqrt(3));
      expect([...u.materials]).toEqual(materialsAt.get([u.x, u.y, u.z].join(',')));
    }
    // Cached list returns the same array reference on steady reads, and refreshes on commit / setShader / remove / dispose.
    const list1 = view.materialUses();
    expect(view.materialUses()).toBe(list1);
    expect(list1.length).toBe(uses.length);
    const firstChunk = [...list1];
    view.setShader(0, 0, 0, -1, 0, new Uint16Array([7, 8]), new Uint8Array([1, 0, 0, 0, 0, 9, 9, 9]));
    const list2 = view.materialUses();
    const painted = list2.find((u) => u.materials.length === 2 && u.materials[0] === 7 && u.materials[1] === 8)!;
    expect([...painted.boxes!]).toEqual([1, 0, 0, 0, 0, 9, 9, 9]);
    // Without a word of where they lie they may lie anywhere in it; with no materials told, they are as they were.
    view.setShader(0, 0, 0, -1, 0, new Uint16Array([7, 8]));
    expect(painted.boxes).toBeUndefined();
    view.setSurfaces(0, 0, 0, [], { solid: -1, materials: new Uint16Array([7]), boxes: new Uint8Array([0, 0, 1, 1, 1, 2, 2, 2]) });
    view.setShader(0, 0, 0, -1);
    expect([[...painted.materials], [...painted.boxes!]]).toEqual([[7], [0, 0, 1, 1, 1, 2, 2, 2]]);
    // A batch that brings a chunk's grid alone, or some of its surfaces with it, says it too.
    for (const [m, kind] of (['shader', 'surface'] as const).entries()) {
      const boxes = Uint8Array.of(0, 0, m, 3, 3, 4, 4, 4);
      applyChunkDrawBatch(view, { world: 'w', chunks: [{ kind, cx: 0, cy: 0, cz: 0, solid: -1, materials: Uint16Array.of(8 + m), boxes }] } as unknown as ChunkDrawBatch);
      expect([[...painted.materials], painted.boxes], kind).toEqual([[8 + m], boxes]);
    }
    // One record for as long as a surface is drawn: a change of one chunk makes nothing anew for the others.
    expect(list2.every((u) => firstChunk.includes(u))).toBe(true);
    expect(list2.length).toBe(firstChunk.length);
    view.remove(0, 0, 0, 0);
    expect(view.materialUses().length).toBeLessThan(firstChunk.length);
    view.dispose();
    expect(view.materialUses()).toEqual([]);
  });

  it('tells what draws its surfaces together which of them changed: a chunk or a node with other values, and with a node the seams shaded from it', () => {
    const told: string[] = [];
    const tell = (what: string) => (mesh?: THREE.Mesh) => void told.push(`${what} ${mesh === undefined ? 'every one' : mesh.name === '' ? mesh.parent?.name : mesh.name}`);
    const near = { add: tell('add'), remove: tell('remove'), touch: tell('touch'), wrote: tell('wrote'), listAgain: () => undefined, dispose: () => undefined };
    const { view } = setup(null, { grid: () => near } as never);
    const heard = (): string[] => told.splice(0);
    const s = world();
    const draw = joined(s, 0, 0, 0, view.cells);
    const seam = [{ origin: [0, 0, 0] as [number, number, number], ground: draw.ground!, base: draw.base! }];
    view.set(0, 0, 0, draw);
    view.set(0, 0, 0, draw, 1);
    view.set(1, 0, 0, draw, 1);
    view.setSeam(1, 0, 0, 0, 1, seam);
    view.setSeam(1, 1, 0, 0, 0, seam);
    heard();
    // Other entries where the ones before lay are read as they are; one entry for the whole of it is another value.
    view.setShader(0, 0, 0, -1);
    view.setShader(0, 0, 0, -1, 1);
    expect(heard()).toEqual([]);
    view.setShader(0, 0, 0, 5);
    expect(heard()).toEqual(['touch voxel-chunk 0,0,0']);
    view.setShader(0, 0, 0, 5, 1);
    expect(heard()).toEqual(['touch voxel-node 1:0,0,0', 'touch voxel-seam 1,0,0,0,1']);
    view.set(0, 0, 0, draw, 1);
    expect(heard().filter((t) => t.includes('seam'))).toEqual(['touch voxel-seam 1,0,0,0,1', 'touch voxel-seam 1,0,0,0,1']);
    view.rebase();
    expect(heard()).toContain('touch every one');
    view.dispose();
  });

  it('uploads only the grid for a shader change, re-places every chunk after a re-base, and frees everything on remove', () => {
    const s = world();
    const { view, r, origin } = setup();
    view.set(0, 0, 0, joined(s, 0, 0, 0, view.cells));
    view.set(-1, 0, -1, joined(s, -1, 0, -1, view.cells));
    const builds = view.meshBuilds;
    const mesh = surfaceOf(view.root.children.find((c) => c.name === 'voxel-chunk 0,0,0')!);
    const tris = view.triangles;
    // The wall painted brick (material 5): only its shader data changes.
    for (let x = -6; x < 6; x++) for (let y = 4; y < 12; y++) s.setVoxel(x, y, 0, { material: 5, role: VOXEL_ROLE.wall, shape: 15, wetness: 3 });
    const uploads = r.uploads.length;
    const d = joined(s, 0, 0, 0, view.cells);
    expect(d.solid).toBe(-1);
    expect(view.setShader(0, 0, 0, d.solid)).toBeGreaterThan(0);
    expect(view.meshBuilds).toBe(builds);
    expect(surfaceOf(view.root.children.find((c) => c.name === 'voxel-chunk 0,0,0')!)).toBe(mesh);
    expect(view.triangles).toBe(tris);
    expect(r.uploads.length).toBe(uploads + 1);
    expect(r.uploads[uploads]!.entries.includes(5 | (3 << MATERIAL_BITS) | SHADER_CONSTRUCTION_BIT)).toBe(true);

    // The focus 600 m away in x: the origin moves by whole chunks and every chunk is placed again, matrix included.
    const moved = origin.update(600, 0, 0);
    expect(moved).not.toBeNull();
    view.rebase();
    for (const g of view.root.children.filter((c) => c.name.startsWith('voxel-chunk '))) {
      const [cx, , cz] = g.name.split(' ')[1]!.split(',').map(Number);
      const want = (cx! * 32 - origin.origin.x) * VOXEL_SIZE_M;
      expect(g.position.x).toBe(want);
      expect(g.matrix.elements[12]).toBe(want);
      expect(g.position.z).toBe((cz! * 32 - origin.origin.z) * VOXEL_SIZE_M);
    }

    view.remove(0, 0, 0);
    view.remove(-1, 0, -1);
    expect(view.count).toBe(0);
    expect(view.triangles).toBe(0);
    expect(view.instances).toBe(0);
    expect(view.regions).toBe(0);
    expect(view.pickable).toHaveLength(0);
  });

  it('puts the surfaces of the sections an edit changed into the mesh that shows the chunk: what a whole draw would be, reported as that one place', () => {
    const s = world();
    const revision = new StaticShadowRevision();
    const told: string[] = [];
    const { view, r } = setup(revision, { grid: () => ({ add: () => undefined, remove: () => told.push('removed'), touch: () => told.push('touched'), wrote: (_: THREE.Mesh, parts: unknown[]) => told.push(`wrote ${parts.length}`), listAgain: () => undefined, dispose: () => undefined }) } as never);
    view.setDecalSurfaces({ added: () => void told.push('decals: added'), removed: () => void told.push('decals: removed'), moved: () => undefined });
    view.set(0, 0, 0, joined(s, 0, 0, 0, view.cells));
    view.root.updateMatrixWorld(true);
    const mesh = surfaceOf(view.root.children.find((c) => c.name === 'voxel-chunk 0,0,0')!);
    const heightAt = (x: number, z: number): number => new THREE.Raycaster(new THREE.Vector3(x, 15, z).multiplyScalar(VOXEL_SIZE_M), new THREE.Vector3(0, -1, 0)).intersectObjects(view.pickable)[0]!.point.y / VOXEL_SIZE_M;
    const text = (b: SurfaceBuffer | undefined): string => `${b?.vertices} ${b?.indices}`;
    /** The chunk derived again, and what of it came out another put in; what it draws is then what a whole draw of it is. */
    const edited = (within: CellBox): void => {
      const was = derivedNow;
      derivedNow = derived(s, 0, 0, 0);
      const changed = new Map(derivedNow.map((d, id) => [id, (text(d?.ground) === text(was[id]?.ground) ? 0 : MESH_CHANGED.ground) | (text(d?.base) === text(was[id]?.base) ? 0 : MESH_CHANGED.base)] as const).filter(([, bits]) => bits !== 0));
      expect(changed.size).toBeGreaterThan(0);
      expect(changed.size).toBeLessThan(derivedNow.length / 2);
      const whole = joinSectionsForDraw(grid.edge, SECTION, derivedNow, view.cells);
      told.length = 0;
      revision.takeLocal();
      const uploads = r.uploads.length;
      const bytes = view.setSurfaces(0, 0, 0, joinChangedSurfaces(derivedNow, changed)!, { solid: whole.solid, materials: whole.materials! }, within);
      expect(triangles(mesh.geometry)).toEqual(triangles(voxelSurfaceGeometry([whole.ground, whole.base])));
      expect(view.pickable).toEqual([mesh]);
      expect(view.chunkBytes()).toEqual([0, 0, 0, bytes]);
      expect([view.triangles, view.vertices]).toEqual([mesh.geometry.index!.count / 3, mesh.geometry.getAttribute('position').count]);
      // Its grid goes where it lies, and one place is reported: round what changed, a metre more for the pieces.
      expect(r.uploads.slice(uploads).map((u) => u.at)).toEqual([r.uploads[0]!.at]);
      const { spheres, all } = revision.takeLocal();
      expect([spheres.length / 4, all]).toEqual([1, false]);
      const middle = [within.minX + within.maxX + 1, within.minY + within.maxY + 1, within.minZ + within.maxZ + 1].map((c) => (c / 2) * VOXEL_SIZE_M);
      expect(Array.from(spheres).slice(0, 3)).toEqual(middle);
    };
    let derivedNow = derived(s, 0, 0, 0);
    // The wall loses a cell, then the one beside it: the first hole needs more room than came with the draw, then there is some.
    const first = mesh.geometry;
    s.setVoxel(2, 8, 0, { material: 0, role: VOXEL_ROLE.air, shape: 0, wetness: 0 });
    edited({ minX: 0, minY: 5, minZ: 0, maxX: 5, maxY: 11, maxZ: 3 });
    expect(told).toEqual(['touched', 'decals: removed', 'decals: added']);
    const grown = mesh.geometry;
    expect(grown).not.toBe(first);
    s.setVoxel(3, 8, 0, { material: 0, role: VOXEL_ROLE.air, shape: 0, wetness: 0 });
    edited({ minX: 0, minY: 5, minZ: 0, maxX: 6, maxY: 11, maxZ: 3 });
    expect(told).toEqual(['wrote 1', 'decals: removed', 'decals: added']);
    // A heap comes to lie on the ground of a section.
    const before = heightAt(12.5, 12.5);
    s.setVoxel(12, 5, 12, { material: 1, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
    edited({ minX: 9, minY: 2, minZ: 9, maxX: 15, maxY: 8, maxZ: 15 });
    expect(told).toContain('wrote 1');
    expect(heightAt(12.5, 12.5)).toBeGreaterThan(before + 0.2);
    expect(mesh.geometry).toBe(grown);
    // A chunk that is not drawn has nothing to put it in.
    expect(view.setSurfaces(3, 0, 0, [], { solid: 0 })).toBe(0);
    view.dispose();
  });

  it('gives pieces the kits their materials name once their chunk is derived; a repaint alone leaves them', () => {
    const s = world();
    const revision = new StaticShadowRevision();
    const { view } = setup(revision);
    const kits: VoxelKitRecordLike[] = [];
    const kitMeshes = new VoxelKitMeshes();
    for (const [name, material, size] of [['stone', 3, 0.5], ['brick', 5, 0.4]] as const) {
      const mesh = { assetId: name, digest: name[0]!.repeat(64) };
      kits.push({ voxelKitId: name, materials: [material], slots: { 'edge-out-top': { meshes: [{ mesh }] } } });
      kitMeshes.add(mesh, new THREE.BoxGeometry(size, 0.06, 0.06));
    }
    const table = worldPieceTable(kits, 0);
    view.setKits(kitMeshes.set(table, kits));
    const drawOf = (): JoinedDraw => joinSectionsForDraw(grid.edge, grid.edge, [deriveWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, jobRadius(WORLD_RULES)), (out) => s.exportChunk(0, 0, 0, out), undefined, 0, { table, chunk: [0, 0, 0] })], view.cells);
    const widths = (): number[] => [...view.pieces.drawnKinds()].map((k) => { k.geometry.computeBoundingBox(); return Math.round((k.geometry.boundingBox!.max.x - k.geometry.boundingBox!.min.x) * 10) / 10; }).sort();
    const was = drawOf();
    view.set(0, 0, 0, was);
    const stone = widths();
    expect(stone).toContain(0.5);
    expect(stone).not.toContain(0.4);
    const n = view.instances;
    const paint = (material: number): void => {
      for (let x = -6; x < 6; x++) for (let y = 4; y < 12; y++) s.setVoxel(x, y, 0, { material, role: VOXEL_ROLE.wall, shape: 15, wetness: 0 });
    };
    paint(5);
    const now = drawOf();
    expect(now.instances.count).toBe(was.instances.count);
    view.setShader(0, 0, 0, now.solid);
    expect(widths()).toEqual(stone);
    const within = { minX: 0, minY: 4, minZ: 0, maxX: 5, maxY: 11, maxZ: 0 };
    const radii = (): number[] => Array.from(revision.takeLocal().spheres).filter((_, i) => i % 4 === 3).map((r) => Math.round(r * 100) / 100);
    const chunk = Math.round((8 * Math.sqrt(3) + 1) * 100) / 100;
    radii();
    view.setSurfaces(0, 0, 0, [], { solid: now.solid }, within);
    expect(widths()).toContain(0.4);
    expect(widths()).not.toContain(0.5);
    expect(view.instances).toBe(n);
    // Where the others stood, and where these do, may be anywhere in the chunk.
    expect(radii()).toEqual([chunk]);
    // A whole draw in place of this one is another only there; in place of one whose pieces were of other kits, anywhere.
    view.commit(view.prepare(0, 0, 0, drawOf()), within);
    const [place, ...rest] = radii();
    expect(place).toBeLessThan(chunk / 2);
    expect(rest).toEqual([]);
    paint(3);
    view.setShader(0, 0, 0, drawOf().solid);
    view.commit(view.prepare(0, 0, 0, drawOf()), within);
    expect(widths()).toEqual(stone);
    expect(radii()).toEqual([chunk, chunk]);
    view.dispose();
  });

  it('lets go of every removed chunk in three\'s own render objects: after many moves only the drawn ones are held', async () => {
    // Three's renderer (the pinned release) on a backend that draws nothing: its RenderObjects are the ones a frame makes.
    class Quiet extends (Backend as unknown as new () => object) {
      getDomElement(): unknown {
        return { style: {}, width: 1, height: 1, addEventListener: () => undefined, removeEventListener: () => undefined };
      }
      async init(renderer: unknown): Promise<void> {
        (this as unknown as { renderer: unknown }).renderer = renderer;
      }
    }
    type Objects = { get(o: unknown, m: unknown, s: unknown, c: unknown, l: unknown, rc: unknown, cc: unknown): unknown; _renderObjects: Set<{ object: THREE.Object3D }> };
    const three = new (Renderer as unknown as new (b: object) => { init(): Promise<unknown>; _objects: Objects; _nodes: { getForRender(): unknown }; lighting: { getNode(s: THREE.Scene, c: THREE.Camera): unknown } })(new Quiet());
    await three.init();
    // No program is built (the backend draws nothing): a render object's node state is empty.
    three._nodes.getForRender = () => ({ nodeAttributes: [], createBindings: () => [] });
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const lights = three.lighting.getNode(scene, camera);
    const context = {};
    const s = world();
    const { view } = setup();
    scene.add(view.root);
    // What a frame draws: one render object a mesh (its shared surface material, the scene's lights).
    const frame = (): void => {
      view.root.traverse((o) => {
        if ((o as THREE.Mesh).isMesh !== true) return;
        three._objects.get(o, (o as THREE.Mesh).material, scene, camera, lights, context, null);
      });
    };
    const drawn = (): number => {
      let n = 0;
      view.root.traverse((o) => void ((o as THREE.Mesh).isMesh === true && n++));
      return n;
    };
    // A window of 2 chunks slid over 12 places: every move adds one and drops the one behind.
    for (let move = 0; move < 12; move++) {
      const cx = (move % 2 === 0 ? 0 : -1);
      view.set(cx, 0, move % 3 === 0 ? 0 : -1, joined(s, cx, 0, move % 3 === 0 ? 0 : -1, view.cells));
      frame();
      if (move > 0) view.remove(move % 2 === 0 ? -1 : 0, 0, (move - 1) % 3 === 0 ? 0 : -1);
      frame();
    }
    expect(drawn()).toBeGreaterThan(0);
    expect(three._objects._renderObjects.size).toBe(drawn());
    for (const ro of three._objects._renderObjects) expect(ro.object.parent).not.toBeNull();
    view.dispose();
    expect(three._objects._renderObjects.size).toBe(0);
  });

  it('replaces every chunk a swap announces in the announcing task, counts their bytes, and removes unloaded chunks', () => {
    const s = world();
    const { view } = setup();
    const listeners: Array<(e: StreamEvent) => void> = [];
    const parts = new Map<string, number>();
    const feed = {
      grid,
      on: (l: (e: StreamEvent) => void) => void listeners.push(l),
      joinedChunk: (cx: number, cy: number, cz: number, _times: unknown, cells: Uint16Array) => joined(s, cx, cy, cz, cells),
      setPart: (cx: number, cy: number, cz: number, part: string, bytes: number) => {
        parts.set(`${cx},${cy},${cz}:${part}`, bytes);
        return true;
      },
    };
    const batches: ChunkDrawBatch[] = [];
    let flush: () => void = () => {};
    const batcher = new ChunkDrawBatcher('w', feed, SECTION, (b) => {
      batches.push(b);
      const done = applyChunkDrawBatch(view, b);
      batcher.drawn(done.chunkBytes, done.coarseBytes);
    }, { schedule: (f) => (flush = f), inPlace: true });
    const emit = (e: StreamEvent): void => listeners.forEach((l) => l(e));
    const corner = [[-1, 0, -1], [-1, 0, 0], [0, 0, -1], [0, 0, 0]] as const;
    for (const [cx, cy, cz] of corner) emit({ type: 'chunk', cx, cy, cz, ...news(ALL_DERIVED_PARTS) });
    // One batch at the end of the task: nothing is drawn before it, everything with it.
    expect(view.count).toBe(0);
    flush();
    expect(batches).toHaveLength(1);
    expect(view.count).toBe(4);
    for (const [cx, cy, cz] of corner) expect(parts.get(`${cx},${cy},${cz}:mesh`)).toBeGreaterThan(0);
    const builds = view.meshBuilds;
    emit({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(DERIVED_PART.shader) });
    flush();
    expect(view.meshBuilds).toBe(builds);
    expect(batches.at(-1)!.chunks.map((c) => c.kind)).toEqual(['shader']);
    emit({ type: 'unloaded', cx: 0, cy: 0, cz: 0 } as StreamEvent);
    flush();
    expect(view.has(0, 0, 0)).toBe(false);
    expect(view.count).toBe(3);
  });

  it('draws liquid as one more mesh of its chunk (lit, receiving shadows, casting none), replaced alone when only the liquid part changes; no liquid, no program', () => {
    const s = world();
    const { view } = setup(new StaticShadowRevision());
    const listeners: Array<(e: StreamEvent) => void> = [];
    const parts = new Map<string, number>();
    const feed = {
      grid,
      on: (l: (e: StreamEvent) => void) => void listeners.push(l),
      joinedChunk: (cx: number, cy: number, cz: number, _times: unknown, cells: Uint16Array) => joined(s, cx, cy, cz, cells),
      setPart: (cx: number, cy: number, cz: number, part: string, bytes: number) => {
        parts.set(`${cx},${cy},${cz}:${part}`, bytes);
        return true;
      },
    };
    const batches: ChunkDrawBatch[] = [];
    let flush: () => void = () => {};
    const batcher = new ChunkDrawBatcher('w', feed, SECTION, (b) => {
      batches.push(b);
      const done = applyChunkDrawBatch(view, b);
      batcher.drawn(done.chunkBytes, done.coarseBytes);
    }, { schedule: (f) => (flush = f), inPlace: true });
    const emit = (e: StreamEvent): void => listeners.forEach((l) => l(e));
    emit({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(ALL_DERIVED_PARTS) });
    flush();
    expect(view.liquids.triangles).toBe(0);
    expect(view.liquids.looks.built).toBe(false);
    const dry = parts.get('0,0,0:mesh')!;
    // A pool on the ground (x 8 … 12: its top cell is y 5), two cells deep, the upper one half filled.
    for (let x = 8; x <= 12; x++) for (let z = 8; z <= 12; z++) for (const [y, shape] of [[5, 15], [6, 7]] as const) s.setVoxel(x, y, z, { material: 6, role: VOXEL_ROLE.liquid, shape, wetness: 0 });
    emit({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(ALL_DERIVED_PARTS) });
    flush();
    const water = (): THREE.Mesh | undefined => view.root.getObjectByName('voxel liquid') as THREE.Mesh | undefined;
    // Its top, a quad a cell (the corners' shore distances differ), and its side toward the lower ground at −x where it
    // pours, a quad a cell face (two rows of five); two triangles a quad.
    expect(view.liquids.triangles).toBe(2 * (25 + 10));
    expect(view.liquids.quads).toBe(25 + 10);
    expect(water()!.castShadow).toBe(false);
    expect(water()!.receiveShadow).toBe(true);
    // One group, material 6's fluid program (transparent, depth written, both faces).
    const programs = water()!.material as THREE.Material[];
    expect(programs.map((m) => [m.name, m.transparent, m.depthWrite, m.side])).toEqual([['voxel liquid', true, true, THREE.DoubleSide]]);
    expect(water()!.geometry.getAttribute('position').getY(0)).toBeGreaterThan(0);
    expect(parts.get('0,0,0:mesh')).toBeGreaterThan(dry);
    // The top layer taken out: only the liquid part changed. Its mesh alone is replaced, no surface built, no grid.
    for (let x = 8; x <= 12; x++) for (let z = 8; z <= 12; z++) s.setVoxel(x, 6, z, { material: 0, role: 0, shape: 0, wetness: 0 });
    const builds = view.meshBuilds;
    const shaders = view.shaderSets;
    const before = water();
    view.root.position.set(16, 0, -32);
    view.root.updateMatrix();
    view.root.updateMatrixWorld(true);
    emit({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(DERIVED_PART.liquid) });
    flush();
    // The new mesh stands where its chunk is drawn.
    expect(water()!.matrixWorld.elements.slice(12, 15)).toEqual(water()!.parent!.matrixWorld.elements.slice(12, 15));
    expect(water()!.matrixWorld.elements[12]).toBe(16);
    expect(batches.at(-1)!.chunks.map((c) => c.kind)).toEqual(['liquid']);
    expect([view.meshBuilds, view.shaderSets, view.liquids.sets]).toEqual([builds, shaders, 1]);
    expect(water()).not.toBe(before);
    expect(view.liquids.triangles).toBe(2 * (25 + 5));
    // Drained: the mesh goes, the chunk stays drawn.
    for (let x = 8; x <= 12; x++) for (let z = 8; z <= 12; z++) s.setVoxel(x, 5, z, { material: 0, role: 0, shape: 0, wetness: 0 });
    emit({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(DERIVED_PART.liquid) });
    flush();
    expect(water()).toBeUndefined();
    expect(view.liquids.triangles).toBe(0);
    expect(view.has(0, 0, 0)).toBe(true);
    view.dispose();
  });

  it('answers the eye in its liquid from the drawn chunks\' runs, its surface as a world height, with its root moved; under the surface where no face shows', () => {
    const s = world();
    const { view } = setup();
    const listeners: Array<(e: StreamEvent) => void> = [];
    const feed = { grid, on: (l: (e: StreamEvent) => void) => void listeners.push(l), joinedChunk: (cx: number, cy: number, cz: number, _t: unknown, cells: Uint16Array) => joined(s, cx, cy, cz, cells), setPart: () => true };
    let flush: () => void = () => {};
    const batcher = new ChunkDrawBatcher('w', feed, SECTION, (b) => {
      const done = applyChunkDrawBatch(view, b);
      batcher.drawn(done.chunkBytes, done.coarseBytes);
    }, { schedule: (f) => (flush = f), inPlace: true });
    const emit = (): void => {
      listeners.forEach((l) => l({ type: 'chunk', cx: 0, cy: 0, cz: 0, ...news(ALL_DERIVED_PARTS) }));
      flush();
    };
    // A pool (x, z 8 … 12) of a full row 5 and row 6 filled to 7: its surface at row 6 + 7/15.
    for (let x = 8; x <= 12; x++) for (let z = 8; z <= 12; z++) for (const [y, shape] of [[5, 15], [6, 7]] as const) s.setVoxel(x, y, z, { material: 6, role: VOXEL_ROLE.liquid, shape, wetness: 0 });
    emit();
    const surface = (6 + 7 / 15) * VOXEL_SIZE_M;
    const at = (x: number, y: number, z: number): ReturnType<VoxelChunkView['liquidEye']> => view.liquidEye(new THREE.Vector3(x, y, z));
    expect(at(5.25, 2.8, 5.25)).toEqual({ inside: true, material: 6, surfaceY: expect.closeTo(surface, 9) });
    expect(at(5.25, surface + 0.5, 5.25)).toEqual({ inside: false, material: 6, surfaceY: expect.closeTo(surface, 9) });
    expect(at(5.25, surface + 2.5, 5.25)).toBeNull();
    expect(at(2.25, 2.8, 2.25)).toBeNull();
    // An eye past the world's box (the world map's camera, km over it; under its floor): no liquid, never a throw
    // (a throw failed every frame of the map, the last picture left standing).
    const top = (grid.chunkMinY + grid.chunkSpanY) * grid.edge * VOXEL_SIZE_M;
    const side = (grid.chunkMinXZ + grid.chunkSpanXZ) * grid.edge * VOXEL_SIZE_M;
    expect(at(5.25, top + 9800, 5.25)).toBeNull();
    expect(at(side + 5000, 2.8, 5.25)).toBeNull();
    expect(at(5.25, grid.chunkMinY * grid.edge * VOXEL_SIZE_M - 40, 5.25)).toBeNull();
    // The view's root moved up 3 m and turned a quarter: the same water answers where it now stands.
    view.root.position.set(0, 3, 0);
    view.root.rotation.y = Math.PI / 2;
    view.root.updateMatrixWorld(true);
    const moved = new THREE.Vector3(5.25, 2.8, 5.25).applyMatrix4(view.root.matrixWorld);
    expect(view.liquidEye(moved)).toEqual({ inside: true, material: 6, surfaceY: expect.closeTo(surface + 3, 9) });
    expect(at(5.25, 2.8, 5.25)).toBeNull();
    view.root.position.set(0, 0, 0);
    view.root.rotation.y = 0;
    view.root.updateMatrixWorld(true);
    // Covered by a stone slab: the water shows no face over it but holds the eye under it (the chunk keeps its runs).
    for (let x = 8; x <= 12; x++) for (let z = 8; z <= 12; z++) s.setVoxel(x, 6, z, { material: 6, role: VOXEL_ROLE.liquid, shape: 15, wetness: 0 });
    for (let x = 7; x <= 13; x++) for (let z = 7; z <= 13; z++) for (let y = 4; y <= 7; y++) {
      const ring = x === 7 || x === 13 || z === 7 || z === 13;
      if (ring || y === 7 || y === 4) s.setVoxel(x, y, z, { material: 2, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
    }
    emit();
    expect(view.root.getObjectByName('voxel liquid')).toBeUndefined();
    expect(at(5.25, 3.2, 5.25)).toEqual({ inside: true, material: 6, surfaceY: expect.closeTo(7 * VOXEL_SIZE_M, 9) });
    view.dispose();
  });

  it('leaves the ground, its water and its seams that are not of a picture\'s part out of that picture, those drawn later too; all of it is in each until parts are told', () => {
    const s = world();
    for (let x = 8; x <= 12; x++) for (let z = 8; z <= 12; z++) s.setVoxel(x, 5, z, { material: 6, role: VOXEL_ROLE.liquid, shape: 15, wetness: 0 });
    const { view } = setup();
    const draw = (cx: number): void => void view.set(cx, 0, 0, joined(s, cx, 0, 0, view.cells));
    draw(-1);
    draw(0);
    const { ground, base } = deriveMipNode(new MipTree(s), { level: 1, nx: -1, ny: -1, nz: 0 }, PLACEHOLDER_RULES);
    view.setSeam(1, -1, -1, 0, 1, [{ origin: [-8, -40, -8], ground, base }]);
    const seam = view.root.children.at(-1) as THREE.Mesh;
    const chunk = (cx: number): THREE.Mesh => surfaceOf(view.root.getObjectByName(`voxel-chunk ${cx},0,0`)!);
    const out = (): number[] => [chunk(-1), chunk(0), view.root.getObjectByName('voxel liquid')!, seam].map(viewsLeftOut);
    const camera = new THREE.PerspectiveCamera();
    const [main, second] = [{ slot: 0, name: 'main', camera }, { slot: 1, name: 'player-2', camera }];
    view.shown.seat([main, second]);
    expect(out()).toEqual([0, 0, 0, 0]);
    // The first looks at the chunk west of x 0 (and the coarse node whose seam that is), the second at the one east of it, where the water is.
    const nearCover = { min: [0, 0, 0], size: [1, 1, 1], cells: new Uint8Array(1), levels: new Uint8Array(1) } as const;
    const west = { view: 'main', at: [-16, 16], reach: 8, nearCover } as const;
    const east = { view: 'player-2', at: [16, 16], reach: 8, nearCover } as const;
    view.shown.tell(undefined, [west, east]);
    expect(out()).toEqual([0b10, 0b01, 0b01, 0b10]);
    // Each new draw goes where its chunk is; the water replaced alone too.
    draw(0);
    draw(-1);
    expect(out()).toEqual([0b10, 0b01, 0b01, 0b10]);
    expect(view.liquids.set(0, 0, 0, joined(s, 0, 0, 0, view.cells).liquid)).toBeGreaterThan(0);
    expect(out()).toEqual([0b10, 0b01, 0b01, 0b10]);
    // The second comes up to x 0: what lies west of it is in both.
    view.shown.tell(undefined, [west, { ...east, at: [4, 16] }]);
    expect(out()).toEqual([0, 0b01, 0b01, 0]);
    // The first leaves, and the second's picture is the only one, now the first by its number.
    view.shown.seat([{ ...second, slot: 0 }]);
    view.shown.tell(undefined, [{ ...east, at: [36, 16] }]);
    expect([chunk(-1), chunk(0), seam].map(viewsLeftOut)).toEqual([1, 0, 1]);
    // Everybody's again.
    view.shown.tell(nearCover, undefined);
    expect(out()).toEqual([0, 0, 0, 0]);
    view.dispose();
  });

  it('draws mip nodes at their level and seams at their coarse node; a level change, its seams and a node\'s new result each go in as one batch', () => {
    const s = world();
    const { view, r } = setup();
    const tree = new MipTree(s);
    const node: DerivedData = deriveMipNode(tree, { level: 1, nx: -1, ny: -1, nz: -1 }, PLACEHOLDER_RULES);
    expect(node.level).toBe(1);
    expect(node.ground.indices.length).toBeGreaterThan(0);
    // A seam on the node's +x face: a piece in level-0 steps from a corner 8 cells below the finer node there.
    const fineCorner: [number, number, number] = [0 * 32 - 8, -1 * 32 - 8, -1 * 32 - 8];
    const seam: FaceSeam = { level: 1, nx: -1, ny: -1, nz: -1, face: 1, pieces: [{ origin: fineCorner, ground: node.ground, base: node.base }], counts: {} as FaceSeam['counts'] };
    // The level choice as the streamer keeps it: what is drawn now, changed whole in a swap.
    let drawn = new Set(['0,0,-1,-1', '0,0,0,-1', '0,0,-1,0', '0,0,0,0']);
    let result: DerivedData | null = node;
    const listeners: Array<(e: StreamEvent) => void> = [];
    const feed = {
      grid,
      mips: {
        lod: { drawn: { drawn: (l: number, x: number, y: number, z: number) => drawn.has(`${l},${x},${y},${z}`) } },
        derivedOf: (l: number, x: number, y: number, z: number) => (l === 1 && x === -1 && y === -1 && z === -1 ? result : null),
        seams: { seamOf: (l: number, x: number, y: number, z: number, f: number) => (l === 1 && x === -1 && y === -1 && z === -1 && f === 1 ? seam : null) },
        // The nodes' and seams' GPU bytes as the page reports them back: the stream budget's mip share counts them.
        gpuBytes: -1,
      },
      on: (l: (e: StreamEvent) => void) => void listeners.push(l),
      joinedChunk: (cx: number, cy: number, cz: number, _t: unknown, cells: Uint16Array) => joined(s, cx, cy, cz, cells),
      setPart: () => true,
    };
    let flush: () => void = () => {};
    const batches: ChunkDrawBatch[] = [];
    // A batch made over several frames (one draw a step) instead of in its task, when asked.
    let stageNext = false;
    let staged: VoxelBatchStage | null = null;
    const batcher = new ChunkDrawBatcher('w', feed, SECTION, (b) => {
      batches.push(b);
      if (stageNext) {
        staged = new VoxelBatchStage(view, b);
        return;
      }
      const done = applyChunkDrawBatch(view, b);
      batcher.drawn(done.chunkBytes, done.coarseBytes);
    }, { schedule: (f) => (flush = f) });
    const emit = (e: StreamEvent): void => listeners.forEach((l) => l(e));
    const children = [[-2, -2, -2], [-1, -2, -2], [-2, -1, -2], [-1, -1, -2], [-2, -2, -1], [-1, -2, -1], [-2, -1, -1], [-1, -1, -1]] as const;
    // Chunks under the node stream in while level 0 is drawn elsewhere: not drawn (not chosen at level 0).
    for (const [cx, cy, cz] of children) emit({ type: 'chunk', cx, cy, cz, ...news(ALL_DERIVED_PARTS) });
    flush();
    expect(view.count).toBe(0);
    // Level 0 across the node's +x face is drawn by a swap: those chunks join then.
    emit({ type: 'levels', reason: 'swap', added: [...drawn].map((k) => k.split(',').map(Number)).map(([level, nx, ny, nz]) => ({ level: level!, nx: nx!, ny: ny!, nz: nz! })), removed: [] });
    flush();
    const level0 = view.count;
    expect(level0).toBeGreaterThanOrEqual(2);
    expect(view.levelCounts()).toEqual([level0]);

    // The swap to level 1 over (-1, -1, -1) with its seam: one task, one batch; until it is applied the old level is drawn.
    drawn = new Set([...drawn, '1,-1,-1,-1']);
    const before = batches.length;
    const uploads = r.uploads.length;
    emit({ type: 'seams', built: [{ level: 1, nx: -1, ny: -1, nz: -1, face: 1 }], removed: [] });
    emit({ type: 'levels', reason: 'swap', added: [{ level: 1, nx: -1, ny: -1, nz: -1 }], removed: [] });
    expect(view.levelCounts()).toEqual([level0]);
    flush();
    expect(batches.length).toBe(before + 1);
    expect(batches.at(-1)!.chunks.map((c) => [c.level ?? 0, c.kind])).toEqual([[1, 'draw']]);
    expect(batches.at(-1)!.seams!.map((w) => w.kind)).toEqual(['draw']);
    expect(view.levelCounts()).toEqual([level0, 1]);
    expect(view.seamCount).toBe(1);
    // The near rings hidden apart (a GPU measurement by ring): the node and its seam, then the level-0 chunks.
    const visibleNear = (): number => view.nearObjects().filter((o) => o.visible && o !== view.pieces.root).length;
    expect([view.nearRingDrawn('level0'), view.nearRingDrawn('meshRings'), view.nearRingDrawn('pieces')]).toEqual([true, true, false]);
    const all = visibleNear();
    expect(all).toBe(level0 + 2);
    view.hideNearRing('meshRings', true);
    expect(visibleNear()).toBe(level0);
    view.hideNearRing('level0', true);
    expect(visibleNear()).toBe(0);
    view.hideNearRing('meshRings', false);
    expect(visibleNear()).toBe(2);
    // The whole near field hidden and shown again keeps the ring still hidden.
    view.showNear(false);
    view.showNear(true);
    expect(visibleNear()).toBe(2);
    view.hideNearRing('level0', false);
    expect(visibleNear()).toBe(all);
    // Copied for the hop (the streamer keeps the node's result for its seams).
    expect(batches.at(-1)!.chunks[0]!.ground!.vertices).not.toBe(node.ground.vertices);

    const g = view.root.children.find((c) => c.name === 'voxel-node 1:-1,-1,-1')!;
    // At the node's corner: 64 level-0 cells a side.
    expect(g.position.toArray()).toEqual([-64 * VOXEL_SIZE_M, -64 * VOXEL_SIZE_M, -64 * VOXEL_SIZE_M]);
    const mesh = surfaceOf(g);
    // Positions in the level's cells (1 m): the node's derive scaled, and its grid read in 1 m cells.
    expect(triangles(mesh.geometry)).toEqual(triangles(voxelSurfaceGeometry([node.ground, node.base], 1)));
    const values = mesh.userData[VOXEL_SURFACE_KEY] as VoxelSurfaceObject;
    expect(values.cellMetres).toBe(1);
    if (shaderSolidEntry(node.shader) < 0) {
      expect(r.uploads.length).toBe(uploads + 1);
      const want = shaderGridEntries(node.shader, new Uint16Array(34 ** 3));
      expect(r.uploads.at(-1)!.entries.every((e, i) => e === want[i])).toBe(true);
    }
    // The seam: at the coarse node's corner, its piece moved there from its own origin (level-0 steps), and shaded
    // from the node's grid.
    const seamMesh = view.root.children.find((c) => c.name.startsWith('voxel-seam '))! as THREE.Mesh;
    expect(seamMesh.position.toArray()).toEqual(g.position.toArray());
    const shift = fineCorner.map((c) => (c + 64) * VOXEL_SIZE_M);
    const want = voxelSurfaceGeometry([node.ground, node.base], VOXEL_SIZE_M)!;
    const wp = want.getAttribute('position');
    const sp = seamMesh.geometry.getAttribute('position');
    expect(sp.count).toBe(wp.count);
    // voxelSurfaceGeometry counts from one cell below the corner; a seam piece from its origin.
    for (let i = 0; i < sp.count; i += 11) for (let a = 0; a < 3; a++) expect(sp.getComponent(i, a)).toBeCloseTo(wp.getComponent(i, a) + VOXEL_SIZE_M + shift[a]!, 5);
    expect(seamMesh.userData[VOXEL_SURFACE_KEY]).toBe(values);
    expect(view.seamTriangles).toBe(seamMesh.geometry.index!.count / 3);
    // Counted: the node's meshes and grid region, and the seam's mesh.
    const geoBytes = (g: THREE.BufferGeometry): number => Object.values(g.attributes).reduce((n, a) => n + (a as THREE.BufferAttribute).array.byteLength, g.index?.array.byteLength ?? 0);
    expect(feed.mips.gpuBytes).toBe(view.coarseBytes());
    expect(feed.mips.gpuBytes).toBeGreaterThanOrEqual(geoBytes(mesh.geometry) + geoBytes(seamMesh.geometry));

    // The node's new result (an edit in its ring): its draw is replaced; the seam reads the new draw's grid.
    const tris = view.triangles;
    emit({ type: 'node', level: 1, nx: -1, ny: -1, nz: -1, removed: false });
    flush();
    const again = surfaceOf(view.root.children.find((c) => c.name === 'voxel-node 1:-1,-1,-1')!);
    expect(again).not.toBe(mesh);
    expect(seamMesh.userData[VOXEL_SURFACE_KEY]).toBe(again.userData[VOXEL_SURFACE_KEY]);
    expect(view.triangles).toBe(tris);

    // Back to level 0: the node and its seam leave in the swap's batch, the level-0 chunks under it come. The batch is
    // made one draw a step (a frame each) and shown in one: until then every step leaves the view drawing the node,
    // its seam and the old chunks, nothing of the new ones.
    drawn = new Set([...drawn].filter((k) => k !== '1,-1,-1,-1').concat(children.map((c) => `0,${c.join(',')}`)));
    emit({ type: 'seams', built: [], removed: [{ level: 1, nx: -1, ny: -1, nz: -1, face: 1 }] });
    emit({ type: 'levels', reason: 'swap', added: children.map(([nx, ny, nz]) => ({ level: 0, nx, ny, nz })), removed: [{ level: 1, nx: -1, ny: -1, nz: -1 }] });
    expect(view.levelCounts()[1]).toBe(1);
    stageNext = true;
    flush();
    stageNext = false;
    const stage = staged as VoxelBatchStage | null;
    expect(stage).not.toBeNull();
    const shown = (): string => JSON.stringify([view.levelCounts(), view.seamCount, view.triangles, view.seamTriangles, view.root.children.map((c) => c.name).sort(), view.meshBuilds]);
    const was = shown();
    const entries = stage!.progress.of;
    expect(entries).toBeGreaterThan(2);
    let steps = 0;
    while (!stage!.prepare(() => false)) {
      steps++;
      expect(shown()).toBe(was);
    }
    expect(steps + 1).toBe(entries);
    expect(shown()).toBe(was);
    const done = stage!.commit();
    batcher.drawn(done.chunkBytes, done.coarseBytes);
    expect(view.levelCounts()[1]).toBe(0);
    expect(view.seamCount).toBe(0);
    expect(view.seamTriangles).toBe(0);
    expect(feed.mips.gpuBytes).toBe(0);
    expect(view.levelCounts()[0]).toBeGreaterThan(level0);
    // A node that loses its result leaves (nothing drawn for it).
    result = null;
    emit({ type: 'node', level: 1, nx: -1, ny: -1, nz: -1, removed: true });
    flush();
    expect(view.levelCounts()[1]).toBe(0);
    view.dispose();
    expect(view.count).toBe(0);
    expect(view.regions).toBe(0);
  });
  it('draws a chunk 8 km out (origin never moved) with a model-view made in 64 bits: vertices as exact as near the origin', () => {
    const s = world();
    const { view } = setup();
    // A kit for the walls' materials: one box in their top-edge slot, so the chunk draws a kit piece too.
    const mesh = { assetId: 'box', digest: 'a'.repeat(64) };
    const kits: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [3, 4], slots: { 'edge-out-top': { meshes: [{ mesh }] } } }];
    const kitMeshes = new VoxelKitMeshes();
    kitMeshes.add(mesh, new THREE.BoxGeometry(0.5, 0.06, 0.06));
    const table = worldPieceTable(kits, 0);
    view.setKits(kitMeshes.set(table, kits));
    // A chunk with ground and walls, drawn 512 chunks (8,192 m) out on x and z.
    const far = 512;
    const d = deriveWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, -1, jobRadius(WORLD_RULES)), (out) => s.exportChunk(0, 0, -1, out), undefined, 0, { table, chunk: [0, 0, -1] });
    const j = joinSectionsForDraw(grid.edge, grid.edge, [d], view.cells);
    view.set(far, 0, far, { ground: j.ground, base: j.base, instances: j.instances, solid: j.solid });
    const scene = new THREE.Scene();
    scene.add(view.root);
    const g = view.root.children.find((c) => c.name.startsWith('voxel-chunk '))!;
    expect(g.position.x).toBe(far * 32 * VOXEL_SIZE_M);
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 300);
    camera.position.set(far * 16 + 3.37, 6.13, far * 16 + 9.71);
    camera.lookAt(far * 16 + 4, 2, far * 16 + 2);
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    const surface = surfaceOf(g);
    const piece = view.pieces.root.children.find((c): c is THREE.Mesh => c.userData['voxelKitPiece'] === true)!;
    expect(piece).toBeDefined();
    // Both programs take the view-space position from the 64-bit matrix, never from camera view × model world on the GPU.
    const r = wgslRenderer();
    for (const mesh of [surface, piece]) {
      const vertex = wgslOf(r, scene, mesh).split('@fragment')[0]!;
      expect(vertex).not.toMatch(/cameraViewMatrix \* object\./);
      expect(vertex).toMatch(/modelViewMatrix = mat4x4<f32>\(/);
      // Fixed-node static materials clear hasNode so they skip per-draw FULL refreshes while keeping GPU 48-bit model-view.
      expect((observerOf(r, scene, mesh) as unknown as { hasNode: boolean }).hasNode).toBe(false);
      expect(vertex).toMatch(/v_positionView = \( modelViewMatrix \* vec4<f32>\( (varyings\.)?positionLocal, 1\.0 \) \)\.xyz/);
    }
    const f = Math.fround;
    const mul32 = (a: readonly number[], b: readonly number[]): number[] => {
      const out = new Array<number>(16).fill(0);
      for (let c = 0; c < 4; c++) for (let r2 = 0; r2 < 4; r2++) {
        let acc = 0;
        for (let k = 0; k < 4; k++) acc = f(acc + f(f(a[k * 4 + r2]!) * f(b[c * 4 + k]!)));
        out[c * 4 + r2] = acc;
      }
      return out;
    };
    const apply32 = (m: readonly number[], p: THREE.Vector3): THREE.Vector3 => {
      const e = m.map(f);
      const row = (r2: number): number => f(f(f(f(e[r2]! * f(p.x)) + f(e[4 + r2]! * f(p.y))) + f(e[8 + r2]! * f(p.z))) + e[12 + r2]!);
      return new THREE.Vector3(row(0), row(1), row(2));
    };
    const pos = surface.geometry.getAttribute('position');
    let worst = 0;
    let worstGpu = 0;
    const mv = evalCameraRelativeModelView32(camera, surface);
    // What three's node materials do by default: both matrices rounded to 32 bits and multiplied on the GPU.
    const gpu = mul32(camera.matrixWorldInverse.elements, surface.matrixWorld.elements);
    for (let i = 0; i < pos.count; i += 7) {
      const local = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
      // Exact: the vertex to world metres and into the camera's space in 64 bits.
      const exact = camera.worldToLocal(surface.localToWorld(local.clone()));
      worst = Math.max(worst, apply32(mv, local).distanceTo(exact));
      worstGpu = Math.max(worstGpu, apply32(gpu, local).distanceTo(exact));
    }
    // Within a few 32-bit steps of a 10 m position (~1 µm); the default way is off by a large part of a millimetre.
    expect(worst).toBeLessThan(1e-5);
    expect(worstGpu).toBeGreaterThan(1e-4);
    // Straddling a power-of-two boundary (8191.999 vs 8192.001) keeps sub-micrometre precision.
    const boundaryCam = camera.clone();
    boundaryCam.position.set(8191.999, 0, 0);
    boundaryCam.rotation.set(0, 0, 0);
    boundaryCam.updateMatrixWorld(true);
    const boundaryObj = new THREE.Object3D();
    boundaryObj.position.set(8192.001, 0, 0);
    boundaryObj.updateMatrixWorld(true);
    const bmv = evalCameraRelativeModelView32(boundaryCam, boundaryObj);
    const bExact = boundaryCam.worldToLocal(boundaryObj.localToWorld(new THREE.Vector3(0, 0, 0)));
    expect(apply32(bmv, new THREE.Vector3(0, 0, 0)).distanceTo(bExact)).toBeLessThan(1e-6);
    // The pieces' instances apply first (to the local position), so their matrix is the same kind.
    const pv = evalCameraRelativeModelView32(camera, piece);
    expect(Math.hypot(pv[12]!, pv[13]!, pv[14]!)).toBeLessThan(30);
  });

  it('casts and receives as static casters with shadows on, and reports each chunk shown, replaced or taken away where it stands: the key light\'s map and only the lamp faces it reaches are drawn again', () => {
    const s = world();
    const revision = new StaticShadowRevision();
    const { view } = setup(revision);
    // A kit for the walls' materials (as the 8 km test above): the chunks' kit pieces cast too.
    const mesh = { assetId: 'box', digest: 'a'.repeat(64) };
    const kits: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [3, 4], slots: { 'edge-out-top': { meshes: [{ mesh }] } } }];
    const kitMeshes = new VoxelKitMeshes();
    kitMeshes.add(mesh, new THREE.BoxGeometry(0.5, 0.06, 0.06));
    const table = worldPieceTable(kits, 0);
    view.setKits(kitMeshes.set(table, kits));
    revision.takeLocal();
    const drawOf = (cx: number, cy: number, cz: number): Parameters<VoxelChunkView['set']>[3] => {
      const d = deriveWithApron(grid, WORLD_RULES, buildApron(s, cx, cy, cz, jobRadius(WORLD_RULES)), (out) => s.exportChunk(cx, cy, cz, out), undefined, 0, { table, chunk: [cx, cy, cz] });
      const j = joinSectionsForDraw(grid.edge, grid.edge, [d], view.cells);
      return { ground: j.ground, base: j.base, instances: j.instances, solid: j.solid };
    };
    const chunks: [number, number, number][] = [];
    for (let cx = -1; cx <= 0; cx++) for (let cy = -1; cy <= 0; cy++) for (let cz = -1; cz <= 0; cz++) if (view.set(cx, cy, cz, drawOf(cx, cy, cz)) > 0) chunks.push([cx, cy, cz]);
    view.root.updateMatrixWorld(true);
    expect(chunks.length).toBeGreaterThanOrEqual(4);
    // Every surface and every piece draw casts and receives, into the static maps.
    const surfaces = view.root.children.filter((c) => c.name.startsWith('voxel-chunk ')).map(surfaceOf).filter((m) => m !== undefined);
    const pieces = view.pieces.root.children as THREE.Mesh[];
    expect(surfaces.length).toBe(chunks.length);
    expect(pieces.length).toBeGreaterThan(0);
    for (const m of [...surfaces, ...pieces]) expect([m.castShadow, m.receiveShadow, isStaticCaster(m)], m.name).toEqual([true, true, true]);
    // One report a chunk drawn, its sphere round the chunk's 16 m box (grown 1 m for its pieces).
    const shown = revision.takeLocal();
    expect(shown.all).toBe(false);
    expect(shown.spheres.length / 4).toBe(chunks.length);
    const radius = 8 * Math.sqrt(3) + 1;
    for (let i = 0; i < chunks.length; i++) {
      const [cx, cy, cz] = chunks[i]!;
      expect(Array.from(shown.spheres).slice(i * 4, i * 4 + 4).map((v) => Math.round(v * 1000) / 1000)).toEqual([cx * 16 + 8, cy * 16 + 8, cz * 16 + 8, Math.round(radius * 1000) / 1000]);
    }
    // The key light's map: drawn again for changes inside its reach only (its frustum, here a sphere test).
    expect(revision.drain((sp) => sp.center.distanceTo(new THREE.Vector3(8, 8, 8)) < sp.radius + 1)).toBe(true);
    // An edit to chunk (0, 0, 0)'s wall: that chunk's draw replaced (two reports where it stands: the old goes, the new
    // comes), nothing else; a map whose reach lies 60 m off is not drawn again.
    s.setVoxel(2, 6, 0, { material: 0, role: VOXEL_ROLE.air, shape: 0, wetness: 0 });
    view.set(0, 0, 0, drawOf(0, 0, 0));
    const edit = revision.takeLocal();
    expect(edit.spheres.length / 4).toBe(2);
    for (let k = 0; k < 2; k++) expect(Array.from(edit.spheres).slice(k * 4, k * 4 + 3)).toEqual([8, 8, 8]);
    expect(revision.drain((sp) => sp.center.distanceTo(new THREE.Vector3(68, 8, 8)) < sp.radius + 26)).toBe(false);
    s.setVoxel(2, 6, 0, { material: 3, role: VOXEL_ROLE.wall, shape: 15, wetness: 0 });
    view.set(0, 0, 0, drawOf(0, 0, 0));
    expect(revision.drain((sp) => sp.center.distanceTo(new THREE.Vector3(8, 8, 8)) < sp.radius)).toBe(true);
    // A lamp (range 14 m) 12 m out along +x from the edited chunk's side: its view reaches the chunk, and of its six
    // faces only those whose frustum holds the chunk's sphere are drawn again.
    const reported = revision.takeLocal().spheres;
    const faces = [0, 1, 2, 3, 4, 5];
    const hitOf = (lamp: THREE.Vector3): number => {
      const frusta = faces.map((f) => {
        const c = new THREE.PerspectiveCamera(90, 1, 0.5, 14);
        c.updateProjectionMatrix();
        placeCubeFace(c, f, lamp, null);
        return new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse));
      });
      return viewsHolding({ frusta, reach: new THREE.Sphere(lamp, 14) }, faces, reported);
    };
    const hit = hitOf(new THREE.Vector3(28, 3, 8));
    const count = faces.filter((f) => (hit & (1 << f)) !== 0).length;
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(6);
    // A lamp 40 m off: its view never reaches the chunk.
    expect(hitOf(new THREE.Vector3(56, 3, 8))).toBe(0);
    // Taking a chunk away reports it; hiding the near field (a measurement) is a change everywhere.
    const before = revision.value;
    view.remove(0, 0, 0);
    expect(revision.takeLocal().spheres.length / 4).toBe(1);
    view.showNear(false);
    expect(revision.value).toBe(before + 1);
    view.dispose();
  });

  it('reports a chunk shown or taken away with the bounds of what it draws, not its 16 m box: a map reaching only above its ground and wall is not drawn again', () => {
    const s = world();
    const revision = new StaticShadowRevision();
    const { view } = setup(revision);
    view.set(0, 0, 0, joined(s, 0, 0, 0, view.cells));
    view.root.updateMatrixWorld(true);
    const boxes: THREE.Box3[] = [];
    const spheres: THREE.Sphere[] = [];
    // A map whose reach starts 8 m up (its box when one is reported, else its sphere).
    const above = (sp: THREE.Sphere, box: THREE.Box3 | null): boolean => {
      spheres.push(sp.clone());
      if (box !== null) boxes.push(box.clone());
      return box !== null ? box.max.y > 8 : sp.center.y + sp.radius > 8;
    };
    expect(revision.drain(above)).toBe(false);
    view.remove(0, 0, 0);
    expect(revision.drain(above)).toBe(false);
    expect(boxes.length).toBe(2);
    // The ground and the wall (whose top is 6 m up), grown 1 m for pieces; the chunk's box would reach 17 m.
    for (const b of boxes) {
      expect(b.max.y).toBeGreaterThan(6.9);
      expect(b.max.y).toBeLessThanOrEqual(7 + 1e-6);
      expect(b.min.y).toBeGreaterThanOrEqual(-1 - 1e-6);
      expect(b.max.x).toBeLessThanOrEqual(17 + 1e-6);
    }
    expect(boxes[1]!.equals(boxes[0]!)).toBe(true);
    // The sphere is the chunk's, as the shadow atlas takes it: it alone would have drawn the map.
    for (const sp of spheres) expect(sp.center.y + sp.radius).toBeGreaterThan(8);
    view.dispose();
  });

  it('casts no shadow and reports nothing without shadows', () => {
    const s = world();
    const revision = new StaticShadowRevision();
    const { view } = setup();
    view.set(0, 0, 0, joined(s, 0, 0, 0, view.cells));
    const m = surfaceOf(view.root.children.find((c) => c.name === 'voxel-chunk 0,0,0')!);
    expect([m.castShadow, m.receiveShadow, isStaticCaster(m)]).toEqual([false, false, false]);
    expect(revision.takeLocal().spheres.length).toBe(0);
    view.dispose();
  });
});

describe('where a view draws in full detail', () => {
  it('counts the surfaces of whole chunks near a point, on the ground and at any height, and no coarser ones', () => {
    const half = 8;
    const at = (x: number, z: number, level = 0) => ({ x, y: 200, z, radius: half * 2 ** level * Math.sqrt(3), materials: new Uint16Array(1) });
    const near = (uses: ReturnType<typeof at>[]): boolean => drawsRound({ grid: chunkGrid(32), materialUses: () => uses }, [100, 2, -50], 32);
    // Its side, not its middle, within the distance.
    expect([near([at(140, -50)]), near([at(141, -50)]), near([at(100, -90)]), near([at(100, -91)])]).toEqual([true, false, true, false]);
    expect([near([at(100, -50, 1)]), near([at(100, -50, 1), at(100, -50)]), near([])]).toEqual([false, true, false]);
  });
});
