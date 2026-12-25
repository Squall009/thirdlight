/**
 * Kit pieces as the camera swings: a real chunk view over real derives of a
 * stone planter wall that crosses a chunk border (coping along its top,
 * corner pieces down its edges), viewed from two camera positions 1.5 m
 * apart at about 5 m, back and forth. Whatever the camera, the view's pass
 * draws every copy whose sphere is in its frustum, each as derived; with the
 * GPU culler on, the copies it is handed (its pools, by slot, at the places
 * the view draws) are those same copies with spheres that hold them.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  buildApron,
  chunkGrid,
  createWorldStore,
  deriveWithApron,
  FloatingOrigin,
  jobRadius,
  joinSectionsForDraw,
  MATERIAL_BITS,
  SHADER_BORDER_CELLS,
  SHADER_READ_DEPTH_CELLS,
  shaderGridSide,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WETNESS_MAX,
  WORLD_RULES,
  worldPieceTable,
  type PaletteStore,
  type PieceTable,
} from '@thirdlight/voxel';
import { CULLED_COPIES_KEY, INSTANCE_MATRIX_FLOATS, type CulledCopies } from './attribute-instancing';
import { InstanceOcclusion } from './occlusion-instances';
import { wgslRenderer } from './test-wgsl';
import { isPieceDraw, pieceCopyMatrix, pieceDrawColumns, pieceDrawCopies } from './voxel-piece-draw';
import { VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { VoxelKitMeshes, type VoxelKitRecordLike } from './voxel-kit-pieces';
import { PIECE_SOURCE_KEY } from './voxel-piece-batches';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { createVoxelSurface } from './voxel-surface';

const grid = chunkGrid(32);
const R = jobRadius(WORLD_RULES);
const STONE = 3;
const RUBBLE = 4;
const COPING = { assetId: 'coping', digest: 'c'.repeat(64) };
const CORNER = { assetId: 'corner', digest: 'd'.repeat(64) };
const RUBBLE_COPING = { assetId: 'rubble-coping', digest: 'e'.repeat(64) };
const KITS: VoxelKitRecordLike[] = [
  { voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-top': { meshes: [{ mesh: COPING }] }, 'edge-out-vertical': { meshes: [{ mesh: CORNER }] } } },
  { voxelKitId: 'rubble', materials: [RUBBLE], slots: { 'edge-out-top': { meshes: [{ mesh: RUBBLE_COPING }] } } },
];

/** The chunks drawn (cx, cz; cy 0): round the planter, so chunks cross the frustum's edges as the camera swings. */
const CHUNKS: ReadonlyArray<readonly [number, number]> = [-2, -1, 0, 1, 2, 3].flatMap((cx) => [-1, 0, 1, 2].map((cz) => [cx, cz] as const));

/**
 * Ground over every chunk drawn, a low stone wall in each (so every chunk holds copies of each draw), and the
 * planter, 3 cells high: a front run along x from 24 to 40 (across the chunk border at 32, stone then rubble from
 * 34) and a side run along z at x 24.
 */
function world(): PaletteStore {
  const s = createWorldStore(grid);
  for (const [cx, cz] of CHUNKS) {
    const x0 = cx * 32;
    const z0 = cz * 32;
    for (let x = x0; x < x0 + 32; x++) for (let z = z0; z < z0 + 32; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 1, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
    if (cx === 0 && cz === 0) continue;
    for (let x = x0 + 4; x < x0 + 12; x++) for (let y = 4; y < 6; y++) s.setVoxel(x, y, z0 + 20, { material: x < x0 + 8 ? STONE : RUBBLE, role: VOXEL_ROLE.wall, shape: 15, wetness: 0 });
  }
  for (let y = 4; y < 7; y++) {
    for (let x = 24; x < 40; x++) s.setVoxel(x, y, 16, { material: x < 34 ? STONE : RUBBLE, role: VOXEL_ROLE.wall, shape: 15, wetness: 0 });
    for (let z = 8; z < 16; z++) s.setVoxel(24, y, z, { material: STONE, role: VOXEL_ROLE.wall, shape: 15, wetness: 0 });
  }
  return s;
}

const renderer = (): VoxelGridRenderer => ({ backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined });

function view(): { v: VoxelChunkView; table: PieceTable; gridView: (position: THREE.Vector3, yawRad: number) => VoxelChunkView } {
  const meshes = new VoxelKitMeshes();
  // Six segments a side: copies of 432 triangles, worth culling one by one on the GPU.
  meshes.add(COPING, new THREE.BoxGeometry(0.5, 0.08, 0.6, 6, 6, 6));
  meshes.add(CORNER, new THREE.BoxGeometry(0.08, 0.5, 0.08, 6, 6, 6));
  meshes.add(RUBBLE_COPING, new THREE.BoxGeometry(0.5, 0.1, 0.6, 6, 6, 6));
  const table = worldPieceTable(KITS, 0);
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  const v = new VoxelChunkView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 1e9, origin: { x: 0, y: 0, z: 0 } }), surface, renderer: renderer(), kits: meshes.set(table, KITS) });
  // A structure grid's view: its pieces go into the world view's batches, turned by its yaw and moved to its place.
  const gridView = (position: THREE.Vector3, yawRad: number): VoxelChunkView => {
    const g = new VoxelChunkView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 1e9 }), surface, renderer: renderer(), kits: meshes.set(table, KITS), sharedPieces: v.pieces });
    g.root.position.copy(position);
    g.root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
    g.root.updateMatrixWorld(true);
    return g;
  };
  return { v, table, gridView };
}

/** Every chunk drawn, each derived from the store with its own apron, drawn as a join does. */
function drawWorld(v: VoxelChunkView, s: PaletteStore, table: PieceTable): void {
  for (const [cx, cz] of CHUNKS) {
    const d = deriveWithApron(grid, WORLD_RULES, buildApron(s, cx, 0, cz, R), (out) => s.exportChunk(cx, 0, cz, out), undefined, 0, { table, chunk: [cx, 0, cz] });
    const j = joinSectionsForDraw(grid.edge, grid.edge, [d], v.cells);
    v.set(cx, 0, cz, { ground: j.ground, base: j.base, instances: j.instances, solid: j.solid });
  }
}

const draws = (v: VoxelChunkView): THREE.Mesh[] => v.pieces.root.children.filter(isPieceDraw);
const kindOf = (mesh: THREE.Mesh): string => JSON.stringify((mesh.userData[PIECE_SOURCE_KEY] as THREE.BoxGeometry).parameters);

interface Copy {
  readonly key: string;
  readonly sphere: THREE.Sphere;
}

/** Copy `i` of a draw read from `columns` (16 floats a copy, as the GPU reads them): its world transform (0.1 mm) and its sphere. */
function copyOf(mesh: THREE.Mesh, columns: Float32Array, i: number): Copy {
  const m = new THREE.Matrix4().fromArray(columns, i * INSTANCE_MATRIX_FLOATS);
  const e = m.elements;
  e[3] = e[7] = e[11] = 0;
  e[15] = 1;
  m.premultiply(mesh.matrixWorld);
  const g = mesh.userData[PIECE_SOURCE_KEY] as THREE.BufferGeometry;
  if (g.boundingSphere === null) g.computeBoundingSphere();
  const sphere = g.boundingSphere!.clone().applyMatrix4(m);
  return { key: `${kindOf(mesh)}|${m.elements.map((x) => Math.round(x * 1e4)).join(',')}`, sphere };
}

/** Every copy the view holds (outside a pass: all), by draw. */
function allCopies(v: VoxelChunkView): Copy[] {
  v.root.updateMatrixWorld(true);
  const out: Copy[] = [];
  for (const mesh of draws(v)) for (let i = 0; i < pieceDrawCopies(mesh); i++) out.push(copyOf(mesh, pieceDrawColumns(mesh).array as Float32Array, i));
  return out;
}

const frustumOf = (cam: THREE.Camera): THREE.Frustum => new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));

/** The planter's corner (metres): where both cameras look. */
const CORNER_AT = new THREE.Vector3(12.25, 3, 8.25);
/** Two camera positions 1.5 m apart, about 5 m from the corner, the player between. */
const POSITIONS = [new THREE.Vector3(9.5, 4.5, 3), new THREE.Vector3(11, 4.5, 2.6)];

function aim(cam: THREE.PerspectiveCamera, at: THREE.Vector3, placed: THREE.Matrix4): void {
  cam.position.copy(at).applyMatrix4(placed);
  cam.lookAt(CORNER_AT.clone().applyMatrix4(placed));
  cam.updateMatrixWorld(true);
}

describe('kit pieces as the camera swings', () => {
  const cases = [false, true].flatMap((culled) => [null, { position: new THREE.Vector3(40, 1, -6), yawRad: Math.PI / 6 }].map((grid) => ({ culled, grid })));
  for (const { culled, grid: gridPlace } of cases) {
    it(`the view draws every copy in its frustum, as derived, from either of two positions 1.5 m apart (GPU occlusion culling ${culled ? 'on' : 'off'}${gridPlace === null ? '' : ', the planter in a structure grid turned 30°'})`, () => {
      const { v, table, gridView } = view();
      const g = gridPlace === null ? null : gridView(gridPlace.position, gridPlace.yawRad);
      drawWorld(g ?? v, world(), table);
      const placed = g === null ? new THREE.Matrix4() : g.root.matrixWorld.clone();
      const scene = new THREE.Scene();
      scene.add(v.root);
      if (g !== null) scene.add(g.root);
      scene.updateMatrixWorld(true);
      const occ = culled ? new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true }) : null;
      occ?.attach(scene);
      const derived = allCopies(v);
      const derivedKeys = new Set(derived.map((c) => c.key));
      // Coping on both runs and both materials, corners down the edges: the planter is dressed.
      expect(new Set(derived.map((c) => c.key.split('|')[0])).size).toBe(3);
      expect(derived.length).toBeGreaterThan(40);
      const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
      const shadow = new THREE.OrthographicCamera(-30, 30, 30, -30, 1, 200);
      shadow.position.set(20, 60, 20);
      shadow.lookAt(20, 0, 8);
      shadow.updateMatrixWorld(true);
      const r = {} as never;
      const pass = (camera: THREE.Camera, override: boolean, mesh: THREE.Mesh): number => {
        scene.overrideMaterial = override ? new THREE.MeshBasicMaterial() : null;
        mesh.onBeforeRender(r, scene, camera, mesh.geometry, mesh.material as THREE.Material, null as never);
        const n = pieceDrawCopies(mesh);
        mesh.onAfterRender(r, scene, camera, mesh.geometry, mesh.material as THREE.Material, null as never);
        scene.overrideMaterial = null;
        return n;
      };
      /** One frame: the shadow map, the culler's update, the view; what the view drew (and what the culler holds). */
      const frame = (): { drawn: Set<string>; pooled: Set<string> | null } => {
        const drawn = new Set<string>();
        for (const mesh of draws(v)) pass(shadow, true, mesh);
        occ?.update([], cam);
        let pooled: Set<string> | null = null;
        for (const mesh of draws(v)) {
          const n = pass(cam, false, mesh);
          const cols = pieceDrawColumns(mesh).array as Float32Array;
          for (let i = 0; i < n; i++) drawn.add(copyOf(mesh, cols, i).key);
          const c = mesh.userData[CULLED_COPIES_KEY] as (CulledCopies & { n: number; row: number }) | undefined;
          if (occ === null || c === undefined || c.row < 0) continue;
          // What the culler tests and draws: the slot at each place, the copy at that slot in its pools.
          pooled ??= new Set();
          const pool = c.matrices.array as Float32Array;
          const pools = (occ as unknown as { pools: { spheres: THREE.BufferAttribute; slots: THREE.BufferAttribute } }).pools;
          const spheres = pools.spheres.array as Float32Array;
          const slots = pools.slots.array as Uint32Array;
          expect(c.n).toBe(n);
          for (let at = 0; at < c.n; at++) {
            const slot = slots[c.base + at]!;
            const copy = copyOf(mesh, pool, c.base + slot);
            pooled.add(copy.key);
            const o = (c.base + slot) * 4;
            expect(Math.hypot(spheres[o]! - copy.sphere.center.x, spheres[o + 1]! - copy.sphere.center.y, spheres[o + 2]! - copy.sphere.center.z), 'the tested sphere is the copy\'s').toBeLessThan(1e-3);
            expect(spheres[o + 3]!).toBeGreaterThanOrEqual(copy.sphere.radius - 1e-4);
          }
        }
        return { drawn, pooled };
      };
      const seen: Set<string>[] = [];
      // A camera first met draws everything; then back and forth between the two places, three times.
      aim(cam, POSITIONS[0]!, placed);
      frame();
      for (let swing = 0; swing < 6; swing++) {
        const at = POSITIONS[swing % 2]!;
        aim(cam, at, placed);
        for (let f = 0; f < 2; f++) {
          const { drawn, pooled } = frame();
          for (const k of drawn) expect(derivedKeys.has(k), 'a drawn copy is a derived one').toBe(true);
          const frustum = frustumOf(cam);
          const inView = derived.filter((c) => frustum.intersectsSphere(c.sphere)).map((c) => c.key);
          expect(inView.length).toBeGreaterThan(20);
          expect(inView.filter((k) => !drawn.has(k)), `copies in view the view leaves out (swing ${swing}, frame ${f})`).toEqual([]);
          if (occ !== null) {
            expect(pooled, 'the culler was handed the view').not.toBeNull();
            expect([...pooled!].sort()).toEqual([...drawn].sort());
          }
          if (f === 1) seen[swing] = new Set(inView.filter((k) => drawn.has(k)));
        }
      }
      // The swing moved chunks across the frustum's edges: the draws were written again in a new order.
      expect(v.pieces.reorders).toBeGreaterThan(2);
      // The same place drew the same set each time.
      expect([...seen[2]!].sort()).toEqual([...seen[0]!].sort());
      expect([...seen[3]!].sort()).toEqual([...seen[1]!].sort());
      occ?.clear();
      g?.dispose();
      v.dispose();
    });
  }
});
