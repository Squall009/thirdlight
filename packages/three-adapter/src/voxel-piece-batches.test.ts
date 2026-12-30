/**
 * Kit pieces drawn across chunks: a real chunk view over real derives (a
 * stone wall dressed with a kit coping), its piece draws read back as the
 * GPU would read them, and their per-pass counts as three asks for them
 * right before each draw.
 */
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import {
  buildApron,
  chunkGrid,
  createWorldStore,
  CUBE_ROTATION_X90,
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
  type ChunkDrawBatch,
  type DerivedData,
  type PaletteStore,
  type PieceTable,
} from '@thirdlight/voxel';
import { CULLABLE_COPIES_KEY, type CullableCopies, CULLED_COPIES_ATTRIBUTE, CULLED_COPIES_KEY, INSTANCE_MATRIX_FLOATS, type CulledCopies } from './attribute-instancing';
import { InstanceOcclusion } from './occlusion-instances';
import { passCastersOf } from './pass-casters';
import { castsNear, type CasterRegionTest } from './shadow-casters';
import { wgslOf, wgslRenderer, litScene } from './test-wgsl';
import { isPieceDraw, PieceDraw, pieceCopyData as copyDataAt, pieceCopyMatrix as copyMatrixAt, pieceDrawColumns as columnsOf, pieceDrawCopies as copiesOf } from './voxel-piece-draw';
import { VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { applyChunkDrawBatch } from './voxel-batch-stage';
import { VoxelKitMeshes, type VoxelKitRecordLike } from './voxel-kit-pieces';
import { PIECE_ANCHOR_REACH_CELLS, PIECE_SOURCE_KEY, VoxelPieceBatches } from './voxel-piece-batches';
import { pieceCellOfRider } from './voxel-trim-u';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { createVoxelSurface, type VoxelSurface as VoxelChunkViewSurface } from './voxel-surface';

const grid = chunkGrid(32);
const R = jobRadius(WORLD_RULES);
const STONE = 3;
const COPING = { assetId: 'coping', digest: 'c'.repeat(64) };
const CORNER = { assetId: 'corner', digest: 'd'.repeat(64) };
const KITS: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-top': { meshes: [{ mesh: COPING }] }, 'edge-out-vertical': { meshes: [{ mesh: CORNER }] } } }];

/** Flat ground and a stone wall 12 long and 8 high in chunk 0,0,0 (`wet`: the wall's wetness). */
function world(wet = 0): PaletteStore {
  const s = createWorldStore(grid);
  for (let x = 2; x < 30; x++) for (let z = 2; z < 30; z++) for (let y = 0; y < 4; y++) s.setVoxel(x, y, z, { material: 1, role: VOXEL_ROLE.terrain, shape: 15, wetness: 0 });
  for (let x = 8; x < 20; x++) for (let y = 4; y < 12; y++) s.setVoxel(x, y, 16, { material: STONE, role: VOXEL_ROLE.wall, shape: 15, wetness: wet });
  return s;
}

const renderer = (): VoxelGridRenderer => ({ backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined });

interface TestKits {
  readonly meshes: VoxelKitMeshes;
  readonly kits: VoxelKitRecordLike[];
}

/** `segments`: the boxes' segments a side (more triangles a piece: copies worth culling one by one). */
function kitSet(segments = 1): TestKits {
  const meshes = new VoxelKitMeshes();
  meshes.add(COPING, new THREE.BoxGeometry(0.5, 0.06, 0.06, segments, segments, segments));
  meshes.add(CORNER, new THREE.BoxGeometry(0.06, 0.5, 0.06, segments, segments, segments));
  return { meshes, kits: KITS };
}

function view(origin = { x: 0, y: 0, z: 0 }, segments = 1, shadows = false, { meshes, kits }: TestKits = kitSet(segments)): { v: VoxelChunkView; meshes: VoxelKitMeshes; table: PieceTable } {
  const table = worldPieceTable(kits, 0);
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  const v = new VoxelChunkView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 1e9, origin }), surface, renderer: renderer(), kits: meshes.set(table, kits), shadows });
  return { v, meshes, table };
}

const derive = (s: PaletteStore, table: PieceTable): DerivedData => deriveWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, R), (out) => s.exportChunk(0, 0, 0, out), undefined, 0, { table, chunk: [0, 0, 0] });

/** Chunk `cx, 0, cz` drawn from chunk 0,0,0's derive (its shader grid written into the view's cells as a join does). */
function draw(v: VoxelChunkView, d: DerivedData, cx: number, cz = 0): void {
  const j = joinSectionsForDraw(grid.edge, grid.edge, [d], v.cells);
  v.set(cx, 0, cz, { ground: j.ground, base: j.base, instances: j.instances, solid: j.solid });
}

const draws = (v: VoxelChunkView): THREE.Mesh[] => v.pieces.root.children.filter(isPieceDraw);
const countOf = copiesOf;
const matrixAt = copyMatrixAt;
const dataAt = copyDataAt;

/** Every drawn instance as the GPU reads it: its world matrix (rounded to 0.1 mm, or `scale`) and its data quad, by draw, sorted. */
function drawn(v: VoxelChunkView, scale = 1e4): string[] {
  v.root.updateMatrixWorld(true);
  const out: string[] = [];
  const m = new THREE.Matrix4();
  for (const mesh of draws(v)) {
    for (let i = 0; i < countOf(mesh); i++) {
      matrixAt(mesh, i, m).premultiply(mesh.matrixWorld);
      const q = dataAt(mesh, i);
      const kind = JSON.stringify((mesh.userData[PIECE_SOURCE_KEY] as THREE.BoxGeometry).parameters);
      out.push(`${kind}|${m.elements.map((e) => Math.round(e * scale)).join(',')}|${q.join(',')}`);
    }
  }
  return out.sort();
}

/** The world x (metres) of each of the first `n` instances of a draw. */
function xs(mesh: THREE.Mesh, n: number): number[] {
  mesh.updateMatrixWorld(true);
  const m = new THREE.Matrix4();
  return Array.from({ length: n }, (_, i) => new THREE.Vector3().setFromMatrixPosition(matrixAt(mesh, i, m).premultiply(mesh.matrixWorld)).x);
}

describe('kit pieces drawn across chunks', () => {
  it('draw one instanced mesh a piece kind for every chunk; adds, removes and swaps leave buffers equal to a rebuild', () => {
    const { v, table } = view();
    const d = derive(world(), table);
    for (let cx = 0; cx < 6; cx++) draw(v, d, cx);
    const per = v.piecesOf(0, 0, 0);
    expect(per).toBeGreaterThan(5);
    // Two piece kinds (coping, corner) over six chunks: two draws, not twelve.
    expect(v.pieceDraws).toBe(2);
    expect(draws(v).length).toBe(2);
    expect(v.instances).toBe(6 * per);
    // Drawn after every surface of the view (three sorts the opaque list by render order first).
    const surfaces: THREE.Mesh[] = [];
    v.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh === true && o.parent !== v.pieces.root) surfaces.push(o as THREE.Mesh);
    });
    expect(surfaces.length).toBeGreaterThan(0);
    for (const m of draws(v)) expect(m.renderOrder).toBeGreaterThan(Math.max(...surfaces.map((x) => x.renderOrder)));
    // Remove, add, swap (a chunk replaced by another derive), in any order.
    v.remove(2, 0, 0);
    v.remove(4, 0, 0);
    draw(v, d, 9);
    draw(v, derive(world(5), table), 1);
    draw(v, d, 3, 4);
    const after = drawn(v);
    // A rebuild of the same chunks in another order.
    const fresh = view().v;
    draw(fresh, d, 3, 4);
    draw(fresh, derive(world(5), table), 1);
    for (const cx of [9, 5, 3, 0]) draw(fresh, d, cx);
    expect(after).toEqual(drawn(fresh));
    expect(v.instances).toBe(fresh.instances);
    // Everything gone: no draw left.
    for (const [cx, cz] of [[0, 0], [1, 0], [3, 0], [5, 0], [9, 0], [3, 4]] as const) v.remove(cx, 0, cz);
    expect([v.instances, v.pieceDraws, v.pieces.root.children.length]).toEqual([0, 0, 0]);
    v.dispose();
    fresh.dispose();
  });

  it('a mesh that several slots of a kit name is one draw, every copy where a mesh a slot would have it', () => {
    /** The wall in both kinds of slot dressed with one shape of box, the upright edges' (turned to stand) named `upright`. */
    const shown = (upright: typeof COPING): { draws: number; copies: string[] } => {
      const kits: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-top': { meshes: [{ mesh: COPING }, { mesh: upright, weight: 2 }] }, 'edge-out-vertical': { meshes: [{ mesh: upright, rotation: CUBE_ROTATION_X90 }] } } }];
      const meshes = new VoxelKitMeshes();
      for (const ref of [COPING, CORNER]) meshes.add(ref, new THREE.BoxGeometry(0.5, 0.06, 0.06));
      const { v, table } = view(undefined, undefined, undefined, { meshes, kits });
      const d = derive(world(), table);
      draw(v, d, 0);
      draw(v, d, 1);
      const out = { draws: v.pieceDraws, copies: drawn(v) };
      v.dispose();
      meshes.dispose();
      return out;
    };
    const apart = shown(CORNER);
    const one = shown(COPING);
    expect([apart.draws, one.draws]).toEqual([2, 1]);
    expect(one.copies.length).toBeGreaterThan(40);
    expect(one.copies).toEqual(apart.copies);
  });

  it("structure grids' views draw in their world's batches: each copy turned by its grid's yaw and moved to its place, no draw of their own", () => {
    const { v, meshes, table } = view();
    const d = derive(world(), table);
    draw(v, d, 0);
    const alone = drawn(v, 1e3);
    // Chunk 0's copies (to the millimetre: the turned ones are rounded in 32 bits) as the GPU reads them, each placed by `t` (what a grid's root at that place would do to them).
    const placedBy = (t: THREE.Matrix4): string[] => {
      const out: string[] = [];
      const m = new THREE.Matrix4();
      for (const mesh of draws(v)) {
        mesh.updateMatrixWorld(true);
        for (let i = 0; i < countOf(mesh); i++) {
          matrixAt(mesh, i, m).premultiply(mesh.matrixWorld).premultiply(t);
          const kind = JSON.stringify((mesh.userData[PIECE_SOURCE_KEY] as THREE.BoxGeometry).parameters);
          out.push(`${kind}|${m.elements.map((e) => Math.round(e * 1e3)).join(',')}|${dataAt(mesh, i).join(',')}`);
        }
      }
      return out;
    };
    const along = placedBy(new THREE.Matrix4().makeTranslation(32, 0, 0));
    const turnedM = new THREE.Matrix4().compose(new THREE.Vector3(100, 2, -40), new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 6), new THREE.Vector3(1, 1, 1));
    const turned = placedBy(turnedM);
    // Two grids sharing the world view's batches and surface: one at yaw 0 two chunks along +x, one turned 30°.
    const place = (position: [number, number, number], yawRad: number): VoxelChunkView => {
      const g = new VoxelChunkView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 1e9 }), surface: (v as unknown as { shading: VoxelChunkViewSurface }).shading, renderer: renderer(), kits: meshes.set(table, KITS), sharedPieces: v.pieces });
      g.root.position.set(...position);
      g.root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
      return g;
    };
    const g0 = place([32, 0, 0], 0);
    const g30 = place([100, 2, -40], Math.PI / 6);
    draw(g0, d, 0);
    draw(g30, d, 0);
    // Still two draws (coping, corner) for three chunks of three views; each grid's own count is its chunk's.
    expect(v.pieceDraws).toBe(2);
    expect(draws(v).length).toBe(2);
    expect([g0.pieceDraws, g30.pieceDraws, g0.root.children.some(isPieceDraw)]).toEqual([0, 0, false]);
    const per = v.piecesOf(0, 0, 0);
    expect([g0.instances, g30.instances, v.pieces.instances]).toEqual([per, per, 3 * per]);
    expect(drawn(v, 1e3)).toEqual([...alone, ...along, ...turned].sort());
    // A grid's chunk leaving takes only its copies; a grid view going leaves the world's draws.
    g30.remove(0, 0, 0);
    expect(drawn(v, 1e3)).toEqual([...alone, ...along].sort());
    g0.dispose();
    expect(drawn(v, 1e3)).toEqual(alone);
    expect(v.pieceDraws).toBe(2);
    g30.dispose();
    v.dispose();
  });

  it('a batch changes its chunks\' pieces together, at its end; a chunk past the anchor\'s reach moves it and nothing moves on screen', () => {
    const { v, table } = view();
    const d = derive(world(), table);
    const j = joinSectionsForDraw(grid.edge, grid.edge, [d], v.cells);
    draw(v, d, 0);
    draw(v, d, 1);
    const before = drawn(v);
    const versions = (): number[] => draws(v).map((m) => columnsOf(m).version);
    const was = versions();
    // One streamer task: chunk 1 goes, chunk 2 comes. Inside the batch nothing is written; after it, both at once.
    const chunk = (cx: number): ChunkDrawBatch['chunks'][number] => ({ kind: 'draw', cx, cy: 0, cz: 0, ground: j.ground, base: j.base, instances: j.instances, solid: j.solid, cells: j.solid >= 0 ? undefined : v.cells.slice() }) as unknown as ChunkDrawBatch['chunks'][number];
    let mid: number[] = [];
    v.inBatch(() => {
      v.remove(1, 0, 0);
      mid = versions();
      draw(v, d, 2);
    });
    expect(mid).toEqual(was);
    const moved = drawn(v);
    expect(moved).not.toEqual(before);
    expect(moved.length).toBe(before.length);
    // The same through a streamer batch.
    applyChunkDrawBatch(v, { world: 'w', chunks: [{ kind: 'remove', cx: 2, cy: 0, cz: 0 }, chunk(1)] } as unknown as ChunkDrawBatch);
    expect(drawn(v)).toEqual(before);
    // A chunk 1.6 km out: the anchor moves to it, every instance stays where it was in the world.
    const far = Math.ceil((PIECE_ANCHOR_REACH_CELLS + 1200) / grid.edge);
    const anchorAt = v.pieces.root.position.x;
    draw(v, d, far);
    expect(v.pieces.root.position.x).not.toBe(anchorAt);
    const withFar = drawn(v);
    const alone = view().v;
    for (const cx of [0, 1, far]) draw(alone, d, cx);
    expect(withFar).toEqual(drawn(alone));
    // The far chunk's matrices are small (metres from the anchor, which is its corner now).
    const m = new THREE.Matrix4();
    let near = 0;
    for (const mesh of draws(v)) for (let i = 0; i < countOf(mesh); i++) if (Math.abs(matrixAt(mesh, i, m).elements[12]!) < grid.edge * VOXEL_SIZE_M) near++;
    expect(near).toBe(v.piecesOf(far, 0, 0));
    expect(INSTANCE_MATRIX_FLOATS).toBe(16);
    v.dispose();
    alone.dispose();
  });

  /** A camera straight down over x, 8 m to each side: a shadow map's. */
  function mapOver(x: number): THREE.OrthographicCamera {
    const c = new THREE.OrthographicCamera(-8, 8, 8, -8, 1, 400);
    c.up.set(0, 0, -1);
    c.position.set(x, 100, 8);
    c.lookAt(x, 0, 8);
    c.updateMatrixWorld(true);
    return c;
  }

  /** A narrow view down −z at x. */
  function viewAt(x: number): THREE.PerspectiveCamera {
    const c = new THREE.PerspectiveCamera(20, 1, 0.5, 200);
    look(c, x);
    return c;
  }

  function look(c: THREE.PerspectiveCamera, x: number): void {
    c.position.set(x, 3, 60);
    c.lookAt(x, 3, 8);
    c.updateMatrixWorld(true);
  }

  /** The copies a scene pass through `camera` draws of `mesh`. */
  function pass(scene: THREE.Scene, mesh: THREE.Mesh, camera: THREE.Camera): number {
    mesh.onBeforeRender({} as never, scene, camera, mesh.geometry, mesh.material as THREE.Material, null as never);
    const n = countOf(mesh);
    mesh.onAfterRender({} as never, scene, camera, mesh.geometry, mesh.material as THREE.Material, null as never);
    return n;
  }

  /** The world x (metres) of what `mesh` casts into the map of `camera` (`meets`: what more the pass asks of a sphere). */
  function cast(mesh: THREE.Mesh, camera: THREE.Camera, meets: CasterRegionTest | null = null): number[] {
    const casters = passCastersOf(mesh)!;
    const n = casters.pick(camera, meets);
    if (n === 0) return [];
    expect(countOf(casters.mesh)).toBe(n);
    const m = new THREE.Matrix4();
    return Array.from({ length: n }, (_, i) => matrixAt(casters.mesh, i, m).premultiply(casters.mesh.matrixWorld).elements[12]!);
  }

  it('a draw is bounded round every chunk it draws as they come and go, and by no more once an eighth of them has gone', () => {
    const batches = new VoxelPieceBatches({ origin: new FloatingOrigin({ grid, rebaseDistanceM: 1e9, origin: { x: 0, y: 0, z: 0 } }), shadows: false });
    const kind = { key: 'post', geometry: new THREE.BoxGeometry(), material: new THREE.MeshStandardMaterial() };
    const put = (i: number): object => {
      const id = { i };
      batches.set(id, [i * grid.edge, 0, 0], grid.edge * VOXEL_SIZE_M, [{ kind, n: 1, matrices: new Float32Array(new THREE.Matrix4().elements), data: new Float32Array(4) }]);
      return id;
    };
    const row = Array.from({ length: 40 }, (_, i) => put(i));
    batches.flush();
    const bound = (): THREE.Sphere => (batches.root.children[0] as THREE.Mesh).geometry.boundingSphere!;
    const reaches = (i: number): boolean => bound().containsPoint(new THREE.Vector3((i + 0.5) * grid.edge * VOXEL_SIZE_M, 0, 0));
    const whole = bound().radius;
    const radii: number[] = [];
    for (let gone = 1; gone <= 5; gone += 1) {
      batches.remove(row.pop()!);
      batches.flush();
      radii.push(bound().radius);
      expect([0, row.length - 1].map(reaches)).toEqual([true, true]);
    }
    expect([radii.slice(0, 4), radii[4]! < whole, batches.instances]).toEqual([[whole, whole, whole, whole], true, 35]);
    row.push(put(60));
    batches.flush();
    expect([0, 60].map(reaches)).toEqual([true, true]);
    expect(batches.instances).toBe(36);
    batches.dispose();
  });

  it("a lamp's view is handed the kinds it sees a copy of, not all those of the chunks it reaches into", () => {
    const batches = new VoxelPieceBatches({ origin: new FloatingOrigin({ grid, rebaseDistanceM: 1e9, origin: { x: 96, y: 0, z: -64 } }), shadows: true, staticCasters: true });
    // One post of each kind in a chunk 16 m a side, at x 2, 6, 10 and 14 m, 8 m in.
    const at = [2, 6, 10, 14];
    const cell = 100;
    const runs = at.map((x, i) => ({ kind: { key: `post ${i}`, geometry: new THREE.BoxGeometry(0.2, 2, 0.2), material: new THREE.MeshStandardMaterial() }, n: 1, matrices: new Float32Array(new THREE.Matrix4().makeTranslation(x, 1, 8).elements), data: new Float32Array(4) }));
    batches.set({}, [cell, 0, 0], grid.edge * VOXEL_SIZE_M, runs);
    batches.flush();
    // (As the world's floating origin moves it.)
    batches.root.position.set(3, 0, 5);
    batches.root.updateMatrix();
    batches.root.updateMatrixWorld(true);
    const corner = new THREE.Vector3((cell - 96) * VOXEL_SIZE_M + 3, 0, 64 * VOXEL_SIZE_M + 5);
    const lamp = (fov: number, x: number, z: number): THREE.PerspectiveCamera => {
      const c = new THREE.PerspectiveCamera(fov, 1, 0.5, 11);
      c.position.set(8, 1, 2).add(corner);
      c.lookAt(new THREE.Vector3(x, 1, z).add(corner));
      c.updateMatrixWorld(true);
      return c;
    };
    const seen = (camera: THREE.Camera): number[] => batches.root.children.flatMap((mesh, i) => (passCastersOf(mesh)!.pick(camera, null) > 0 ? [at[i]!] : []));
    // The lamp is 2 m in: a wide view sees them all, a narrow one the post it looks at, one that looks away none.
    expect(seen(lamp(100, 8, 8))).toEqual(at);
    expect(seen(lamp(10, 6, 8))).toEqual([6]);
    expect(seen(lamp(10, 14, 8))).toEqual([14]);
    expect(seen(lamp(90, 8, -8))).toEqual([]);
    expect(seen(lamp(100, 8, 8))).toEqual(at);
    batches.dispose();
  });

  it("the view's pass draws its chunks' copies, nearest chunk first, and any other camera's every one", () => {
    const { v, table } = view();
    const d = derive(world(), table);
    // Chunks 0 … 9 along x (16 m each).
    for (let cx = 0; cx < 10; cx++) draw(v, d, cx);
    const scene = new THREE.Scene();
    scene.add(v.root);
    scene.updateMatrixWorld(true);
    const [mesh] = draws(v);
    const total = countOf(mesh!);
    const per = total / 10;
    // At chunks 2 and 3 (x 32 … 64 m).
    const cam = viewAt(48);
    // A camera first met draws everything; from its next pass on, its chunks only.
    expect(pass(scene, mesh!, cam)).toBe(total);
    const inView = pass(scene, mesh!, cam);
    expect(inView).toBeGreaterThan(0);
    expect(inView).toBeLessThan(total / 2);
    expect(inView % per).toBe(0);
    for (const x of xs(mesh!, inView)) expect(x > 16 && x < 80).toBe(true);
    // Outside a pass the draw holds all, each chunk's copies once.
    expect(countOf(mesh!)).toBe(total);
    expect(new Set(xs(mesh!, total).map((x) => Math.floor(x / 16))).size).toBe(10);
    // The view moves on to chunks 6 and 7: culled before its next draw.
    look(cam, 112);
    const next = pass(scene, mesh!, cam);
    expect(next).toBeGreaterThan(0);
    for (const x of xs(mesh!, next)) expect(x > 80 && x < 144).toBe(true);
    v.dispose();
  });

  it('a shadow map draws the copies of the chunks it sees, in its own draw; many maps in turn write nothing of the view\'s', () => {
    const { v, table } = view(undefined, 1, true);
    const d = derive(world(), table);
    for (let cx = 0; cx < 24; cx++) draw(v, d, cx);
    const scene = new THREE.Scene();
    scene.add(v.root);
    scene.updateMatrixWorld(true);
    const [mesh] = draws(v);
    const total = countOf(mesh!);
    const per = total / 24;
    const cam = viewAt(48);
    pass(scene, mesh!, cam);
    const inView = pass(scene, mesh!, cam);
    const { reorders } = v.pieces;
    const { version } = columnsOf(mesh!);
    // Twelve maps (more than any lamp has faces) take turns, three rounds: each its chunk and the two beside it, by their
    // spheres (a chunk's half diagonal and a metre round it), the first time and every time.
    const maps = Array.from({ length: 12 }, (_, i) => mapOver(24 + 32 * i));
    for (let round = 0; round < 3; round++) {
      maps.forEach((map, i) => {
        const own = cast(mesh!, map);
        expect(own.length).toBe((i === 11 ? 2 : 3) * per);
        for (const x of own) expect(Math.abs(x - (24 + 32 * i))).toBeLessThan(24);
      });
      expect(pass(scene, mesh!, cam)).toBe(inView);
    }
    expect([v.pieces.reorders, columnsOf(mesh!).version]).toEqual([reorders, version]);
    // A map standing still over the same copies uploads them once; what is asked of a part of it leaves chunks out.
    const still = maps[3]!;
    cast(mesh!, still);
    const { mesh: small } = passCastersOf(mesh!)!;
    expect(small).not.toBe(mesh);
    const at = columnsOf(small).version;
    expect(cast(mesh!, still).length).toBe(3 * per);
    expect(columnsOf(small).version).toBe(at);
    expect(cast(mesh!, still, (sp) => sp.center.x > 128).length).toBe(per);
    // One that moved draws what it sees now; past the last chunk, nothing.
    still.position.x += 64;
    still.updateMatrixWorld(true);
    expect(cast(mesh!, still).every((x) => Math.abs(x - 184) < 24)).toBe(true);
    expect(cast(mesh!, mapOver(1000))).toEqual([]);
    // A chunk that goes is gone from the maps, a map that takes most of the copies draws the draw itself.
    v.remove(11, 0, 0);
    expect(cast(mesh!, still).length).toBe(2 * per);
    const wide = new THREE.OrthographicCamera(-400, 400, 400, -400, 1, 400);
    wide.position.set(192, 100, 8);
    wide.lookAt(192, 0, 8);
    wide.updateMatrixWorld(true);
    expect(cast(mesh!, wide).length).toBe(total - per);
    expect(passCastersOf(mesh!)!.mesh).toBe(mesh);
    v.dispose();
  });

  it("tell whether they can cast into a lamp's reach, asked every frame: as the lamp, their chunks and the world lie now", () => {
    const batches = new VoxelPieceBatches({ origin: new FloatingOrigin({ grid, rebaseDistanceM: 1e9 }), shadows: true, staticCasters: true });
    const kinds = ['edge', 'corner'].map((key) => ({ key, geometry: new THREE.BoxGeometry(0.5, 0.5, 0.5), material: new THREE.MeshStandardMaterial() }));
    /** A chunk of 4 m whose corner is at x (metres), with a piece of each of `of`. */
    const put = (id: object, x: number, ...of: number[]): void => {
      batches.set(id, [x / VOXEL_SIZE_M, 0, 0], 4, of.map((k) => ({ kind: kinds[k]!, n: 1, matrices: new Float32Array(new THREE.Matrix4().elements), data: new Float32Array(4) })));
      batches.flush();
    };
    const [a, b] = [{}, {}];
    put(a, 0, 0, 1);
    put(b, 80, 1);
    const [edge, corner] = kinds.map((k) => draws({ pieces: batches } as never).find((m) => m.userData[PIECE_SOURCE_KEY] === k.geometry)!);
    const lamp = new THREE.Sphere(new THREE.Vector3(2, 2, 2), 6);
    const second = new THREE.Sphere(new THREE.Vector3(82, 2, 2), 6);
    const near = (): string[][] => [lamp, second].map((l) => [...(castsNear(edge!, l) ? ['edge'] : []), ...(castsNear(corner!, l) ? ['corner'] : [])]);
    expect([near(), near()]).toEqual([[['edge', 'corner'], ['corner']], [['edge', 'corner'], ['corner']]]);
    lamp.center.x = 40;
    expect(near()).toEqual([[], ['corner']]);
    lamp.radius = 40;
    expect(near()).toEqual([['edge', 'corner'], ['corner']]);
    put(b, 160, 1);
    expect(near()).toEqual([['edge', 'corner'], []]);
    put(a, 80, 0);
    expect(near()).toEqual([['edge'], ['edge']]);
    // The world is placed anew: what was near the second is not any more.
    batches.root.position.x += 60;
    batches.root.updateMatrix();
    batches.root.updateMatrixWorld(true);
    expect(near()).toEqual([[], []]);
    batches.dispose();
  });

  it('of several pictures: what any of them sees comes first, whichever is drawn; one that leaves takes its chunks along', () => {
    const { v, table } = view();
    const d = derive(world(), table);
    for (let cx = 0; cx < 10; cx++) draw(v, d, cx);
    const scene = new THREE.Scene();
    scene.add(v.root);
    scene.updateMatrixWorld(true);
    const [mesh] = draws(v);
    const total = countOf(mesh!);
    // Two narrow views down −z, at chunks 2 and 3 (x 32 … 64 m) and at 7 and 8.
    const [here, there] = [viewAt(48), viewAt(128)];
    const around = (n: number, x: number): number => xs(mesh!, n).filter((at) => Math.abs(at - x) < 24).length;
    v.pieces.look([here, there]);
    // Asked before the first pass (the GPU culler does), or by either picture's: the same copies, those of both.
    const both = pass(scene, mesh!, here);
    expect(both).toBeLessThan(total);
    expect(pass(scene, mesh!, there)).toBe(both);
    expect([around(both, 48) > 0, around(both, 128) > 0]).toEqual([true, true]);
    // A camera nobody named (a probe's) is no picture: it draws everything, and the pictures' copies stay.
    expect(pass(scene, mesh!, here.clone())).toBe(total);
    expect(pass(scene, mesh!, there)).toBe(both);
    // The second leaves.
    v.pieces.look([here]);
    const one = pass(scene, mesh!, here);
    expect(one).toBeLessThan(both);
    expect([around(one, 48), around(one, 128)]).toEqual([around(both, 48), 0]);
    v.dispose();
  });

  /** A view of `chunks` chunks along x whose pieces are worth culling one by one (432 triangles each), and a culler for it. */
  function culledView(chunks: number): { v: VoxelChunkView; table: PieceTable; scene: THREE.Scene; holder: THREE.Group; occ: InstanceOcclusion } {
    const { v, table } = view(undefined, 6);
    const d = derive(world(3), table);
    for (let cx = 0; cx < chunks; cx++) draw(v, d, cx);
    const scene = new THREE.Scene();
    const holder = new THREE.Group();
    holder.add(v.root);
    scene.add(holder);
    scene.updateMatrixWorld(true);
    const occ = new InstanceOcclusion(wgslRenderer(), { drawing: 0, firstPass: () => true });
    occ.attach(scene);
    return { v, table, scene, holder, occ };
  }

  interface Pools {
    readonly matrices: THREE.BufferAttribute;
    readonly spheres: THREE.BufferAttribute;
    readonly slots: THREE.BufferAttribute;
    readonly visible: THREE.BufferAttribute;
  }
  const poolsOf = (occ: InstanceOcclusion): Pools => (occ as unknown as { pools: Pools }).pools;
  const handleOf = (m: THREE.Mesh): CulledCopies & { n: number; row: number } => m.userData[CULLED_COPIES_KEY] as CulledCopies & { n: number; row: number };
  /** The slots a culler is handed of `m`, in the view's order. */
  const handed = (occ: InstanceOcclusion, m: THREE.Mesh): number[] => Array.from((poolsOf(occ).slots.array as Uint32Array).subarray(handleOf(m).base, handleOf(m).base + handleOf(m).n));

  it("the view's copies go to the GPU culler: adopted at their first draw, listed with their spheres while shown, read through its list in the vertex stage", () => {
    const { v, scene, holder, occ } = culledView(10);
    const cam = viewAt(48);
    const meshes = draws(v);
    expect(meshes.length).toBe(2);
    // Before any pass nothing is adopted; the first pass adopts each draw (its build then reads copies by list).
    expect(meshes.every((m) => m.userData[CULLED_COPIES_KEY] === undefined)).toBe(true);
    for (const m of meshes) for (let k = 0; k < 2; k++) pass(scene, m, cam);
    for (const m of meshes) expect(m.geometry.getAttribute(CULLED_COPIES_ATTRIBUTE)).toBeDefined();
    // Below the scene's drawables (in a group in a group), yet listed: the copies the view sees, by their slots.
    occ.update([], cam);
    expect(occ.diagnostics().draws).toBe(2);
    const placed = new THREE.Matrix4();
    const at = new THREE.Vector3();
    for (const m of meshes) {
      const c = handleOf(m);
      expect(c.n, 'the copies in view').toBe(xs(m, countOf(m)).filter((x) => x > 16 && x < 80).length);
      expect(c.row).toBeGreaterThanOrEqual(0);
      const pool = c.matrices.array as Float32Array;
      const spheres = poolsOf(occ).spheres.array as Float32Array;
      const own = columnsOf(m).array as Float32Array;
      const slots = handed(occ, m);
      expect(new Set(slots).size).toBe(c.n);
      for (const i of slots) {
        // The copy as a pass without the culler reads it, its data riding in its fourth row (wetness 3 of 7 on the wall,
        // and the wall's material: the pieces' tint reads its colour from the surface's table by it).
        expect(Array.from(pool.subarray((c.base + i) * INSTANCE_MATRIX_FLOATS, (c.base + i + 1) * INSTANCE_MATRIX_FLOATS))).toEqual(Array.from(own.subarray(i * INSTANCE_MATRIX_FLOATS, (i + 1) * INSTANCE_MATRIX_FLOATS)));
        expect(pieceCellOfRider(dataAt(m, i)[2]!).wet).toBeCloseTo(3 / WETNESS_MAX, 6);
        expect(pieceCellOfRider(dataAt(m, i)[2]!).material).toBe(STONE);
        // Its sphere in the world holds the copy's place, and the copy lies in the chunks the view sees (x 16 … 80 m).
        at.setFromMatrixPosition(placed.multiplyMatrices(m.matrixWorld, matrixAt(m, i, new THREE.Matrix4())));
        const o = (c.base + i) * 4;
        expect(Math.hypot(spheres[o]! - at.x, spheres[o + 1]! - at.y, spheres[o + 2]! - at.z)).toBeLessThanOrEqual(spheres[o + 3]! + 1e-4);
        expect(spheres[o + 3]).toBeGreaterThan(0.2);
        expect(at.x > 16 && at.x < 80).toBe(true);
      }
    }
    // The group hidden: not listed (drawn by no pass); shown again: listed again.
    holder.visible = false;
    occ.update([], cam);
    expect(occ.diagnostics().draws).toBe(0);
    holder.visible = true;
    occ.update([], cam);
    expect(occ.diagnostics().draws).toBe(2);
    // The culled build's vertex stage reads the matrix and the riders through the culler's list.
    const lit = litScene();
    const m0 = meshes[0]!;
    lit.add(m0);
    const culled = wgslOf(wgslRenderer(), lit, m0);
    occ.clear();
    expect(m0.geometry.getAttribute(CULLED_COPIES_ATTRIBUTE)).toBeUndefined();
    const whole = wgslOf(wgslRenderer(), lit, m0);
    expect(culled).toMatch(/instanceIndex|instance_index/);
    expect(culled.length).toBeGreaterThan(whole.length);
    expect((culled.match(/var<storage/g) ?? []).length).toBeGreaterThan((whole.match(/var<storage/g) ?? []).length);
    v.dispose();
  });

  it('in one asking of the culler the view is looked at once for all the kinds, and spheres follow the group when what it hangs in moves', () => {
    const { v, scene, holder, occ } = culledView(10);
    const cam = viewAt(48);
    const meshes = draws(v);
    for (const m of meshes) pass(scene, m, cam);
    occ.update([], cam);
    const cull = vi.spyOn(v.pieces as unknown as { cull(): void }, 'cull');
    occ.update([], cam);
    expect(cull).toHaveBeenCalledTimes(1);
    const at = (): number[] => meshes.map((m) => (poolsOf(occ).spheres.array as Float32Array)[(handleOf(m).base + handed(occ, m)[0]!) * 4 + 1]!);
    const was = at();
    holder.position.y += 0.25;
    scene.updateMatrixWorld(true);
    occ.update([], cam);
    at().forEach((y, i) => expect(y).toBeCloseTo(was[i]! + 0.25, 4));
    // Asked outside of a frame's asking it is looked at anew each time.
    cull.mockClear();
    for (const m of meshes) (m.userData[CULLABLE_COPIES_KEY] as CullableCopies).viewDraw();
    expect(cull).toHaveBeenCalledTimes(meshes.length);
    occ.clear();
    v.dispose();
  });

  it('under the culler a turning view writes the list of what it sees alone, and a chunk that changes its own copies alone', () => {
    const { v, table, scene, occ } = culledView(10);
    const cam = viewAt(48);
    const meshes = draws(v);
    for (const m of meshes) pass(scene, m, cam);
    occ.update([], cam);
    const at = (): number[] => [poolsOf(occ).matrices.version, poolsOf(occ).spheres.version, ...meshes.map((m) => columnsOf(m).version)];
    const still = at();
    const listed = poolsOf(occ).slots.version;
    const { reorders } = v.pieces;
    // From chunks 1 … 4 to chunks 5 … 8.
    look(cam, 112);
    occ.update([], cam);
    expect(v.pieces.reorders).toBe(reorders + 1);
    expect(at()).toEqual(still);
    expect(poolsOf(occ).slots.version).toBeGreaterThan(listed);
    for (const m of meshes) {
      const x = xs(m, countOf(m));
      const seen = handed(occ, m).map((slot) => x[slot]!);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((e) => e > 80 && e < 144)).toBe(true);
    }
    // Chunk 1 dressed anew: its copies' slots are written, to the pools and to the columns, and the culler forgets what it saw there.
    const { matrices, visible } = poolsOf(occ);
    matrices.clearUpdateRanges();
    visible.clearUpdateRanges();
    for (const m of meshes) columnsOf(m).clearUpdateRanges();
    const per = v.piecesOf(1, 0, 0);
    draw(v, derive(world(5), table), 1);
    occ.update([], cam);
    const written = (b: { updateRanges: readonly { count: number }[] }): number => b.updateRanges.reduce((n, r) => n + r.count, 0);
    expect(written(matrices)).toBe(per * INSTANCE_MATRIX_FLOATS);
    expect(written(visible)).toBe(per);
    for (const m of meshes) pass(scene, m, cam);
    expect(meshes.reduce((n, m) => n + written(columnsOf(m)), 0)).toBe(per * INSTANCE_MATRIX_FLOATS);
    // A chunk that goes leaves copies of no size, which no list names.
    v.remove(7, 0, 0);
    occ.update([], cam);
    for (const m of meshes) {
      const c = handleOf(m);
      for (const slot of handed(occ, m)) expect((c.matrices.array as Float32Array)[(c.base + slot) * INSTANCE_MATRIX_FLOATS + 12]).not.toBe(0);
      expect(xs(m, countOf(m)).filter((x) => x > 112 && x < 128)).toEqual([]);
    }
    occ.clear();
    v.dispose();
  });

  it('a draw the culler has no room for is drawn as without it: the copies in view first', () => {
    const { v, scene, occ } = culledView(10);
    vi.spyOn((occ as unknown as { room: { take(): boolean } }).room, 'take').mockReturnValue(false);
    const cam = viewAt(48);
    const [mesh] = draws(v);
    pass(scene, mesh!, cam);
    expect(mesh!.geometry.getAttribute(CULLED_COPIES_ATTRIBUTE)).toBeDefined();
    occ.update([], cam);
    expect(mesh!.geometry.getAttribute(CULLED_COPIES_ATTRIBUTE)).toBeUndefined();
    const total = v.pieces.instances;
    const inView = pass(scene, mesh!, cam);
    expect(inView).toBeLessThan(total / 2);
    expect(xs(mesh!, inView).every((x) => x > 16 && x < 80)).toBe(true);
    // It is not taken again.
    occ.update([], cam);
    expect(pass(scene, mesh!, cam)).toBe(inView);
    expect(mesh!.geometry.getAttribute(CULLED_COPIES_ATTRIBUTE)).toBeUndefined();
    occ.clear();
    v.dispose();
  });

  it("pieces wear their dressing cell's wetness; a wetness paint (shader data only) rewrites it, no mesh built", () => {
    const { v, table } = view();
    const dry = derive(world(0), table);
    draw(v, dry, 0);
    const wetOf = (): number[] => draws(v).flatMap((m) => Array.from({ length: countOf(m) }, (_, i) => pieceCellOfRider(dataAt(m, i)[2]!).wet));
    expect(wetOf().every((w) => w === 0)).toBe(true);
    const builds = v.meshBuilds;
    // The wall soaked to level 5: only the shader data comes (as a paint's batch does).
    const soaked = derive(world(5), table);
    const j = joinSectionsForDraw(grid.edge, grid.edge, [soaked], v.cells);
    v.setShader(0, 0, 0, j.solid);
    expect(v.meshBuilds).toBe(builds);
    const wet = wetOf();
    expect(wet.length).toBeGreaterThan(5);
    for (const w of wet) expect(w).toBeCloseTo(5 / WETNESS_MAX, 6);
    v.dispose();
  });
});

describe('a piece draw that goes', () => {
  it('frees its own buffers and none of the kit mesh\'s, and still has its shape for a program being built for it', () => {
    const source = new THREE.BoxGeometry();
    const draw = new PieceDraw(source, new THREE.MeshBasicMaterial(), 2, { viewCount: () => null });
    const { geometry } = draw.mesh;
    const has = (): string[] => [...Object.keys(geometry.attributes), ...(geometry.index === null ? [] : ['index'])];
    const before = has();
    let freed: string[] = [];
    geometry.addEventListener('dispose', () => void (freed = has()));
    draw.dispose();
    const own = before.filter((name) => name !== 'index' && source.getAttribute(name) === undefined);
    expect(own.length).toBeGreaterThan(0);
    expect(freed).toEqual(own);
    expect(has()).toEqual(before);
  });
});
