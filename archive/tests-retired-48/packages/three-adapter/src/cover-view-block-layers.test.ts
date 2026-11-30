/**
 * Archived in 48.2 (block layers removed): cases moved out of cover-view.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { bakeCoverPoints, coverPointAt, type BlockChunk, type ScatterRule } from '@thirdlight/project-model';
import { COVER_DRAW_KEY, coverPointsPlacement, installCoverPlacement } from './cover-gpu';
import { coverPointKept, coverShare, planCover } from './cover-placement';
import { COVER_POINT_BLOCK, listCoverPointBlocks } from './cover-points-gpu';
import { CoverView } from './cover-view';
import { ProgramWarmer, type WarmDraw } from './program-warmer';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import { CullView } from './view-cull';
import type { ModelInstance } from './visual';

describe('cover-view.test.ts: block layers (retired)', () => {
  it('draws the chunks the reach meets from point sets, bakes them again round an edit, lets go of those the view left', async () => {
    const template = tuft();
    const listed = new Set<THREE.Object3D>();
    const cover = new CoverView({ template: () => template, place: (r, on) => void (on ? listed.add(r) : listed.delete(r)), tile: () => undefined, surface: () => null });
    cover.setTypes(TYPES);
    const { component, chunks } = layer();
    cover.setBlockLayer('layer', component, [0, 0, 0], chunks);
    const run = async (x: number, z: number, frames: number): Promise<void> => {
      for (let i = 0; i < frames; i++) {
        cover.update(view(x, z));
        await flush();
      }
    };
    // On the soil, 20 m in: the 16 chunks within 40 m (all soil) get their sets, about 2 points a m².
    await run(20, 20, 3);
    let g = cover.diagnostics().gpu!;
    expect(g.pointSets).toBe(16);
    expect(g.pointsPending).toBe(0);
    expect(g.points / (16 * 256 * 2)).toBeGreaterThan(0.9);
    expect(g.points / (16 * 256 * 2)).toBeLessThan(1.1);
    expect(g.draws).toBeGreaterThan(0);
    expect(g.candidates).toBeGreaterThan(0);
    expect(g.candidates % COVER_POINT_BLOCK).toBe(0);
    expect(listed.size).toBeGreaterThan(0);
    const before = g.points;
    // Chunk (0, 0) turned to rock: its old points stay drawn until its new set (none) arrives; the chunks round it are baked again too.
    cover.replaceBlockChunks('layer', [{ cx: 0, cz: 0, chunk: chunkOf(0, 0, 1) }]);
    expect(cover.diagnostics().gpu!.points).toBe(before);
    await run(20, 20, 2);
    g = cover.diagnostics().gpu!;
    expect(g.pointsPending).toBe(0);
    expect(before - g.points).toBeGreaterThan(400);
    expect(before - g.points).toBeLessThan(620);
    // The layer moved 8 m east: its draws stand at its new place.
    cover.setOrigin('layer', [8, 0, 0]);
    await run(20, 20, 2);
    expect(cover.diagnostics().gpu!.pointsPending).toBe(0);
    expect(listed.size).toBeGreaterThan(0);
    expect([...listed].map((r) => new THREE.Vector3().setFromMatrixPosition(r.matrixWorld).toArray())).toEqual([...listed].map(() => [8, 0, 0]));
    // Far off the layer: nothing listed, and the sets let go after a while.
    await run(600, 600, 400);
    g = cover.diagnostics().gpu!;
    expect(g.draws).toBe(0);
    expect(g.pointSets).toBe(0);
    expect(listed.size).toBe(0);
    cover.dispose();
  });
  it('keeps the rule\'s density near the eye and thins it with distance, each point drawn by one ring, every kept point listed', () => {
    const rule: ScatterRule = { id: 'm', asset: { assetId: 'tuft' }, density: 4, cover: true, coverDistance: 60, blocks: ['soil'] };
    const all = layer([rule]);
    const soil = { ...all, chunks: all.chunks.map((c) => chunkOf(c.cx, c.cz, 0)) };
    const grid = BlockGrid.from(soil.component, { entityId: 'l', chunks: soil.chunks });
    const surface = blockScatterSurface({ grid, types: new Map(TYPES.map((t) => [t.blockId, t])), origin: [0, 0, 0], topSubdivision: 1 });
    const plan = planCover(rule, 60, { distances: [0, 20], culls: false, radius: 0.3 }, 16);
    const eye: [number, number] = [64, 64];
    const kept: { x: number; z: number; ring: number }[] = [];
    for (let cz = 0; cz < 8; cz++) {
      for (let cx = 0; cx < 8; cx++) {
        const set = bakeCoverPoints(rule, surface, blockChunkRect([0, 0, 0], [1, 1, 1], cx, cz), [0, 0, 0]);
        plan.rings.forEach((ring, k) => {
          const out = new Float32Array(4 * 64);
          const n = listCoverPointBlocks(ring, { cx, cz, set, slots: [...Array(64).keys()] }, out, 0);
          let listed = 0;
          for (let i = 0; i < n; i++) listed += out[i * 4 + 1]!;
          for (let i = 0; i < set.count; i++) {
            const p = coverPointAt(set, i);
            if (!coverPointKept(p, ring, plan.thinning, eye)) continue;
            kept.push({ x: p.x, z: p.z, ring: k });
            // A kept point lies in the prefix the ring lists.
            expect(i).toBeLessThan(listed);
          }
        });
      }
    }
    const seen = new Set<string>();
    for (const p of kept) {
      const key = `${p.x.toFixed(4)},${p.z.toFixed(4)}`;
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
    const band = (a: number, b: number): number => kept.filter((p) => Math.hypot(p.x - eye[0], p.z - eye[1]) >= a && Math.hypot(p.x - eye[0], p.z - eye[1]) < b).length / (Math.PI * (b * b - a * a));
    const want = (a: number, b: number): number => {
      let sum = 0;
      for (let k = 0; k < 64; k++) {
        const d = a + ((k + 0.5) / 64) * (b - a);
        sum += rule.density * coverShare(plan.thinning, d) * d;
      }
      return sum / (((a + b) / 2) * 64);
    };
    for (const [a, b] of [[0, 15], [15, 30], [30, 42], [42, 52], [52, 57]] as const) expect(band(a, b) / want(a, b)).toBeGreaterThan(0.9), expect(band(a, b) / want(a, b)).toBeLessThan(1.1);
    expect(kept.every((p) => Math.hypot(p.x - eye[0], p.z - eye[1]) < 60)).toBe(true);
  });
  it("builds every ring's programs ahead of its first draw, and keeps its draws when the point texture grows", async () => {
    installCoverPlacement();
    const template = tuft();
    const listed = new Set<THREE.Object3D>();
    let wanted = 0;
    let idle = true;
    const warmer = new ProgramWarmer({ idle: () => idle, want: () => void (wanted += 1) });
    const handed: WarmDraw[] = [];
    // Dense enough that the sets near the layer outgrow the point texture's first size.
    const dense: ScatterRule = { ...GRASS, density: 8 };
    const cover = new CoverView({ template: () => template, place: (r, on) => void (on ? listed.add(r) : listed.delete(r)), tile: () => undefined, surface: () => null, warm: (w) => (handed.push(w), warmer.add(w)) });
    cover.setTypes(TYPES);
    const { component, chunks } = layer([dense]);
    cover.setBlockLayer('layer', component, [0, 0, 0], chunks);
    // Far from the layer: no ring reaches it, yet each ring's draws are made and handed over.
    cover.update(view(-400, -400));
    const rings = planCover(dense, 40, { distances: [0], culls: false, radius: 0.25 }, 16).rings.length;
    expect(handed.length).toBe(rings);
    expect(listed.size).toBe(0);
    // Held for the precompile: in the scene, shown, more than one copy (three keys such a draw by its mesh, as when it lists copies).
    idle = false;
    warmer.frame();
    expect(wanted).toBe(1);
    expect(listed.size).toBe(rings);
    const held = [...listed].flatMap((r) => r.children as THREE.Mesh[]);
    expect(held.every((m) => m.visible && (m as unknown as { count: number }).count > 1)).toBe(true);
    // Its WGSL builds as held (the program the precompile makes is the one the ring draws with).
    const scene = litScene();
    expect(wgslOf(wgslRenderer(), scene, held[0]!)).toMatch(/instance_index/);
    // The precompile ran: they go back to drawing nothing, out of the scene.
    idle = true;
    cover.update(view(-400, -400));
    warmer.frame();
    expect(listed.size).toBe(0);
    expect(held.every((m) => !m.visible)).toBe(true);
    expect(warmer.stats()).toEqual({ warmed: rings, waiting: 0 });
    // On the layer: its sets arrive (the point texture grows) and every ring draws with the draws built ahead.
    for (let i = 0; i < 4; i++) {
      cover.update(view(20, 20));
      await flush();
    }
    const g = cover.diagnostics().gpu!;
    expect(g.points).toBeGreaterThan(64 * COVER_POINT_BLOCK);
    const drawn = cover.meshes();
    expect(drawn.length).toBeGreaterThan(0);
    expect(drawn.every((m) => held.includes(m))).toBe(true);
    expect(handed.length).toBe(rings);
  });
});
