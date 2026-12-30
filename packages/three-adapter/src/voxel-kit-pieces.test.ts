/**
 * Kit pieces in the voxel chunk view, from the real derive with a real piece
 * table and a real GLB parsed by the engine's loader port: one instanced
 * mesh a (slot mesh, mirror), each instance at its cell, turned by its case
 * transform (+x to +z a quarter turn) and mirrored by a mirrored copy of
 * the mesh, never by its matrix; the kit found from the
 * cell's material in the shader data; a chunk drawn before its kit's GLB has
 * loaded builds those pieces when it arrives; a kit swap draws the chunks
 * derived again with the new kit's meshes while the others keep theirs; no
 * piece where no kit binds the material; a slot mesh turned by its rotation;
 * every piece kind jittered into the solid by its kit's jitter.
 */
import * as THREE from 'three';
import { glbBytes } from '@thirdlight/shared';
import { describe, expect, it } from 'vitest';
import {
  buildApron,
  chunkGrid,
  createWorldStore,
  applyCubeRotation,
  CONSTRUCTION_TILE_METRES,
  CUBE_ROTATION_X90,
  cubeRotationIndex,
  deriveWithApron,
  PIECE_STAGGER,
  PIECE_STAGGER_FRAMES,
  pieceStagger,
  FloatingOrigin,
  INSTANCE_BYTES,
  jobRadius,
  joinSectionsForDraw,
  MATERIAL_BITS,
  PIECE_VARIANT_MIRROR,
  SHADER_BORDER_CELLS,
  SHADER_READ_DEPTH_CELLS,
  shaderGridSide,
  VOXEL_ROLE,
  VOXEL_SIZE_M,
  WETNESS_MAX,
  WORLD_RULES,
  worldPieceTable,
  type DerivedData,
  type PaletteStore,
  type PieceTable,
} from '@thirdlight/voxel';
import { createGltfLoaderPort } from './gltf-loader';
import { buildGlb } from './test-glb';
import { pieceCopyData as copyDataAt, pieceCopyMatrix as copyMatrixAt, pieceDrawCopies as copiesOf } from './voxel-piece-draw';
import { VoxelChunkView, voxelStandInLook } from './voxel-chunk-view';
import { PIECE_SOURCE_KEY } from './voxel-piece-batches';
import { pieceMatrix } from './voxel-piece-placement';
import { VoxelKitMeshes, voxelKitDebugTexture, KIT_DEBUG_TEXTURE_SIDE, type VoxelKitDraw, type VoxelKitRecordLike } from './voxel-kit-pieces';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { createVoxelSurface } from './voxel-surface';
import { VOXEL_CRACK_ATTRIBUTE } from './voxel-surface-damage';
import { CRACK_TEXELS, crackTexelsFromPixels, engineCrackTexels } from './voxel-crack-texture';
import { VoxelWorldDraws } from './voxel-world-draws';
import { TRIM_DEBUG_TEXTURE_SCALE, trimDebugTexture } from './voxel-trim-debug-texture';
import { DRAFT_TRIM_LAYOUT, kitTrimLayout, type TrimLayout } from '@thirdlight/project-model';

const grid = chunkGrid(32);
const R = jobRadius(WORLD_RULES);
const STONE = 3;
const TIMBER = 4;

/** Flat ground, a stone wall 12 long and 8 high on it, a timber wall one cell in front of its top half. */
function world(): PaletteStore {
  const s = createWorldStore(grid);
  const set = (x: number, y: number, z: number, material: number, role: number): void => s.setVoxel(x, y, z, { material, role, shape: 15, wetness: 0 });
  for (let x = 2; x < 30; x++) for (let z = 2; z < 30; z++) for (let y = 0; y < 4; y++) set(x, y, z, 1, VOXEL_ROLE.terrain);
  for (let x = 8; x < 20; x++) for (let y = 4; y < 12; y++) set(x, y, 16, STONE, VOXEL_ROLE.wall);
  for (let x = 8; x < 20; x++) for (let y = 8; y < 12; y++) set(x, y, 18, TIMBER, VOXEL_ROLE.wall);
  return s;
}

function renderer(): VoxelGridRenderer {
  return { backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: () => undefined }, initTexture: () => undefined, copyTextureToTexture: () => undefined };
}

function view2(kits: VoxelChunkView['kits']): VoxelChunkView {
  return view(kits);
}

function view(kits: VoxelChunkView['kits']): VoxelChunkView {
  const surface = createVoxelSurface({ cellMetres: VOXEL_SIZE_M, side: shaderGridSide(grid.edge), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS }, { look: voxelStandInLook, blendMetres: 0.25 });
  return new VoxelChunkView({ grid, origin: new FloatingOrigin({ grid, rebaseDistanceM: 512, origin: { x: 0, y: 0, z: 0 } }), surface, renderer: renderer(), kits });
}

const derive = (s: PaletteStore, table: PieceTable, level = 0): DerivedData => deriveWithApron(grid, WORLD_RULES, buildApron(s, 0, 0, 0, R), (out) => s.exportChunk(0, 0, 0, out), undefined, level, { table, chunk: [0, 0, 0] });

/** Draws chunk 0,0,0 from its derive, its shader grid written into the view's cells as a join does. */
function draw(v: VoxelChunkView, d: DerivedData, level = 0): void {
  const j = joinSectionsForDraw(grid.edge, grid.edge, [d], v.cells);
  v.set(0, 0, 0, { ground: j.ground, base: j.base, instances: j.instances, solid: j.solid }, level);
}

const pieceMeshes = (v: VoxelChunkView): THREE.Mesh[] => v.root.children.flatMap((g) => g.children.filter((c): c is THREE.Mesh => c.userData['voxelKitPiece'] === true));
/** The piece mesh a draw draws (its own geometry shares that one's attributes). */
const sourceOf = (m: THREE.Mesh): THREE.BufferGeometry => m.userData[PIECE_SOURCE_KEY] as THREE.BufferGeometry;

/** A stone kit: a coping in the wall's top-edge slot (its own GLB), every other slot empty. */
function stoneKit(digest: string, assetId = 'coping'): VoxelKitRecordLike {
  return { voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-top': { meshes: [{ mesh: { assetId, digest } }] } } };
}

const SEED = 0;

const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

describe('kit pieces in the chunk view', () => {
  it('draws one instanced mesh a kit piece, each instance at its cell turned by its case, after the GLB arrives; nothing where no kit binds the material or a slot is empty', async () => {
    const s = world();
    const kits = [stoneKit(DIGEST_A)];
    const table = worldPieceTable(kits, SEED);
    const meshes = new VoxelKitMeshes();
    const v = view(meshes.set(table, kits));
    const d = derive(s, table);
    // Before the GLB is read: the stone coping waits; the timber wall has no kit, so the derive lists no piece on it.
    draw(v, d);
    const kitInstances: Array<{ cell: [number, number, number]; turns: number; mirror: boolean; material: number; piece: number }> = [];
    for (let k = 0; k < d.instances.count; k++) {
      const o = k * INSTANCE_BYTES;
      const b = d.instances.data;
      const piece = b[o + 4]! | (b[o + 5]! << 8);
      const cell: [number, number, number] = [b[o]!, b[o + 1]!, b[o + 2]!];
      kitInstances.push({ cell, turns: b[o + 3]! & 3, mirror: ((b[o + 6]! | (b[o + 7]! << 8)) & PIECE_VARIANT_MIRROR) !== 0, material: s.voxelAt(cell[0], cell[1], cell[2], { material: 0, role: 0, shape: 0, wetness: 0 }).material, piece });
    }
    const stone = kitInstances.filter((i) => i.material === STONE);
    const timber = kitInstances.filter((i) => i.material === TIMBER);
    expect(stone.length).toBeGreaterThan(5);
    expect(timber).toEqual([]);
    expect(kitInstances.length).toBe(stone.length);
    const about = v.kits!.describe.bind(v.kits);
    // Only the filled slot draws: the stone wall's other edges and corners (empty slots) list nothing.
    expect(new Set(stone.map((i) => about(i.material, i.piece)?.caseId))).toEqual(new Set(['edge-out-top']));
    expect(about(TIMBER, 0)).toBeNull();
    expect(v.instances).toBe(0);
    // The GLB arrives (read through the host's bytes, parsed by the loader port): the waiting pieces are built.
    const glb = buildGlb({ clip: false });
    const read: string[] = [];
    const loaded = await meshes.load(kits, async (ref) => (read.push(ref.assetId), { bytes: glb, version: 1 }), createGltfLoaderPort());
    expect(loaded).toEqual({ loaded: 1, failed: [] });
    expect(read).toEqual(['coping']);
    expect(v.instances).toBe(kitInstances.length);
    const all = pieceMeshes(v);
    // One draw a (kit piece, variant, mirror, detail): the instances of each mesh share those.
    const coping = all.filter((m) => m.geometry.getAttribute('position').count === 3);
    expect(coping.reduce((n, m) => n + copiesOf(m), 0)).toBe(stone.length);
    expect(all.length).toBe(v.pieceDraws);
    const keys = new Set(kitInstances.map((i) => `${i.piece}:${i.mirror}`));
    expect(all.filter((m) => m.userData['voxelKitPiece'] === true).length).toBe(keys.size);
    // Each coping instance sits at its cell's centre, its +x turned onto the run: a quarter turn takes +x to +z.
    const m4 = new THREE.Matrix4();
    const x = new THREE.Vector3();
    const atCells = new Set(stone.map((i) => i.cell.join(',')));
    for (const mesh of coping) {
      for (let k = 0; k < copiesOf(mesh); k++) {
        copyMatrixAt(mesh, k, m4);
        const p = new THREE.Vector3().setFromMatrixPosition(m4);
        const cell = [p.x, p.y, p.z].map((c) => c / VOXEL_SIZE_M - 0.5);
        expect(atCells.has(cell.map((c) => Math.round(c)).join(','))).toBe(true);
        expect(m4.determinant()).toBeCloseTo(1, 6);
        // A wall's top cell owns two copings (its front and back top edges): the instance is one of its cell's turns.
        x.set(1, 0, 0).transformDirection(m4);
        const turns = stone.filter((i) => i.cell.join(',') === cell.map((c) => Math.round(c)).join(',')).map((i) => [[1, 0], [0, 1], [-1, 0], [0, -1]][i.turns]!.join(','));
        expect(turns).toContain([Math.round(x.x), Math.round(x.z)].join(','));
      }
    }
    // The wall runs along x: its top-edge pieces are unturned (its +z edge) or half turned (its −z edge), but for the
    // top edges of its two end faces (a quarter turn each way).
    expect(stone.filter((i) => i.turns % 2 === 1).map((i) => `${i.cell.join(',')}|${i.turns}`).sort()).toEqual(['19,11,16|3', '8,11,16|1']);
    // A level-1 node of the same cells draws no piece: from level 1 out the edges are plain voxel faces.
    const before = [v.instances, v.pieceDraws];
    draw(v, derive(s, table, 1), 1);
    expect([v.instances, v.pieceDraws]).toEqual(before);
    // Removing the chunk and node frees every instanced mesh and its count.
    v.remove(0, 0, 0);
    v.remove(0, 0, 0, 1);
    expect([v.instances, v.pieceDraws]).toEqual([0, 0]);
    v.dispose();
    meshes.dispose();
  });

  it("never draws a piece's collision or occluder nodes (`_COL`, `_OCC`): only the render mesh under the node the kit names", async () => {
    // One render triangle under `Coping`, a two-triangle hull under its `Coping_COL` child and an `_OCC` stand-in beside.
    const tri = [0, 0, 0, 0.2, 0, 0, 0, 0.2, 0];
    const quad = [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0];
    const bin = new Float32Array([...tri, ...quad, ...quad]);
    const view = (k: number, n: number): Record<string, unknown> => ({ buffer: 0, byteOffset: k * 4, byteLength: n * 4 });
    const acc = (v: number, count: number): Record<string, unknown> => ({ bufferView: v, componentType: 5126, count, type: 'VEC3', min: [-0.5, -0.5, 0], max: [0.5, 0.5, 0] });
    const json = {
      asset: { version: '2.0' },
      scene: 0,
      scenes: [{ nodes: [0, 2] }],
      nodes: [{ name: 'Coping', mesh: 0, children: [1] }, { name: 'Coping_COL', mesh: 1 }, { name: 'Coping_OCC', mesh: 2 }],
      meshes: [0, 1, 2].map((a) => ({ primitives: [{ attributes: { POSITION: a } }] })),
      accessors: [acc(0, 3), acc(1, 6), acc(2, 6)],
      bufferViews: [view(0, 9), view(9, 18), view(27, 18)],
      buffers: [{ byteLength: bin.byteLength }],
    };
    const glb = glbBytes(JSON.stringify(json), new Uint8Array(bin.buffer));
    for (const node of ['Coping', undefined]) {
      const kits: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-top': { meshes: [{ mesh: { assetId: 'coping', digest: DIGEST_A, ...(node !== undefined ? { node } : {}) } }] } } }];
      const table = worldPieceTable(kits, SEED);
      const meshes = new VoxelKitMeshes();
      const v = view2(meshes.set(table, kits));
      expect(await meshes.load(kits, async () => ({ bytes: glb, version: 1 }), createGltfLoaderPort())).toEqual({ loaded: 1, failed: [] });
      draw(v, derive(world(), table));
      // The render triangle draws (3 vertices); with the hull it would be 9, with the stand-in too 15.
      const counts = pieceMeshes(v).map((m) => m.geometry.getAttribute('position').count);
      expect(counts.filter((c) => c === 3).length, `node ${node}`).toBeGreaterThan(0);
      expect(counts.filter((c) => c === 9 || c === 15), `node ${node}`).toEqual([]);
      v.dispose();
      meshes.dispose();
    }
  });

  it("reports the draws' GPU bytes for the stream budget again when the pieces that waited for kit meshes are built, with the kit meshes' own bytes", async () => {
    const kits = [stoneKit(DIGEST_A)];
    const table = worldPieceTable(kits, SEED);
    const meshes = new VoxelKitMeshes();
    const reports: Array<{ bytes: number[]; kits: number }> = [];
    const scene = new THREE.Scene();
    const draws = new VoxelWorldDraws({ scene: () => scene, renderer: () => renderer(), report: (_w, bytes, _coarse, k) => void reports.push({ bytes, kits: k }), kits: meshes.set(table, kits) });
    const cells = new Uint16Array(shaderGridSide(grid.edge) ** 3);
    const d = derive(world(), table);
    const j = joinSectionsForDraw(grid.edge, grid.edge, [d], cells);
    draws.receive({ world: 'w', edge: grid.edge, chunks: [{ kind: 'draw', cx: 0, cy: 0, cz: 0, ground: j.ground, base: j.base, instances: j.instances, solid: j.solid, cells }], swaps: [], sentAt: 0, joinMs: 0 });
    expect(reports).toHaveLength(1);
    const before = reports[0]!;
    // The stone copings wait for their GLB: none of their instances is counted yet.
    const s = world();
    const copings = Array.from({ length: d.instances.count }, (_, k) => k * INSTANCE_BYTES).filter((o) => s.voxelAt(d.instances.data[o]!, d.instances.data[o + 1]!, d.instances.data[o + 2]!, { material: 0, role: 0, shape: 0, wetness: 0 }).material === STONE).length;
    expect(copings).toBeGreaterThan(5);
    await meshes.load(kits, async () => ({ bytes: buildGlb({ clip: false }), version: 1 }), createGltfLoaderPort());
    const after = reports.at(-1)!;
    expect(reports.length).toBeGreaterThan(1);
    expect([after.bytes[0], after.bytes[1], after.bytes[2]]).toEqual([0, 0, 0]);
    // A matrix and a data quad an instance (80 B) more for every coping built now; the kit meshes' bytes as the set holds them.
    expect(after.bytes[3]! - before.bytes[3]!).toBe(copings * 80);
    const b = meshes.bytes();
    expect(after.kits).toBe(b.meshes + b.textures);
    expect(after.kits).toBeGreaterThan(before.kits);
    draws.dispose();
    meshes.dispose();
  });

  it('a kit swap: chunks derived again draw the new kit\'s meshes, others keep the meshes they were built with; a mirrored case draws a mirrored mesh', async () => {
    const s = world();
    const meshes = new VoxelKitMeshes();
    const port = createGltfLoaderPort();
    const glbA = buildGlb({ clip: false });
    const kitsA = [stoneKit(DIGEST_A, 'coping-a')];
    const kitsB = [stoneKit(DIGEST_B, 'coping-b')];
    await meshes.load([...kitsA, ...kitsB], async () => ({ bytes: glbA, version: 1 }), port);
    const tA = worldPieceTable(kitsA, SEED);
    const tB = worldPieceTable(kitsB, SEED);
    const v = view(meshes.set(tA, kitsA));
    draw(v, derive(s, tA));
    const geomA = meshes.mesh({ assetId: 'coping-a', digest: DIGEST_A }, false) as THREE.BufferGeometry;
    const geomB = meshes.mesh({ assetId: 'coping-b', digest: DIGEST_B }, false) as THREE.BufferGeometry;
    expect(geomA).not.toBe(geomB);
    const uses = (g: THREE.BufferGeometry): number => pieceMeshes(v).filter((m) => sourceOf(m) === g).length;
    expect(uses(geomA)).toBeGreaterThan(0);
    v.setKits(meshes.set(tB, kitsB));
    // Not derived again yet: still kit A's coping (its geometry alive), never a mix inside one chunk.
    expect(uses(geomA)).toBeGreaterThan(0);
    expect(uses(geomB)).toBe(0);
    expect(geomA.getAttribute('position').array.length).toBeGreaterThan(0);
    // The streamer derives the chunk again with the new table: the new kit's meshes, the old ones gone from it.
    draw(v, derive(s, tB));
    expect(uses(geomA)).toBe(0);
    expect(uses(geomB)).toBeGreaterThan(0);
    // A mirrored copy is the mesh with x negated and its triangles turned (fronts stay fronts).
    const m = meshes.mesh({ assetId: 'coping-b', digest: DIGEST_B }, true) as THREE.BufferGeometry;
    const p = geomB.getAttribute('position');
    const q = m.getAttribute('position');
    for (let i = 0; i < p.count; i++) expect([q.getX(i), q.getY(i), q.getZ(i)]).toEqual([-p.getX(i) + 0, p.getY(i), p.getZ(i)]);
    const tri = (g: THREE.BufferGeometry): THREE.Vector3 => {
      const a = g.getAttribute('position');
      const ix = g.index!;
      const [v0, v1, v2] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(a, ix.getX(k)));
      return new THREE.Vector3().subVectors(v1!, v0!).cross(new THREE.Vector3().subVectors(v2!, v0!)).normalize();
    };
    const n0 = tri(geomB);
    const n1 = tri(m);
    expect([n1.x, n1.y, n1.z].map((c) => Math.round(c) + 0)).toEqual([-Math.round(n0.x) + 0, Math.round(n0.y) + 0, Math.round(n0.z) + 0]);
    v.dispose();
    meshes.dispose();
  });

  it('draws a slot mesh marked mirror as its mirrored copy (x negated, winding turned, tangent handedness flipped), one draw key more; a mirrored case cancels it', () => {
    const ref = { assetId: 'carving', digest: DIGEST_A };
    const kits: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-vertical': { meshes: [{ mesh: ref, mirror: true }] } } }];
    const plainKits: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-vertical': { meshes: [{ mesh: ref }] } } }];
    const meshes = new VoxelKitMeshes();
    const box = new THREE.BoxGeometry(0.4, 0.5, 0.2).translate(0.15, 0, 0.1);
    box.computeTangents();
    meshes.add(ref, box);
    const set = meshes.set(worldPieceTable(kits, SEED), kits);
    const plain = meshes.set(worldPieceTable(plainKits, SEED), plainKits);
    const piece = [...Array(8).keys()].find((k) => set.describe(STONE, k)?.caseId === 'edge-out-vertical')!;
    const own = set.resolve(STONE, piece, 0) as VoxelKitDraw;
    const base = plain.resolve(STONE, piece, 0) as VoxelKitDraw;
    expect(own.mirror).toBe(true);
    expect(base.mirror).toBe(false);
    expect(own.key).not.toBe(base.key);
    const g = own.geometry;
    const p = box.getAttribute('position');
    const q = g.getAttribute('position');
    for (let i = 0; i < p.count; i++) expect([q.getX(i), q.getY(i), q.getZ(i)]).toEqual([-p.getX(i) + 0, p.getY(i), p.getZ(i)]);
    // Winding: every triangle's geometric normal is the mirrored one of the source's (fronts stay fronts).
    const face = (geo: THREE.BufferGeometry, t: number): THREE.Vector3 => {
      const a = geo.getAttribute('position');
      const [v0, v1, v2] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(a, geo.index!.getX(3 * t + k)));
      return new THREE.Vector3().subVectors(v1!, v0!).cross(new THREE.Vector3().subVectors(v2!, v0!)).normalize();
    };
    for (let t = 0; t < box.index!.count / 3; t++) {
      const a = face(box, t);
      const b = face(g, t);
      expect([b.x, b.y, b.z].map((c) => Math.round(c) + 0)).toEqual([-Math.round(a.x) + 0, Math.round(a.y) + 0, Math.round(a.z) + 0]);
    }
    // Normals mirror with it; a tangent's handedness (w) flips, so a normal map's bumps keep their side.
    const nA = box.getAttribute('normal');
    const nB = g.getAttribute('normal');
    const tA = box.getAttribute('tangent');
    const tB = g.getAttribute('tangent');
    for (let i = 0; i < nA.count; i++) {
      expect(nB.getX(i)).toBeCloseTo(-nA.getX(i), 6);
      expect(tB.getW(i)).toBe(-tA.getW(i));
    }
    // The case's own mirror (a verge's second side) and the mesh's cancel: the authored mesh as it is.
    expect((set.resolve(STONE, piece, PIECE_VARIANT_MIRROR) as VoxelKitDraw).geometry).toBe(box);
    expect((plain.resolve(STONE, piece, PIECE_VARIANT_MIRROR) as VoxelKitDraw).geometry).toBe(g);
    // A kit declaring its own sheet layout: its pieces take world-anchored U at that sheet's density.
    const sheetKits: VoxelKitRecordLike[] = [{ ...plainKits[0]!, sheetLayout: { size: 1024, pxPerMetre: 512, regions: [{ id: 'S12', kind: 'strip', metres: 0.125, y: [64, 128] }] } }];
    const sheet = meshes.set(worldPieceTable(sheetKits, SEED), sheetKits).resolve(STONE, piece, 0) as VoxelKitDraw;
    expect(sheet.uPerMetre).toBe(0.5);
    expect(base.uPerMetre).toBeUndefined();
    meshes.dispose();
  });

  it('counts the bytes of what it holds again once it holds more or lets go of something, and only then', () => {
    const arrays = (g: THREE.BufferGeometry): number => Object.values(g.attributes).reduce((n, x) => n + (x as THREE.BufferAttribute).array.byteLength, g.index?.array.byteLength ?? 0);
    const meshes = new VoxelKitMeshes({ debug: true });
    const ref = { assetId: 'jamb', digest: DIGEST_A };
    let held = 0;
    // Asked for with every batch of a world's draws: what it counted last stands until then.
    const holds = (more: number): void => {
      held += more;
      const b = meshes.bytes();
      expect(b.meshes).toBe(held);
      expect(meshes.bytes()).toBe(b);
      expect(meshes.gpuBytes()).toBe(b.meshes + b.textures);
    };
    holds(0);
    const box = new THREE.BoxGeometry(1, 1, 1);
    meshes.add(ref, box);
    holds(arrays(box));
    holds(arrays(meshes.mesh(ref, true) as THREE.BufferGeometry));
    meshes.mesh(ref, true);
    holds(0);
    holds(arrays(meshes.trimGeometry(box, DRAFT_TRIM_LAYOUT)));
    holds(arrays(meshes.flushGeometry(box, 0, 1)));
    const { textures } = meshes.bytes();
    meshes.material('stone', DRAFT_TRIM_LAYOUT);
    holds(0);
    expect(meshes.bytes().textures).toBeGreaterThan(textures);
    // Another mesh in its place: it and its mirrored copy go.
    const mirrored = arrays(meshes.mesh(ref, true) as THREE.BufferGeometry);
    const ball = new THREE.SphereGeometry(1, 8, 6);
    meshes.add(ref, ball);
    holds(arrays(ball) - arrays(box) - mirrored);
    meshes.dispose();
    expect(meshes.bytes().meshes).toBe(0);
  });

  it('draws the pieces beside an opening cut flush at its faces (nothing in the doorway), a dug hole\'s pieces whole', () => {
    // A stone wall with a door three cells high at x 13; its vertical edges dressed by a box sticking 0.2 m past both faces.
    const build = (role: number): { inDoor: number; cut: number } => {
      const s = createWorldStore(grid);
      const set = (x: number, y: number, z: number, material: number, r: number): void => s.setVoxel(x, y, z, { material, role: r, shape: material === 0 ? 0 : 15, wetness: 0 });
      for (let x = 2; x < 30; x++) for (let z = 2; z < 30; z++) for (let y = 0; y < 4; y++) set(x, y, z, 1, VOXEL_ROLE.terrain);
      for (let x = 8; x < 20; x++) for (let y = 4; y < 12; y++) set(x, y, 16, STONE, VOXEL_ROLE.wall);
      for (let y = 4; y < 7; y++) set(13, y, 16, role === VOXEL_ROLE.air ? 0 : STONE, role);
      const ref = { assetId: 'jamb', digest: DIGEST_A };
      const kits: VoxelKitRecordLike[] = [{ voxelKitId: 'stone', materials: [STONE], slots: { 'edge-out-vertical': { meshes: [{ mesh: ref }] } } }];
      const table = worldPieceTable(kits, SEED);
      const meshes = new VoxelKitMeshes();
      meshes.add(ref, new THREE.BoxGeometry(0.4, 0.5, 0.4).translate(0.25, 0, 0.25));
      const v = view(meshes.set(table, kits));
      draw(v, derive(s, table));
      v.root.updateMatrixWorld(true);
      // The door cell's box in metres, a hair inside its faces.
      const lo = [13 * VOXEL_SIZE_M + 1e-4, 4 * VOXEL_SIZE_M + 1e-4, 16 * VOXEL_SIZE_M + 1e-4];
      const hi = [14 * VOXEL_SIZE_M - 1e-4, 7 * VOXEL_SIZE_M - 1e-4, 17 * VOXEL_SIZE_M - 1e-4];
      let inDoor = 0;
      const m = new THREE.Matrix4();
      const p = new THREE.Vector3();
      for (const mesh of pieceMeshes(v)) {
        const pos = mesh.geometry.getAttribute('position');
        for (let i = 0; i < copiesOf(mesh); i++) {
          copyMatrixAt(mesh, i, m);
          m.premultiply(mesh.matrixWorld);
          for (let k = 0; k < pos.count; k++) {
            p.fromBufferAttribute(pos, k).applyMatrix4(m);
            if ([0, 1, 2].every((a) => p.getComponent(a) > lo[a]! && p.getComponent(a) < hi[a]!)) inDoor++;
          }
        }
      }
      return { inDoor, cut: meshes.bytes().meshes };
    };
    const open = build(VOXEL_ROLE.opening);
    const hole = build(VOXEL_ROLE.air);
    expect(open.inDoor).toBe(0);
    // The same pieces round a dug hole stick into it (and no cut copy is made).
    expect(hole.inDoor).toBeGreaterThan(0);
    expect(open.cut).toBeGreaterThan(hole.cut);
  });

  it('makes a labelled debug texture for kits without a trim layout', () => {
    const t = voxelKitDebugTexture();
    expect([t.image.width, t.image.height]).toEqual([KIT_DEBUG_TEXTURE_SIDE, KIT_DEBUG_TEXTURE_SIDE]);
    const px = t.image.data as Uint8Array;
    // Labels are dark texels on the light checker: the quarter numbers and the U and V marks are there.
    let dark = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i]! < 60) dark++;
    expect(dark).toBeGreaterThan(4 * KIT_DEBUG_TEXTURE_SIDE);
    t.dispose();
  });

  it('a slot filled with another slot\'s mesh and a rotation draws exactly as an explicit mesh of the turned case; determinant +1, normals out; one geometry for both slots', () => {
    const s = world();
    // A thin board over a top edge (+y +z of the cell) and the same board turned under the bottom edge, as its own mesh.
    const board = (): THREE.BufferGeometry => new THREE.BoxGeometry(VOXEL_SIZE_M, 0.06, 0.06).translate(0, VOXEL_SIZE_M / 2, VOXEL_SIZE_M / 2);
    const turned = board();
    const pos = turned.getAttribute('position');
    const nor = turned.getAttribute('normal');
    for (const a of [pos, nor]) for (let i = 0; i < a.count; i++) {
      const v = applyCubeRotation(CUBE_ROTATION_X90, [a.getX(i), a.getY(i), a.getZ(i)]);
      a.setXYZ(i, v[0], v[1], v[2]);
    }
    const top = { assetId: 'board', digest: DIGEST_A };
    const bottom = { assetId: 'board-under', digest: DIGEST_B };
    const slot = (m: typeof top, rotation = 0): { meshes: { mesh: typeof top; rotation: number }[] } => ({ meshes: [{ mesh: m, rotation }] });
    // One project seed: the same mesh picks and stagger.
    const aliased: VoxelKitRecordLike = { voxelKitId: 'timber', materials: [TIMBER], slots: { 'edge-out-top': slot(top), 'edge-out-bottom': slot(top, CUBE_ROTATION_X90) } };
    const explicit: VoxelKitRecordLike = { voxelKitId: 'timber', materials: [TIMBER], slots: { 'edge-out-top': slot(top), 'edge-out-bottom': slot(bottom) } };
    const placed = (kit: VoxelKitRecordLike): { verts: string[]; dets: number[]; normals: THREE.Vector3[]; geometries: Set<THREE.BufferGeometry> } => {
      const meshes = new VoxelKitMeshes();
      meshes.add(top, board());
      meshes.add(bottom, turned.clone());
      const table = worldPieceTable([kit], SEED);
      const v = view(meshes.set(table, [kit]));
      draw(v, derive(s, table));
      const verts: string[] = [];
      const dets: number[] = [];
      const normals: THREE.Vector3[] = [];
      const geometries = new Set<THREE.BufferGeometry>();
      const m4 = new THREE.Matrix4();
      const n3 = new THREE.Matrix3();
      for (const mesh of pieceMeshes(v)) {
        geometries.add(sourceOf(mesh));
        const p = mesh.geometry.getAttribute('position');
        const nn = mesh.geometry.getAttribute('normal');
        for (let k = 0; k < copiesOf(mesh); k++) {
          copyMatrixAt(mesh, k, m4);
          dets.push(m4.determinant());
          n3.getNormalMatrix(m4);
          const pts: string[] = [];
          let below = false;
          for (let i = 0; i < p.count; i++) {
            const w = new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(m4);
            pts.push(w.toArray().map((c) => c.toFixed(4)).join(','));
            if (w.y < 8 * VOXEL_SIZE_M + 0.1) below = true;
          }
          // The timber wall's underside row (y 8): its pieces are the bottom edges.
          if (below) for (let i = 0; i < nn.count; i++) normals.push(new THREE.Vector3().fromBufferAttribute(nn, i).applyMatrix3(n3).normalize());
          verts.push(pts.sort().join(' '));
        }
      }
      v.dispose();
      meshes.dispose();
      return { verts: verts.sort(), dets, normals, geometries };
    };
    const a = placed(aliased);
    const e = placed(explicit);
    expect(a.verts.length).toBeGreaterThan(20);
    expect(a.verts).toEqual(e.verts);
    // The turned slot draws with the top edge's geometry: one mesh for both slots.
    expect(a.geometries.size).toBe(1);
    expect(e.geometries.size).toBe(2);
    for (const d of a.dets) expect(d).toBeCloseTo(1, 5);
    // The flipped board's faces still face out: its normals, turned, point the way its own faces do (none inward).
    expect(a.normals.length).toBeGreaterThan(0);
    expect(a.normals.filter((n) => n.y > 0.9).length).toBeGreaterThan(0);
    expect(a.normals.filter((n) => n.y < -0.9).length).toBeGreaterThan(0);
  });

  it('staggers pieces by their world cell and the project seed: the same on every build, unchanged by an edit elsewhere, another seed another arrangement', () => {
    const s = world();
    const board = { assetId: 'board', digest: DIGEST_A };
    // One board in every slot of the stone kit (one mesh filling every slot).
    const kit: VoxelKitRecordLike = { voxelKitId: 'stone', materials: [STONE], slots: Object.fromEntries(WORLD_RULES.catalogue!.cases.map((c) => [c.id, { meshes: [{ mesh: board }] }])) };
    const matrices = (st: PaletteStore, seed: number): string[] => {
      const meshes = new VoxelKitMeshes();
      meshes.add(board, new THREE.BoxGeometry(VOXEL_SIZE_M, 0.06, 0.06));
      const table = worldPieceTable([kit], seed);
      const v = view(meshes.set(table, [kit]));
      draw(v, derive(st, table));
      const out: string[] = [];
      for (const mesh of pieceMeshes(v)) for (let k = 0; k < copiesOf(mesh); k++) out.push(copyMatrixAt(mesh, k, new THREE.Matrix4()).toArray().map((c) => Math.round(c * 1e6)).join());
      v.dispose();
      meshes.dispose();
      return out.sort();
    };
    const first = matrices(s, 7);
    expect(first.length).toBeGreaterThan(40);
    expect(matrices(s, 7)).toEqual(first);
    // An edit beyond every piece's reach (a lone terrain cell in the far corner): no other instance moves.
    const far = world();
    far.setVoxel(28, 0, 28, { material: 0, role: 0, shape: 0, wetness: 0 });
    const after = new Set(matrices(far, 7));
    expect(first.filter((m) => after.has(m)).length).toBeGreaterThan(first.length - 12);
    // Another project seed: the same pieces in the same cells, most of them jittered otherwise.
    const other = new Set(matrices(s, 8));
    expect(other.size).toBe(new Set(first).size);
    expect(first.filter((m) => other.has(m)).length).toBeLessThan(first.length / 4);
  });

  it('jitters every piece kind into the solid, scaled by its kit: within the stagger bounds times the jitter, none at 0', () => {
    const centre = new THREE.Vector3(0.25, 0.25, 0.25);
    const cases = WORLD_RULES.catalogue!.cases.map((c) => c.id);
    // Every case of the catalogue (edges, corners, roof edges, damage) has a frame: every piece kind is jittered.
    expect(cases.filter((id) => PIECE_STAGGER_FRAMES[id] === undefined)).toEqual([]);
    for (const id of cases) {
      const frame = PIECE_STAGGER_FRAMES[id]!;
      const anchor = new THREE.Vector3(...frame.anchor).multiplyScalar(VOXEL_SIZE_M);
      for (const jitter of [0, 1, 2.5]) {
        let moved = 0;
        for (let x = 0; x < 48; x++) {
          for (const rot of [0, 1, 2, 3]) for (const place of [0, 1, 3]) {
            const stagger = { frame, seed: 1234, caseIndex: 3, jitter };
            const a = pieceMatrix(new THREE.Matrix4(), rot, place, centre, VOXEL_SIZE_M, [x, 7, -3], 0, { turnSign: -1, rotation: 0, stagger });
            const b = pieceMatrix(new THREE.Matrix4(), rot, place, centre, VOXEL_SIZE_M, [x, 7, -3], 0, { turnSign: -1, rotation: 0, stagger: null });
            const at = anchor.clone().applyMatrix4(b);
            const d = anchor.clone().applyMatrix4(a).distanceTo(at) / VOXEL_SIZE_M;
            const qa = new THREE.Quaternion().setFromRotationMatrix(a);
            const qb = new THREE.Quaternion().setFromRotationMatrix(b);
            if (jitter === 0) {
              expect(d, id).toBeLessThan(1e-9);
              expect(qa.angleTo(qb), id).toBeLessThan(1e-6);
              continue;
            }
            expect(d, id).toBeLessThanOrEqual(jitter * PIECE_STAGGER.inwardMax + 1e-9);
            expect(d, id).toBeGreaterThanOrEqual(jitter * PIECE_STAGGER.inwardMin - 1e-9);
            expect(qa.angleTo(qb), id).toBeLessThanOrEqual(jitter * PIECE_STAGGER.twistMax + 1e-9);
            // Into the solid, never out: the anchor moves against the frame's bisector out of the solid (placed as the piece is).
            const out = new THREE.Vector3(...frame.out).transformDirection(b);
            expect(anchor.clone().applyMatrix4(a).sub(at).dot(out), `${id} jitter ${jitter}`).toBeLessThan(0);
            if (qa.angleTo(qb) > (jitter * PIECE_STAGGER.twistMax) / 8) moved++;
          }
        }
        if (jitter > 0) expect(moved, id).toBeGreaterThan(48);
      }
    }
    expect(pieceStagger(1, 2, 3, 4, 0, 5, 0.5)).toEqual(pieceStagger(1, 2, 3, 4, 0, 5, 0.5));
    expect(pieceStagger(1, 2, 3, 4, 0, 5, 0.5)).not.toEqual(pieceStagger(1, 2, 3, 5, 0, 5, 0.5));
    expect(pieceStagger(1, 2, 3, 4, 0, 5, 0.5, 2).inward).toBeCloseTo(2 * pieceStagger(1, 2, 3, 4, 0, 5, 0.5).inward, 12);
  });

  it("a trim piece's U runs along its edge's world axis: up y on a vertical edge, along x or z on a horizontal one", () => {
    const s = world();
    const m = { assetId: 'post', digest: DIGEST_A };
    const kit: VoxelKitRecordLike = { voxelKitId: 'stone', materials: [STONE], trimLayout: DRAFT_TRIM_LAYOUT.id, slots: { 'edge-out-vertical': { meshes: [{ mesh: m }] }, 'edge-out-top': { meshes: [{ mesh: m, rotation: cubeRotationIndex([0, -1, 0, 1, 0, 0, 0, 0, 1]) }] } } };
    const meshes = new VoxelKitMeshes();
    // A post up the vertical edge (+x +z), its U along y.
    const post = new THREE.BoxGeometry(0.06, VOXEL_SIZE_M, 0.06).translate(VOXEL_SIZE_M / 2, 0, VOXEL_SIZE_M / 2);
    meshes.add(m, post);
    const table = worldPieceTable([kit], SEED);
    const v = view(meshes.set(table, [kit]));
    draw(v, derive(s, table));
    const perM = DRAFT_TRIM_LAYOUT.pxPerMetre / DRAFT_TRIM_LAYOUT.size;
    // Both slots' pieces are one draw: the turns and the U are the copies' own.
    const trim = pieceMeshes(v).filter((x) => x.userData['voxelTrimGeometry'] === true);
    expect(trim.length).toBe(1);
    let vertical = 0;
    let horizontal = 0;
    const m4 = new THREE.Matrix4();
    for (const mesh of trim) {
      for (let k = 0; k < copiesOf(mesh); k++) {
        const [offset, factor] = copyDataAt(mesh, k);
        copyMatrixAt(mesh, k, m4);
        const run = new THREE.Vector3(0, 1, 0).transformDirection(m4);
        const c = new THREE.Vector3().setFromMatrixPosition(m4);
        const axis = Math.abs(run.y) > 0.9 ? 1 : Math.abs(run.x) > 0.9 ? 0 : 2;
        const sign = run.getComponent(axis) > 0 ? 1 : -1;
        // The cell's low face on that axis (metres) gives U: its fraction of a sheet, the sign the direction.
        const lowM = (Math.round(c.getComponent(axis) / VOXEL_SIZE_M - 0.5)) * VOXEL_SIZE_M;
        const at = perM * (sign > 0 ? lowM : lowM + VOXEL_SIZE_M);
        expect(offset).toBeCloseTo(at - Math.floor(at), 5);
        expect(factor).toBe(sign);
        if (axis === 1) vertical++;
        else horizontal++;
      }
    }
    expect(vertical).toBeGreaterThan(10);
    expect(horizontal).toBeGreaterThan(10);
    v.dispose();
    meshes.dispose();
  });

  it("behind the debug switch, draws a kit on a trim layout with that layout's debug set: a hue a region, gutters magenta, other kits keep the cell texture", () => {
    const tex = trimDebugTexture(DRAFT_TRIM_LAYOUT);
    const side = DRAFT_TRIM_LAYOUT.size * TRIM_DEBUG_TEXTURE_SCALE;
    expect([tex.image.width, tex.image.height]).toEqual([side, side]);
    const px = tex.image.data as Uint8Array;
    const at = (u: number, v: number): number[] => {
      const o = (Math.floor(v * side) * side + Math.floor(u * side)) * 4;
      return [px[o]!, px[o + 1]!, px[o + 2]!];
    };
    // A gutter between the field and the 0.5 m strip, and reserved space, are magenta; regions are not, and differ.
    expect(at(0.5, 1088 / 4096)).toEqual([255, 0, 255]);
    expect(at(0.95, 3900 / 4096)).toEqual([255, 0, 255]);
    const centre = (id: string): number[] => {
      const r = DRAFT_TRIM_LAYOUT.regions.find((x) => x.id === id)!;
      return at(r.x === undefined ? 0.51 : (r.x[0] + 6) / 4096, (r.y[0] + 6) / 4096);
    };
    const ids = ['F1', 'S50', 'S50p', 'S25', 'S25p', 'S12', 'S12p', 'C50a', 'C25a', 'C12a'];
    for (const id of ids) expect(centre(id), id).not.toEqual([255, 0, 255]);
    expect(new Set(ids.map((id) => centre(id).join())).size).toBeGreaterThan(6);
    tex.dispose();
    // The debug sets draw only on a page that asks for them (`?trimDebug=1`); by default kits wear their sheets (voxel-kit-look.test.ts).
    const meshes = new VoxelKitMeshes({ debug: true });
    const named = (trimLayout: string): TrimLayout | undefined => kitTrimLayout({ voxelKitId: 'a', trimLayout });
    const trim = meshes.material('a', named('detail-trim')) as THREE.MeshLambertMaterial;
    const plain = meshes.material('a') as THREE.MeshLambertMaterial;
    expect((trim.map!.image as { width: number }).width).toBe(side);
    expect(plain.map).toBe(meshes.texture);
    expect(meshes.material('b', named('detail-trim'))).toBe(trim);
    expect((meshes.material('a', named('unknown-layout')) as THREE.MeshLambertMaterial).map).toBe(meshes.texture);
    // A kit's own layout: its sheet's debug set (its size), one a kit and layout; an edited layout draws a new one.
    const sheetLayout = { size: 1024, pxPerMetre: 512, regions: [{ id: 'S12', kind: 'strip' as const, metres: 0.125, y: [64, 128] as [number, number] }] };
    const own = meshes.material('c', kitTrimLayout({ voxelKitId: 'c', sheetLayout })) as THREE.MeshLambertMaterial;
    expect((own.map!.image as { width: number }).width).toBe(Math.round(1024 * TRIM_DEBUG_TEXTURE_SCALE));
    expect(own).not.toBe(trim);
    expect(meshes.material('c', kitTrimLayout({ voxelKitId: 'c', sheetLayout }))).toBe(own);
    expect(meshes.material('c', kitTrimLayout({ voxelKitId: 'c', sheetLayout: { ...sheetLayout, pxPerMetre: 256 } }))).not.toBe(own);
    meshes.dispose();
  });
});

describe('damage in the chunk view', () => {
  it("a cracked cell's faces carry its crack strength in the surface geometry (only its own faces); a hole's neighbour faces draw its stage's pieces spread over them", () => {
    const s = world();
    // The stone wall at x 8…19, y 4…11, z 16: a crack at (12, 6), a stage-2 hole at (15, 7).
    s.setVoxel(12, 6, 16, { material: STONE, role: VOXEL_ROLE.wall, shape: 12, wetness: 0 });
    s.setVoxel(15, 7, 16, { material: STONE, role: VOXEL_ROLE.wall, shape: 8, wetness: 0 });
    const kit: VoxelKitRecordLike = { voxelKitId: 'stone', materials: [STONE], slots: { 'damage-stage-2': { meshes: [{ mesh: { assetId: 'chip', digest: DIGEST_A } }] } } };
    const table = worldPieceTable([kit], SEED);
    const meshes = new VoxelKitMeshes();
    meshes.add({ assetId: 'chip', digest: DIGEST_A }, new THREE.BoxGeometry(0.05, 0.05, 0.05));
    const v = view(meshes.set(table, [kit]));
    draw(v, derive(s, table));
    const surface = v.root.children.flatMap((g) => g.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh && c.userData['voxelKitPiece'] !== true));
    const geo = surface[0]!.geometry;
    const crack = geo.getAttribute(VOXEL_CRACK_ATTRIBUTE) as THREE.BufferAttribute;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    expect(crack.count).toBe(pos.count);
    const cracked: THREE.Vector3[] = [];
    for (let i = 0; i < crack.count; i++) if (crack.getX(i) > 0) cracked.push(new THREE.Vector3().fromBufferAttribute(pos, i));
    // The cell's two exposed faces (front and back), their corners: within the cell's box, strength 191/255.
    expect(cracked.length).toBeGreaterThanOrEqual(8);
    const box = new THREE.Box3(new THREE.Vector3(12, 6, 16).multiplyScalar(VOXEL_SIZE_M), new THREE.Vector3(13, 7, 17).multiplyScalar(VOXEL_SIZE_M)).expandByScalar(1e-4);
    for (const p of cracked) expect(box.containsPoint(p), p.toArray().join(',')).toBe(true);
    for (let i = 0; i < crack.count; i++) if (crack.getX(i) > 0) expect(crack.getX(i)).toBeCloseTo(191 / 255, 6);
    // The hole: 4 faces × the default 6 pieces, each placed apart on its face.
    const chips = pieceMeshes(v);
    expect(chips.map((m) => copiesOf(m))).toEqual([24]);
    const m4 = new THREE.Matrix4();
    const at = new Set<string>();
    for (let k = 0; k < 24; k++) at.add(new THREE.Vector3().setFromMatrixPosition(copyMatrixAt(chips[0]!, k, m4)).toArray().map((x) => x.toFixed(4)).join(','));
    expect(at.size).toBe(24);
    v.dispose();
    meshes.dispose();
  });

  it("the engine's crack map: one 4 m tile, a crack origin a 0.5 m cell, main cracks running on into the cells round it and over the tile's seam, brighter (earlier) generations fewer texels; a kit's image read by its red channel; layers a kit with its own", async () => {
    const t = engineCrackTexels();
    const n = CRACK_TEXELS;
    expect(t.length).toBe(n * n);
    expect(engineCrackTexels()).toEqual(t);
    const count = (min: number): number => t.filter((x) => x >= min).length;
    // Strength 1/4 (integrity 14) shows the main cracks only; full strength every crack, still well under the tile.
    expect(count(1)).toBeGreaterThan(count(192));
    expect(count(1)).toBeLessThan(n * n * 0.25);
    // 64 texels a 0.5 m cell (the 4 m tile): every cell holds main cracks, so a lone cracked cell shows them.
    const cell = (n * VOXEL_SIZE_M) / CONSTRUCTION_TILE_METRES;
    expect(cell).toBe(64);
    const main = (x: number, y: number): boolean => t[(((y % n) + n) % n) * n + (((x % n) + n) % n)]! >= 192;
    for (let cy = 0; cy < n / cell; cy++) for (let cx = 0; cx < n / cell; cx++) {
      let k = 0;
      for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) if (main(cx * cell + x, cy * cell + y)) k++;
      expect(k, `cell ${cx},${cy}`).toBeGreaterThan(cell / 2);
    }
    // One pattern across cells: most cell lines (the tile's edges too, where it wraps) are crossed by a main crack,
    // a texel on each side of the line both cracked.
    let lines = 0;
    let crossed = 0;
    for (let c = 0; c < n / cell; c++) for (let r = 0; r < n / cell; r++) for (const vertical of [true, false]) {
      lines++;
      const at = c * cell;
      let hit = false;
      for (let k = 0; k < cell && !hit; k++) {
        const along = r * cell + k;
        hit = vertical ? main(at - 1, along) && main(at, along) : main(along, at - 1) && main(along, at);
      }
      if (hit) crossed++;
    }
    expect(crossed / lines).toBeGreaterThan(0.5);
    // A 2 × 2 image: red channel, resampled to the layer.
    const px = Uint8Array.of(10, 0, 0, 255, 20, 0, 0, 255, 30, 0, 0, 255, 40, 0, 0, 255);
    const layer = crackTexelsFromPixels(px, 2, 2);
    expect([layer[0], layer[CRACK_TEXELS - 1], layer[CRACK_TEXELS * (CRACK_TEXELS - 1)], layer[CRACK_TEXELS * CRACK_TEXELS - 1]]).toEqual([10, 20, 30, 40]);
    // Kits: one with its own texture (loaded through the bytes port and a decoder), one without; a material of none.
    const own: VoxelKitRecordLike = { voxelKitId: 'own', materials: [STONE], slots: {}, damage: { crackTexture: { assetId: 'cracks', digest: DIGEST_A } } };
    const plain: VoxelKitRecordLike = { voxelKitId: 'plain', materials: [TIMBER], slots: {} };
    const meshes = new VoxelKitMeshes();
    const read = async (ref: { assetId: string }): Promise<{ bytes: Uint8Array; version: number } | null> => (ref.assetId === 'cracks' ? { bytes: Uint8Array.of(1, 2, 3), version: 1 } : null);
    const loaded = await meshes.load([own, plain], read, createGltfLoaderPort(), async (bytes) => (bytes.length === 3 ? layer : null));
    expect(loaded.failed).toEqual([]);
    const set = meshes.set(worldPieceTable([own, plain], SEED), [own, plain]);
    const c = set.crackLayers();
    expect(c.layers).toEqual([layer]);
    expect([c.materialLayer(STONE), c.materialLayer(TIMBER), c.materialLayer(77)]).toEqual([1, 0, 0]);
    // A view given the set puts them in its surface (a crack array of two layers).
    const v = view(set);
    expect(v.kits).toBe(set);
    v.dispose();
    // An image the page cannot decode: the engine's crack draws, the failure named.
    const other = new VoxelKitMeshes();
    const bad = await other.load([own], read, createGltfLoaderPort(), async () => null);
    expect(bad.failed.join()).toMatch(/cracks.*crack texture not drawn/);
    expect(other.set(worldPieceTable([own], SEED), [own]).crackLayers().layers).toEqual([]);
    meshes.dispose();
    other.dispose();
  });
});
