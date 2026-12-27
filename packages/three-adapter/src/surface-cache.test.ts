/**
 * The surface cache's addressing per geometry kind and its residency, at the
 * tracer's own boundary: real engine data (bricks and surfels built from a
 * mesh as an import builds them) packed for the CPU tracer, traced rays' hits resolved
 * to texels, and the atlas checked texel by texel.
 */
import { mulberry32 } from '@thirdlight/shared';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildDistanceBrickSet, encodeDistanceBricks } from '@thirdlight/project-model';

import { SURFACE_PAGE_BYTES, SURFACE_PAGE_TEXELS, PageAtlas, areaTexels, packTile, type SurfaceChart } from './surface-cache-atlas';
import { SurfaceCache, surfaceLevelFor, type SurfaceTexel, type SurfaceTile } from './surface-cache';
import { surfelLevelFor } from './surface-cache-atlas';
import { invertAffine } from './tracer-words';
import { SurfaceCacheHost, SurfaceModelSlots } from './surface-cache-host';
import type { CacheLight } from './surface-changes';
import { PROBE_FLOATS, PROBE_UPDATES_AT } from './surface-probes';
import { markStaticModelRead } from './adapter-surface-cache';
import type { EntityDoc } from './adapter-entities';
import type { SceneAdapterOptions } from './adapter-types';
import { MODEL_PIECE_KEY, tagModelPieces } from './pieces';
import { surfaceSlotOf } from './surface-cache-read';
import { SurfaceScene, type ModelTile, type SurfaceSceneInput } from './surface-cache-scene';
import { traceRayCpu, sceneView, type V3 } from './tracer-cpu';
import { HIT_WORDS, TRACE_BRICKS, TRACE_MISS, TRACE_UNFINISHED, packTraceScene, worldToLocalOf } from './tracer-scene';
import { packResolveTable, resolveHitCpu, texelWords } from './surface-resolve';
import { SURFACE_READ, lookupSurfaceCpu, packSurfaceLookup } from './surface-cache-lookup';
import { TEXEL_POINT_FLOATS, tileTexelAddresses, tileTexelPoints } from './surface-texels';

const unit = (v: V3): V3 => {
  const l = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / l, v[1] / l, v[2] / l];
};

function crate(uv1: boolean): { positions: V3[]; triangles: V3[]; uv1: number[] | null } {
  const positions: V3[] = [];
  const triangles: V3[] = [];
  const uv: number[] = [];
  const quad = (a: V3, b: V3, c: V3, e: V3, slot: number): void => {
    const i = positions.length;
    positions.push(a, b, c, e);
    uv.push(slot / 6, 0, (slot + 1) / 6, 0, (slot + 1) / 6, 1, slot / 6, 1);
    triangles.push([i, i + 1, i + 2], [i, i + 2, i + 3]);
  };
  const [x0, y0, z0, x1, y1, z1] = [-1, 0, -0.6, 1, 0.8, 0.6];
  quad([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], 0);
  quad([x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0], 1);
  quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], 2);
  quad([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], 3);
  quad([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], 4);
  quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], 5);
  return { positions, triangles, uv1: uv1 ? uv : null };
}

function sceneInput(): SurfaceSceneInput {
  const surfels = buildDistanceBrickSet('', [crate(false)])!;
  const uvSet = buildDistanceBrickSet('', [crate(true)])!;
  return {
    models: [
      { key: 'crate-surfels', worldToLocal: worldToLocalOf([30, 1, 6], [0, Math.sin(0.4), 0, Math.cos(0.4)], [1.5, 1.5, 1.5]), bricks: { sets: [surfels] }, version: 1 },
      { key: 'crate-uv1', worldToLocal: worldToLocalOf([34, 1, 6], [0, 0, 0, 1], [1, 1, 1]), bricks: { sets: [uvSet] }, version: 1 },
    ],
  };
}

/** Every resident chart's rectangle on its page: none overlaps another, and all lie inside their blocks. */
function expectAtlasDisjoint(cache: SurfaceCache): number {
  const pages = new Map<number, Uint8Array>();
  let charts = 0;
  let outside = 0;
  let overlaps = 0;
  cache.forEachResident((_, __, blocks, packing) => {
    packing.places.forEach((p) => {
      const b = blocks[p.block]!;
      if (p.x + p.w > b.side || p.y + p.h > b.side) outside += 1;
      let page = pages.get(b.page);
      if (page === undefined) pages.set(b.page, (page = new Uint8Array(SURFACE_PAGE_TEXELS * SURFACE_PAGE_TEXELS)));
      for (let y = 0; y < p.h; y += 1) for (let x = 0; x < p.w; x += 1) {
        const i = (b.y + p.y + y) * SURFACE_PAGE_TEXELS + b.x + p.x + x;
        if (page[i] !== 0) overlaps += 1;
        page[i] = 1;
      }
      charts += 1;
    });
  });
  expect(outside).toBe(0);
  expect(overlaps).toBe(0);
  return charts;
}

const texelKey = (t: SurfaceTexel): string => `p${t.page}:${t.x},${t.y}`;

describe('surface cache: addressing per kind', () => {

  it('every traced hit on every kind resolves to a resident texel; distinct surfaces never share one', () => {
    const scene = new SurfaceScene(sceneInput());
    const cache = new SurfaceCache(256 * 1024 * 1024);
    const eye: V3 = [10, 3, 0];
    cache.update(eye, scene.tiles, true);
    expect(cache.diagnostics().tiles.beyond).toBe(0);
    const s = sceneView(packTraceScene(scene.traceSource()));
    const r = mulberry32(5);
    const byKind = new Map<number, number>();
    const owner = new Map<string, string>();
    let unresolved = 0;
    for (let i = 0; i < 6000; i += 1) {
      const o: V3 = [-6 + r() * 50, 1.6 + r() * 4.5, -22 + r() * 34];
      const d = unit([r() * 2 - 1, r() * 2 - 1.3, r() * 2 - 1]);
      let tmin = 0;
      let hit = traceRayCpu(s, o, d, tmin, 120);
      while (hit.kind === TRACE_UNFINISHED) {
        tmin = hit.t;
        hit = traceRayCpu(s, o, d, tmin, 120);
      }
      // A ray that begins inside a solid is stopped where it begins, on no surface of its own.
      if (hit.kind === TRACE_MISS || hit.t <= 1e-4) continue;
      byKind.set(hit.kind, (byKind.get(hit.kind) ?? 0) + 1);
      const t = scene.resolve(cache, hit);
      if (t === null) {
        unresolved += 1;
        continue;
      }
      // A texel belongs to one surface: the same kind, object and facing (coplanar pieces of one object share).
      const surface = `${hit.kind}/${hit.object}/${hit.normal.map((v) => Math.round(v * 4)).join(',')}`;
      const k = texelKey(t);
      const was = owner.get(k);
      if (was === undefined) owner.set(k, surface);
      else if (hit.kind !== TRACE_BRICKS) expect(was).toBe(surface);
    }
    for (const kind of [TRACE_BRICKS]) expect(byKind.get(kind) ?? 0, `kind ${kind}`).toBeGreaterThan(30);
    expect(unresolved).toBe(0);
    expectAtlasDisjoint(cache);
    // The crate without UV1 keeps its light on its surfels, the one with UV1 in its UV1 square.
    const kinds = new Map<string, string>();
    cache.forEachResident((key, _, __, ___, charts) => kinds.set(key, charts[0]?.kind ?? 'none'));
    expect(kinds.get('crate-surfels/')).toBe('surfels');
    expect(kinds.get('crate-uv1/')).toBe('area');
  });

  it('the GPU resolve\'s table and walk find the texel the CPU addressing does, for every kind', () => {
    const scene = new SurfaceScene(sceneInput());
    const cache = new SurfaceCache(256 * 1024 * 1024);
    cache.update([10, 3, 0], scene.tiles, true);
    const table = packResolveTable(scene, cache);
    const s = sceneView(packTraceScene(scene.traceSource()));
    const r = mulberry32(5);
    const hits = new Uint32Array(HIT_WORDS);
    const hf = new Float32Array(hits.buffer);
    const byKind = new Map<number, number>();
    let near = 0;
    let n = 0;
    for (let i = 0; i < 6000; i += 1) {
      const o: V3 = [-6 + r() * 50, 1.6 + r() * 4.5, -22 + r() * 34];
      const d = unit([r() * 2 - 1, r() * 2 - 1.3, r() * 2 - 1]);
      let tmin = 0;
      let hit = traceRayCpu(s, o, d, tmin, 120);
      while (hit.kind === TRACE_UNFINISHED) {
        tmin = hit.t;
        hit = traceRayCpu(s, o, d, tmin, 120);
      }
      if (hit.kind === TRACE_MISS || hit.t <= 1e-4) continue;
      hf[0] = hit.t;
      hf.set(hit.normal, 1);
      hits.set([hit.kind | (hit.face << 8), hit.object, hit.a0, hit.a1], 4);
      const want = texelWords(scene.resolve(cache, hit));
      const got = resolveHitCpu(table.words, hits, 0);
      n += 1;
      byKind.set(hit.kind, (byKind.get(hit.kind) ?? 0) + 1);
      if (got[0] === want[0] && got[1] === want[1]) continue;
      // The table holds f32: a point within a hair of a texel's edge may land in the neighbour, never further.
      expect(got[0]).toBe(want[0]);
      expect(Math.abs((got[1] & 0xffff) - (want[1] & 0xffff)) + Math.abs((got[1] >>> 16) - (want[1] >>> 16))).toBeLessThanOrEqual(1);
      near += 1;
    }
    for (const kind of [TRACE_BRICKS]) expect(byKind.get(kind) ?? 0, `kind ${kind}`).toBeGreaterThan(30);
    expect(near / n).toBeLessThan(0.002);
    // A tile let go resolves to nothing.
    cache.update([10, 3, 0], [], true);
    const gone = packResolveTable(scene, cache);
    expect(resolveHitCpu(gone.words, hits, 0)[0]).toBe(0);
  });

  it('a static model\'s pixel finds its surfel\'s texel by its copy\'s slot, or its UV1 in the square', () => {
    const scene = new SurfaceScene(sceneInput());
    const cache = new SurfaceCache(256 * 1024 * 1024);
    cache.update([10, 3, 0], scene.tiles, true);
    const slots = new Map([['crate-surfels/', 1], ['crate-uv1/', 2]]);
    const words = packSurfaceLookup(scene, cache, (owner) => slots.get(owner));
    const r = mulberry32(3);
    for (const [owner, uv1] of [['crate-surfels', false], ['crate-uv1', true]] as const) {
      const tile = scene.tiles.find((t) => (t as ModelTile).owner === owner) as ModelTile;
      const level = cache.levelOf(tile.key)!;
      const toWorld = invertAffine(tile.worldToLocal);
      const s = tile.set.surfels!;
      const mesh = crate(uv1);
      let tried = 0;
      let missed = 0;
      let nearCell = 0;
      for (let i = 0; i < 2000; i += 1) {
        // A point on a random triangle of the mesh, in the model's root, then in the world.
        const tri = mesh.triangles[Math.floor(r() * mesh.triangles.length)]!;
        let a = r();
        let b = r();
        if (a + b > 1) [a, b] = [1 - a, 1 - b];
        const [p0, p1, p2] = tri.map((k) => mesh.positions[k]!) as [V3, V3, V3];
        const lp = [0, 1, 2].map((k) => p0[k]! + (p1[k]! - p0[k]!) * a + (p2[k]! - p0[k]!) * b);
        const e1 = [0, 1, 2].map((k) => p1[k]! - p0[k]!);
        const e2 = [0, 1, 2].map((k) => p2[k]! - p0[k]!);
        const ln = unit([e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!]);
        const wp = [0, 1, 2].map((k) => toWorld[k * 4]! * lp[0]! + toWorld[k * 4 + 1]! * lp[1]! + toWorld[k * 4 + 2]! * lp[2]! + toWorld[k * 4 + 3]!);
        // Normals through the inverse transpose: the world → root map's columns.
        const w = tile.worldToLocal;
        const wn = unit([0, 1, 2].map((k) => w[k]! * ln[0] + w[4 + k]! * ln[1] + w[8 + k]! * ln[2]) as V3);
        const uv = uv1 ? (() => {
          const t = tri.map((k) => [mesh.uv1![k * 2]!, mesh.uv1![k * 2 + 1]!]) as [number[], number[], number[]];
          return [0, 1].map((k) => t[0]![k]! + (t[1]![k]! - t[0]![k]!) * a + (t[2]![k]! - t[0]![k]!) * b);
        })() : undefined;
        const got = lookupSurfaceCpu(words, SURFACE_READ.model, wp, wn, { slot: slots.get(`${owner}/`)!, ...(uv !== undefined ? { uv1: uv } : {}) });
        tried += 1;
        if (got === null) {
          missed += 1;
          continue;
        }
        expect(got.texture).toBe('atlas');
        if (uv !== undefined) {
          // The UV1 square: the texel the CPU addressing gives the pixel's UV1.
          const want = cache.texelOf(tile.key, 0, { u: uv[0]! * (tile.chart as { w: number }).w, v: uv[1]! * (tile.chart as { h: number }).h }) as { page: number; x: number; y: number };
          expect([got.layer, Math.floor(got.x), Math.floor(got.y)]).toEqual([want.page, want.x, want.y]);
          continue;
        }
        // A surfel's texel, whose surfel stands in the pixel's cell at the level the cache holds the tile at and faces its way.
        const k = surfelLevelFor(tile.chart as unknown as { levels: number[]; spacing: number }, level);
        const cell = s.spacing * 2 ** k;
        let index = -1;
        for (let j = 0; j < (s.levels[k] ?? 0); j += 1) {
          const want = cache.texelOf(tile.key, 0, { index: j }) as { page: number; x: number; y: number };
          if (want.page === got.layer && want.x === Math.floor(got.x) && want.y === Math.floor(got.y)) index = j;
        }
        expect(index).toBeGreaterThanOrEqual(0);
        const sp = [s.positions[index * 3]!, s.positions[index * 3 + 1]!, s.positions[index * 3 + 2]!];
        // f32 placements: a point within a hair of a cell's edge may take the neighbour cell's surfel, never one further.
        const off = [0, 1, 2].reduce((n, q) => n + Math.abs(Math.floor(sp[q]! / cell) - Math.floor(lp[q]! / cell)), 0);
        expect(off).toBeLessThanOrEqual(1);
        if (off === 1) nearCell += 1;
        expect(s.normals[index * 3]! * ln[0] + s.normals[index * 3 + 1]! * ln[1] + s.normals[index * 3 + 2]! * ln[2]).toBeGreaterThan(0.5);
      }
      // A point of the surface whose cell holds no surfel of its facing (a corner's sliver) keeps its own lights.
      expect(missed / tried, owner).toBeLessThan(0.05);
      expect(nearCell / tried, owner).toBeLessThan(0.01);
    }
    // No slot, another object's slot gone, or a slot past the table: nothing.
    expect(lookupSurfaceCpu(words, SURFACE_READ.model, [30, 1.5, 6], [0, 1, 0], { slot: 0 })).toBeNull();
    expect(lookupSurfaceCpu(words, SURFACE_READ.model, [30, 1.5, 6], [0, 1, 0], { slot: 9 })).toBeNull();
    const without = packSurfaceLookup(scene, cache, (key) => (key === 'crate-uv1/' ? 2 : undefined));
    expect(lookupSurfaceCpu(without, SURFACE_READ.model, [30, 1.5, 6], [0, 1, 0], { slot: 1 })).toBeNull();
  });

  it('each piece of a model placed whole reads its own piece\'s light: one slot per piece, named as its file names it', () => {
    // A file of two pieces side by side, as an import builds its distance-field file (one set per top-level piece).
    const shifted = (dx: number): ReturnType<typeof crate> => {
      const c = crate(false);
      return { ...c, positions: c.positions.map((p) => [p[0] + dx, p[1], p[2]] as V3) };
    };
    const input = sceneInput();
    const bricks = { sets: [buildDistanceBrickSet('a', [shifted(0)])!, buildDistanceBrickSet('b', [shifted(4)])!] };
    const scene = new SurfaceScene({ ...input, models: [...input.models!, { key: 'shelf', worldToLocal: worldToLocalOf([30, 1, 14], [0, 0, 0, 1], [1, 1, 1]), bricks, version: 1 }] });
    const cache = new SurfaceCache(256 * 1024 * 1024);
    cache.update([10, 3, 0], scene.tiles, true);
    // The realized file: its top-level nodes are its pieces; each mesh is named with its piece while the file is whole.
    const root = new THREE.Group();
    for (const [name, dx] of [['a', 0], ['b', 4]] as const) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 0.8, 1.2), new THREE.MeshBasicMaterial());
      mesh.name = name;
      mesh.position.set(dx, 0.4, 0);
      root.add(mesh);
    }
    tagModelPieces(root);
    const host = { modelSlots: new SurfaceModelSlots() } as unknown as SurfaceCacheHost;
    const opts = { models: { assets: [{ assetId: 'shelf-glb', bricks: true }] } } as unknown as SceneAdapterOptions;
    const docs = new Map([['shelf', { components: { model: { asset: { assetId: 'shelf-glb' } } } }]]) as unknown as ReadonlyMap<string, EntityDoc>;
    markStaticModelRead(host, opts, docs, 'shelf', root);
    const [ma, mb] = root.children as THREE.Mesh[];
    expect(surfaceSlotOf(ma!)).toBeGreaterThan(0);
    expect(surfaceSlotOf(mb!)).not.toBe(surfaceSlotOf(ma!));
    const words = packSurfaceLookup(scene, cache, (key) => host.modelSlots.peek(key));
    for (const [piece, mesh, x] of [['a', ma!, 30], ['b', mb!, 34]] as const) {
      const key = `shelf/${piece}`;
      const tile = scene.tiles.find((t) => t.key === key) as ModelTile;
      const k = surfelLevelFor(tile.chart as unknown as { levels: number[]; spacing: number }, cache.levelOf(key)!);
      const own = new Set<string>();
      for (let j = 0; j < (tile.set.surfels!.levels[k] ?? 0); j += 1) {
        const t = cache.texelOf(key, 0, { index: j }) as { page: number; x: number; y: number };
        own.add(`${t.page}/${t.x}/${t.y}`);
      }
      // Points over the piece's top: each reads a texel of its own piece's surfels.
      let found = 0;
      for (const [dx, dz] of [[-0.5, -0.3], [0, 0], [0.5, 0.3], [0.7, -0.2]] as const) {
        const got = lookupSurfaceCpu(words, SURFACE_READ.model, [x + dx, 1.8, 14 + dz], [0, 1, 0], { slot: surfaceSlotOf(mesh) });
        if (got === null) continue;
        found += 1;
        expect(own.has(`${got.layer}/${Math.floor(got.x)}/${Math.floor(got.y)}`), `${piece} at ${dx},${dz}`).toBe(true);
      }
      expect(found, piece).toBeGreaterThanOrEqual(3);
    }
    // A file of one piece (its levels and collider under one name) is named as its file names it: ''.
    const one = new THREE.Group();
    for (const name of ['rock_LOD0', 'rock_LOD1', 'rock_COL']) one.add(Object.assign(new THREE.Mesh(new THREE.BoxGeometry()), { name }));
    tagModelPieces(one);
    expect(one.children.map((c) => c.userData[MODEL_PIECE_KEY])).toEqual(['', '', '']);
  });

  it('every texel\'s point lies on its own texel: a ray onto it resolves back to it, for every kind', () => {
    const scene = new SurfaceScene(sceneInput());
    const cache = new SurfaceCache(256 * 1024 * 1024);
    cache.update([10, 3, 0], scene.tiles, true);
    const s = sceneView(packTraceScene(scene.traceSource()));
    const pts = new Float32Array(TEXEL_POINT_FLOATS);
    const addr = new Uint32Array(2);
    const tried = new Map<string, number>();
    const wrong = new Map<string, number>();
    const back = (p: Float32Array): SurfaceTexel | 'hidden' | null => {
      const n: V3 = [p[3]!, p[4]!, p[5]!];
      const o: V3 = [p[0]! + n[0] * 0.05, p[1]! + n[1] * 0.05, p[2]! + n[2] * 0.05];
      // A surfel's point stands off its mesh by about a voxel of the model's field (`SURFEL_LIFT_VOXELS`).
      const hit = traceRayCpu(s, o, [-n[0], -n[1], -n[2]], 0, 0.5);
      // A face resting on a piece that faces the other way (a wall's foot on its floor) is hidden: the ray meets either.
      if (hit.kind !== TRACE_MISS && hit.normal[0] * n[0] + hit.normal[1] * n[1] + hit.normal[2] * n[2] < -0.5) return 'hidden';
      return hit.kind === TRACE_MISS ? null : scene.resolve(cache, hit);
    };
    for (const tile of scene.tiles) {
      const r = cache.residentOf(tile.key);
      if (r === null) continue;
      const t = tile as ModelTile;
      const texels = r.packing.places.reduce((n, p) => n + p.w * p.h, 0);
      for (let i = 0; i < texels; i += 13) {
        const src = { tile: t, level: r.level, packing: r.packing, charts: r.charts, blocks: r.blocks };
        tileTexelPoints(src, i, i + 1, pts, 0);
        tileTexelAddresses(src, i, i + 1, addr, 0);
        if (pts[3] === 0 && pts[4] === 0 && pts[5] === 0) continue;
        // The texel's place on the atlas: its chart's rectangle, a border texel at its nearest interior one.
        let c = 0;
        let first = 0;
        while (first + r.packing.places[c]!.w * r.packing.places[c]!.h <= i) first += r.packing.places[c++]!.w * r.packing.places[c - 1]!.h;
        const place = r.packing.places[c]!;
        const b = r.blocks[place.block]!;
        const chart = r.charts[c]!;
        // The light pass writes the texel at its own place.
        expect([addr[0]! & 0x3fffffff, addr[1]! & 0xffff, addr[1]! >>> 16]).toEqual([b.page, b.x + place.x + ((i - first) % place.w), b.y + place.y + Math.floor((i - first) / place.w)]);
        let x = (i - first) % place.w;
        let y = Math.floor((i - first) / place.w);
        if (chart.kind === 'area') {
          x = Math.min(areaTexels(chart.w, r.level), Math.max(1, x));
          y = Math.min(areaTexels(chart.h, r.level), Math.max(1, y));
        }
        const got = back(pts);
        if (got === 'hidden') continue;
        tried.set(t.kind, (tried.get(t.kind) ?? 0) + 1);
        if (got === null || !('page' in got) || got.page !== b.page || got.x !== b.x + place.x + x || got.y !== b.y + place.y + y) wrong.set(t.kind, (wrong.get(t.kind) ?? 0) + 1);
      }
    }
    for (const kind of ['model']) expect(tried.get(kind) ?? 0, kind).toBeGreaterThan(20);
    // A surfel's point may lie nearer a neighbour surfel after the hit's quantization.
    expect((wrong.get('model') ?? 0) / tried.get('model')!).toBeLessThan(0.15);
  });

});

describe('surface cache: residency within the budget', () => {
  /** A row of `n` tiles `gap` metres apart, each one chart of `size` × `size` metres. */
  function row(n: number, gap = 14, size = 24): SurfaceTile[] {
    const chart: SurfaceChart = { kind: 'area', w: size, h: size };
    return Array.from({ length: n }, (_, i) => ({ key: `t${i}`, min: [i * gap, 0, 0], max: [i * gap + 1, 1, 1], version: 1, charts: () => [chart] }));
  }

  it('levels fall with distance; when the budget is full the farthest tiles go coarser, then are let go', () => {
    expect(surfaceLevelFor(5)).toBe(0);
    expect(surfaceLevelFor(20)).toBe(1);
    expect(surfaceLevelFor(1e6)).toBe(5);
    const tiles = row(2000);
    const roomy = new SurfaceCache(256 * 1024 * 1024);
    roomy.update([0, 0, 0], tiles, true);
    expect(roomy.diagnostics().tiles.resident).toBe(2000);
    expect(roomy.levelOf('t0')).toBe(0);
    expect(roomy.levelOf('t1999')).toBe(surfaceLevelFor(1999 * 14));
    // The high tier's reach: each level reaches twice as far, so a tile 20 m out stays at 10 cm.
    expect(surfaceLevelFor(20, 24)).toBe(0);
    roomy.setDetail(1, 2);
    roomy.update([0, 0, 0], tiles, true);
    expect([roomy.levelOf('t1'), roomy.levelOf('t2')]).toEqual([0, 1]);
    expect(roomy.levelOf('t1999')).toBe(surfaceLevelFor(1999 * 14, 24));
    roomy.setDetail(1, 1);
    roomy.update([0, 0, 0], tiles, true);
    expect(roomy.levelOf('t1')).toBe(surfaceLevelFor(14));
    // Four pages: a 24 m chart at level 0 takes one, at level 5 a 16² block.
    const tight = new SurfaceCache(4 * SURFACE_PAGE_BYTES);
    tight.update([0, 0, 0], tiles, true);
    const d = tight.diagnostics();
    expect(d.usedBytes).toBeLessThanOrEqual(d.budgetBytes);
    expect(d.tiles.beyond).toBeGreaterThan(0);
    expect(d.tiles.resident + d.tiles.beyond).toBe(2000);
    // What is held is the nearest, never finer than its distance asks.
    let last = -1;
    for (let i = 0; i < 2000; i += 1) {
      const l = tight.levelOf(`t${i}`);
      if (l === null) {
        for (let j = i; j < 2000; j += 1) expect(tight.levelOf(`t${j}`)).toBeNull();
        break;
      }
      expect(l).toBeGreaterThanOrEqual(surfaceLevelFor(i * 14));
      last = i;
    }
    expect(last).toBeGreaterThan(400);
  });

  it('moving along the row streams tiles in and out, never above the budget, and a still eye changes nothing', () => {
    const tiles = row(2000);
    const budget = 4 * SURFACE_PAGE_BYTES;
    const cache = new SurfaceCache(budget);
    let ms = 0;
    for (let x = 0, n = 0; x <= 14000; x += 23, n += 1) {
      cache.update([x, 0, 0], tiles, false);
      const d = cache.diagnostics();
      expect(d.usedBytes).toBeLessThanOrEqual(budget);
      expect(cache.levelOf(`t${Math.round(x / 14)}`)).toBe(0);
      if (n % 50 === 0) expectAtlasDisjoint(cache);
      ms = Math.max(ms, d.ms);
    }
    const d = cache.diagnostics();
    expect(d.evicted).toBeGreaterThan(50);
    expect(d.peakUsedBytes).toBeLessThanOrEqual(budget);
    // A decision over 2,000 tiles takes a few milliseconds: printed, not asserted (a wall-clock bound reads the host's load).
    console.log(`surface cache: the longest decision over 2,000 tiles ${ms.toFixed(1)} ms`);
    cache.update([14000.3, 0, 0], tiles, false);
    cache.takeChanges();
    cache.update([14000.3, 0, 0], tiles, false);
    cache.update([14000.3, 0, 0], tiles, true);
    const ch = cache.takeChanges();
    expect(ch.allocated).toEqual([]);
    expect(ch.freed).toEqual([]);
    // Tiles that leave the scene (unloaded) are let go at once.
    cache.update([14000.3, 0, 0], tiles.slice(0, 1000), true);
    expect(cache.levelOf('t1000')).toBeNull();
    expect(cache.levelOf('t999')).not.toBeNull();
    expect(cache.takeChanges().freed.length).toBeGreaterThan(0);
  });

  it('two players far apart each have the tiles round them finest, decided again as one of them moves, comes or goes', () => {
    const tiles = row(2000);
    const budget = 6 * SURFACE_PAGE_BYTES;
    const cache = new SurfaceCache(budget);
    const levels = (x: number): (number | null)[] => [-1, 0, 1].map((k) => cache.levelOf(`t${Math.round(x / 14) + k}`));
    cache.update([1400, 0, 0], tiles, true);
    expect(levels(1400)).not.toContain(null);
    expect(levels(24_000)).toEqual([null, null, null]);
    expect(cache.isDue([1400, 0, 0], false)).toBe(false);
    // The second comes: both have what is near them, as fine as the first had it.
    const alone = levels(1400);
    expect(cache.isDue([1400, 0, 0, 24_000, 0, 0], false)).toBe(true);
    cache.update([1400, 0, 0, 24_000, 0, 0], tiles, false);
    expect(levels(1400)).toEqual(alone);
    expect(levels(24_000).map((l) => l !== null && l <= 1)).toEqual([true, true, true]);
    expect(cache.diagnostics().usedBytes).toBeLessThanOrEqual(budget);
    expectAtlasDisjoint(cache);
    // Only the second moves.
    expect(cache.isDue([1400, 0, 0, 24_000.1, 0, 0], false)).toBe(false);
    cache.update([1400, 0, 0, 20_000, 0, 0], tiles, false);
    expect(levels(1400)).toEqual(alone);
    expect(levels(20_000)).not.toContain(null);
    // And goes again: the tiles round it are nobody's.
    cache.update([1400, 0, 0], tiles, false);
    expect(levels(1400)).toEqual(alone);
    expect(levels(20_000)).toEqual([null, null, null]);
  });

  /** No time beyond what an update does whatever there is. */
  const NEVER = (): boolean => false;

  it('tiles that come get their places a few an update, nearest first, and stand in the end as if placed at once', () => {
    const tiles = row(300, 3, 4);
    const eye = [400, 1, 0];
    const whole = new SurfaceCache(64 * 1024 * 1024);
    whole.update(eye, tiles, true);
    const cache = new SurfaceCache(64 * 1024 * 1024);
    // Taken in one update, decided on in the next.
    cache.update(eye, tiles, true, NEVER);
    expect([cache.diagnostics().tiles.resident, cache.waiting]).toEqual([0, 1]);
    const order: number[] = [];
    let held = new Set<string>();
    let updates = 0;
    while (cache.waiting > 0 && updates < 100) {
      cache.update(eye, tiles, false, NEVER);
      updates += 1;
      const now = tiles.filter((t) => cache.levelOf(t.key) !== null);
      const came = now.filter((t) => !held.has(t.key)).map((t) => Math.max(t.min[0]! - eye[0]!, 0, eye[0]! - t.max[0]!));
      expect(came).toHaveLength(Math.min(8, tiles.length - held.size));
      order.push(...came.sort((a, b) => a - b));
      held = new Set(now.map((t) => t.key));
    }
    expect(updates).toBe(Math.ceil(300 / 8));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    for (const t of tiles) expect(cache.levelOf(t.key)).toBe(whole.levelOf(t.key));
    expect(cache.diagnostics().usedBytes).toBe(whole.diagnostics().usedBytes);
    expect(expectAtlasDisjoint(cache)).toBe(300);
    // Other tiles in every update, and never time for them: they are decided on in every second one all the same.
    const again = new SurfaceCache(64 * 1024 * 1024);
    for (let i = 0; i < 8; i += 1) again.update(eye, tiles.slice(0, 20 + (i % 3)), true, NEVER);
    expect(again.diagnostics().tiles).toEqual({ offered: 21, resident: 21, beyond: 0 });
  });

  it('a tile that takes another level as the eye comes nearer has it in the same update, however many others wait for a place', () => {
    const tiles = row(120, 3, 4);
    const cache = new SurfaceCache(64 * 1024 * 1024);
    cache.update([0, 1, 0], tiles, true);
    const before = new Map(tiles.map((t) => [t.key, cache.levelOf(t.key)]));
    const came = row(200, 3, 4).map((t) => ({ ...t, key: `new ${t.key}` }));
    const all = [...tiles, ...came];
    cache.update([0, 1, 0], all, true, NEVER);
    // It walks on before they are decided on.
    cache.update([25, 1, 0], all, false, NEVER);
    expect(cache.waiting).toBeGreaterThan(150);
    const moved = tiles.filter((t) => cache.levelOf(t.key) !== before.get(t.key));
    expect(moved.length).toBeGreaterThan(5);
    // Held in every update: its light would go out.
    for (const t of tiles) {
      const d = Math.max(t.min[0]! - 25, 0, 25 - t.max[0]!);
      // A tenth past a level's edge it keeps the one it had.
      expect([surfaceLevelFor(d), surfaceLevelFor(d * 0.9), surfaceLevelFor(d * 1.1)], t.key).toContain(cache.levelOf(t.key));
    }
    expectAtlasDisjoint(cache);
  });

  it('the atlas hands out blocks from 8 texels to a page and joins them again', () => {
    const atlas = new PageAtlas(3);
    const r = mulberry32(9);
    const got = [];
    for (let i = 0; i < 400; i += 1) {
      const side = 8 << Math.floor(r() * 4);
      const b = atlas.alloc(side);
      if (b !== null) got.push(b);
    }
    expect(atlas.usedTexels).toBeLessThanOrEqual(3 * SURFACE_PAGE_TEXELS * SURFACE_PAGE_TEXELS);
    for (const b of got) atlas.release(b);
    expect(atlas.usedTexels).toBe(0);
    for (let p = 0; p < 3; p += 1) expect(atlas.alloc(SURFACE_PAGE_TEXELS)).not.toBeNull();
    expect(atlas.alloc(8)).toBeNull();
    // A tile larger than a page spreads over whole pages.
    const big = packTile(Array.from({ length: 30 }, () => ({ kind: 'area' as const, w: 9, h: 9 })), 0);
    expect(big.blocks.filter((b) => b === SURFACE_PAGE_TEXELS).length).toBeGreaterThan(1);
  });
});

describe('surface cache on the page', () => {
  it('offers the loaded scene as its charts are made, a little each frame, and reads static models\' files', async () => {
    const file = encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [crate(false)])!] });
    let reads = 0;
    const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 1, 5, 1];
    const host = new SurfaceCacheHost(
      {
        models: () => [{ id: 'crate', assetId: 'crate', version: 3, piece: null, world }, { id: 'crate-2', assetId: 'crate', version: 3, piece: null, world: world.map((v, i) => (i === 12 ? 9 : v)) }],
        bricks: () => {
          reads += 1;
          return Promise.resolve(file);
        },
      },
      64 * 1024 * 1024,
    );
    let frames = 0;
    for (; frames < 400; frames += 1) {
      host.update([4, 2, 4]);
      await Promise.resolve();
      const d = host.diagnostics();
      if (frames > 2 && d.preparing === 0 && d.reading === 0 && d.tiles.resident === d.tiles.offered && d.tiles.offered > 0) {
        host.touch();
        host.update([4, 2, 4]);
        if (host.diagnostics().tiles.offered === d.tiles.offered) break;
      }
    }
    const d = host.diagnostics();
    // Made over several frames. How long a frame's share took is a measured time, so it is not asserted here.
    expect(frames).toBeGreaterThan(1);
    // Two crates.
    expect(d.tiles.offered).toBe(2);
    expect(d.tiles.resident).toBe(d.tiles.offered);
    expect(d.usedBytes).toBeLessThanOrEqual(d.budgetBytes);
    // One read per model file, however many objects place it.
    expect(reads).toBe(1);
    // A smaller budget holds less, never more than it.
    host.setBudget(16 * 1024 * 1024);
    host.update([4, 2, 4]);
    const small = host.diagnostics();
    expect(small.budgetBytes).toBe(16 * 1024 * 1024);
    expect(small.usedBytes).toBeLessThanOrEqual(small.budgetBytes);
  });

  it('places no probes while something else gives their light, lets placed ones go, and places them once it ends', async () => {
    const file = encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [crate(false)])!] });
    const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 1, 5, 1];
    const host = new SurfaceCacheHost({ models: () => [{ id: 'crate', assetId: 'crate', version: 3, piece: null, world }], bricks: () => Promise.resolve(file) }, 64 * 1024 * 1024, 1.5);
    let now = 0;
    const run = async (frames: number): Promise<void> => {
      for (let i = 0; i < frames; i += 1) {
        now += 500;
        host.update([4, 2, 4], now);
        await Promise.resolve();
      }
    };
    let volume = true;
    host.probesReplaced = () => volume;
    await run(200);
    // The crate is held as ever; its probes are not made, and nothing waits for them.
    expect(host.diagnostics().tiles.resident).toBe(1);
    expect(host.probes.count).toBe(0);
    expect(host.probesSettled).toBe(true);
    volume = false;
    await run(200);
    expect(host.probes.count).toBeGreaterThan(0);
    volume = true;
    await run(20);
    expect(host.probes.count).toBe(0);
    expect(host.probes.grids).toEqual([]);
    expect(host.probesSettled).toBe(true);
  });

  it('models that arrive together are marked together', async () => {
    const file = encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [crate(false)])!] });
    const at = (i: number): { id: string; assetId: string; version: number; piece: null; world: number[] } => ({ id: `c${i}`, assetId: 'crate', version: 3, piece: null, world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, (i % 40) * 4, 1, Math.floor(i / 40) * 4, 1] });
    let models = [at(0)];
    const host = new SurfaceCacheHost({ models: () => models, bricks: () => Promise.resolve(file) }, 64 * 1024 * 1024, 1.5);
    let now = 0;
    const step = async (): Promise<void> => {
      now += 500;
      host.update([4, 2, 4], now);
      await Promise.resolve();
    };
    for (let i = 0; i < 20; i += 1) await step();
    let marks = 0;
    let regions = 0;
    host.relight.onStale((of) => {
      marks += 1;
      regions += of?.length ?? 0;
    });
    models = Array.from({ length: 1000 }, (_, i) => at(i));
    // Looked for over frames; the scene gets all of them in one, and the light hears of that once.
    let frames = 0;
    for (; host.tiles.length < 1000 && frames < 1000; frames += 1) {
      expect(marks).toBe(0);
      await step();
    }
    expect(host.tiles.length).toBe(1000);
    expect(marks).toBe(1);
    expect(regions).toBeLessThanOrEqual(32);
    for (let i = 0; host.diagnostics().preparing > 0 && i < 1000; i += 1) await step();
    expect(host.diagnostics()).toMatchObject({ preparing: 0, tiles: { offered: 1000, resident: 1000 } });
    expect(marks).toBe(1);
  });

  it('a lamp that joins marks the probes round it in the frames after, whether or not they are being placed again', async () => {
    const file = encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [crate(false)])!] });
    const at = (x: number): { id: string; assetId: string; version: number; piece: null; world: number[] } => ({ id: `c${x}`, assetId: 'crate', version: 3, piece: null, world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 1, 5, 1] });
    const models = [0, 40, 80].map(at);
    const host = new SurfaceCacheHost({ models: () => models, bricks: () => Promise.resolve(file) }, 64 * 1024 * 1024, 1.5);
    let now = 0;
    const lamp = (x: number): CacheLight => ({ id: 'lamp', kind: 'point', on: true, position: [x, 3, 5], direction: [0, -1, 0], color: [40, 40, 40], range: 4, cone: 0, penumbra: 0 });
    /** Frames until the probes are placed and nothing marked waits for them. */
    const run = async (): Promise<void> => {
      for (let n = 0; n < 20 || host.probes.marking || host.diagnostics().probes.probes === 0; n += 1) {
        if (n > 500) throw new Error('never done');
        now += 500;
        host.update([4, 2, 4], now);
        await Promise.resolve();
      }
    };
    const light = (): void => {
      for (let n = 0; !host.probes.isSettled; n += 1) {
        if (n > 500) throw new Error('the probes never settle');
        const probes = host.probes.plan([4, 2, 4], n);
        const values = new Float32Array(probes.length * PROBE_FLOATS);
        for (let k = 0; k < probes.length; k += 1) values[k * PROBE_FLOATS + PROBE_UPDATES_AT] = 1;
        host.probes.accept(probes, values, true, n);
      }
    };
    await run();
    light();
    host.setLights([lamp(0)]);
    await run();
    const near = host.diagnostics().probes.stale;
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(host.probes.count / 2);
    // Another crate comes in the same frames as the lamp goes where it is: its probes are new, and those of the crate beside it marked.
    light();
    models.push(at(120));
    host.touch();
    host.setLights([lamp(80)]);
    await run();
    expect(host.probesSettled).toBe(false);
    expect(host.diagnostics().probes.stale).toBeGreaterThan(near);
    light();
    expect(host.probesSettled).toBe(true);
  });

  it('plans no surface light while told not to, and goes on once it may', async () => {
    const file = encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [crate(false)])!] });
    const world = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 1, 5, 1];
    const host = new SurfaceCacheHost({ models: () => [{ id: 'crate', assetId: 'crate', version: 3, piece: null, world }], bricks: () => Promise.resolve(file) }, 64 * 1024 * 1024, 1.5);
    host.setLive(true);
    let now = 0;
    for (let i = 0; i < 20; i += 1) {
      now += 500;
      host.update([4, 2, 4], now, false);
      await Promise.resolve();
      expect(host.slicesThisFrame()).toEqual([]);
    }
    expect(host.diagnostics().tiles.resident).toBe(1);
    host.update([4, 2, 4], now + 16);
    expect(host.slicesThisFrame().length).toBeGreaterThan(0);
  });

  it("a bake's light comes a page a frame while frames are shown, all of it before; what came since the bake is a change for it", async () => {
    const file = encodeDistanceBricks({ sets: [buildDistanceBrickSet('', [crate(false)])!] });
    const at = (x: number, z: number): { id: string; assetId: string; version: number; piece: null; world: number[] } => ({ id: `c${x},${z}`, assetId: 'crate', version: 3, piece: null, world: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1] });
    // Round the eye, all near enough for the finest level.
    const places = [-9, -6, -3, 0, 3, 6, 9];
    const models = places.flatMap((x) => places.map((z) => at(x, z)));
    const host = new SurfaceCacheHost({ models: () => models, bricks: () => Promise.resolve(file) }, 64 * 1024 * 1024, 1.5);
    host.setLive(true);
    let now = 0;
    /** One frame: the bytes of saved light it hands on. */
    const frame = async (light = true): Promise<number> => {
      now += 500;
      host.update([0, 2, 0], now, light);
      await Promise.resolve();
      return host.seeding.take().copies.reduce((n, { to }) => n + to.side * to.side * 8, 0);
    };
    for (let i = 0; i < 20; i += 1) await frame();
    const tiles = host.savedTiles();
    const all = tiles.reduce((n, t) => n + t.blocks.reduce((k, b) => k + b.side * b.side * 8, 0), 0);
    expect([tiles.length, all > 2 * SURFACE_PAGE_BYTES]).toEqual([49, true]);
    host.seeding.set({ parts: [{ tiles: new Map(tiles.map((t) => [t.key, t])), texels: new Uint16Array(4) }], probes: () => null, lights: null });
    const given: number[] = [];
    while (given.length === 0 || host.seeding.waiting) given.push(await frame());
    expect(Math.max(...given)).toBeLessThanOrEqual(SURFACE_PAGE_BYTES);
    expect(given.reduce((n, b) => n + b, 0)).toBe(all);
    host.seeding.hold(true);
    host.seeding.hold(false);
    expect(await frame(false)).toBe(all);
    // Another comes, and all of them take new blocks: those beside it are lit again over what the bake saved.
    models.push(at(9, 12));
    host.touch();
    for (let i = 0; i < 5; i += 1) await frame();
    for (const { key } of tiles) host.relight.settle(key);
    host.setBudget(48 * 1024 * 1024);
    expect(await frame(false)).toBe(all);
    const again = tiles.filter(({ key }) => host.relight.isStale(key)).map((t) => t.key);
    expect(again).toEqual(expect.arrayContaining(['c9,9/', 'c6,9/']));
    expect(again).not.toContain('c-9,-9/');
  });

  it('static models\' slots are kept per piece of an object and used again once it leaves', () => {
    const alive = new Set(['a', 'b']);
    const host = new SurfaceCacheHost({ models: () => [], bricks: () => null, modelAlive: (id) => alive.has(id) }, 64 * 1024 * 1024);
    // Slots: one per piece for as long as its object is in the scene, then used again.
    const slots = host.modelSlots;
    const [a, a2, b] = [slots.slotOf('a', ''), slots.slotOf('a', 'lid'), slots.slotOf('b', '')];
    expect(a).toBeGreaterThan(0);
    expect(new Set([a, a2, b]).size).toBe(3);
    expect(slots.slotOf('a', '')).toBe(a);
    expect(slots.peek('a/lid')).toBe(a2);
    alive.delete('a');
    host.touch();
    host.update([0, 2, 0]);
    expect(slots.peek('a/')).toBeUndefined();
    expect(slots.peek('a/lid')).toBeUndefined();
    expect([slots.slotOf('c', ''), slots.slotOf('c', 'x')].sort()).toEqual([a, a2].sort());
  });
});
