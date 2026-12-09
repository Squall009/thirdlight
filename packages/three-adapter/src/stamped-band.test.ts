/**
 * Stamped scene models in the band past the detail ring, through a real render graph and its real fader: a model whose
 * chunk flips between the model and the cells fades in time (a fade copy thinned by the share gone, for the fade time
 * and not after), a model near its end by size dithers out over the end's last share and is drawn nowhere past it, and
 * a model keeps its last level past its own cull distance inside the band. The mask is a stand-in answering one level
 * for every chunk (the real mask's own proof is stamped-draw-cut-levels.test.ts). Counts, not pixels.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { DEFAULT_QUALITY_LEVELS, objectDrawEndM, resolveVoxelWorld } from '@thirdlight/project-model';

import { LOD_CULL_LEVEL_KEY } from './lod-switch';
import type { SceneAdapterModels } from './models';
import { PartFades } from './part-fades';
import { RenderGraph } from './render-graph';
import { applyStampedCut, StampedDrawCut, type VoxelDrawnLevels } from './stamped-draw-cut';

const LOW = DEFAULT_QUALITY_LEVELS.find((l) => l.id === 'low')!;
const WORLD = { world: 'w' };
const DRAW = resolveVoxelWorld(WORLD, LOW).draw;
const MODELS = { assets: [{ assetId: 'tree', version: 1, sourceDigest: 'a'.repeat(64), stamped: true }], animation: [] } as unknown as SceneAdapterModels;

/** A mask answering `level.now` for every chunk of the world. */
function mask(): { levels: VoxelDrawnLevels; now: number | null } {
  const m = { now: 1 as number | null, levels: null as unknown as VoxelDrawnLevels };
  m.levels = { at: (w) => (w === 'w' ? m.now : undefined), version: () => 0 };
  return m;
}

interface Bench {
  readonly scene: THREE.Scene;
  readonly graph: RenderGraph;
  readonly cut: StampedDrawCut;
  readonly fades: PartFades;
  readonly mesh: THREE.Mesh;
  /** Whether the model's mesh is in the scene itself, and the fade its copy draws at (undefined: no copy). */
  state(): { listed: boolean; copy: number | undefined };
}

/** One stamped model `heightM` tall at (x, 0, 0), its mesh wrapped in `wrap` (a LOD, say) before it is shown. */
function bench(x: number, heightM: number, wrap: (mesh: THREE.Mesh) => THREE.Object3D = (m) => m): Bench {
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => false);
  const fades = new PartFades();
  scene.add(fades.group);
  graph.setFader(fades);
  const cut = new StampedDrawCut();
  graph.addEntity('world', null);
  cut.realized({ id: 'world', components: { voxelWorld: WORLD } }, 'main');
  graph.addEntity('tree', null);
  graph.world.setLocal('tree', [x, 0, 0], [0, 0, 0, 1], [1, 1, 1]);
  // Its height in its geometry (a scale would move its LOD switches out with it).
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, heightM, 1).translate(0, heightM / 2, 0), new THREE.MeshStandardMaterial());
  graph.nodeFor('tree')!.add(wrap(mesh));
  cut.realized({ id: 'tree', static: true, components: { model: { asset: { assetId: 'tree' } } } }, 'main');
  graph.update();
  return { scene, graph, cut, fades, mesh, state: () => ({ listed: scene.children.includes(mesh), copy: fades.fadeOf(mesh) }) };
}

/** One frame: the cut for a camera at (x, 0) at `nowS`, then the LOD picks (as the adapter's frame runs them). */
function frame(b: Bench, camX: number, levels: VoxelDrawnLevels, nowS: number): void {
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(camX, 1.7, 0);
  applyStampedCut(b.cut, b.graph, MODELS, LOW, camera, levels, nowS);
  b.graph.updateLods(camera);
}

describe('stamped scene models in the band', () => {
  it('fades a model whose chunk flips to its cells out over the fade time, and back in when they give way: a fade term for the fade time and none after', () => {
    const b = bench(100, 20);
    const m = mask();
    frame(b, 0, m.levels, 10);
    // On a level-1 chunk inside its end: the model whole, no copy.
    expect(b.state()).toEqual({ listed: true, copy: undefined });
    expect(b.cut.counts).toMatchObject({ drawn: 1, fading: 0 });
    // The node goes to the far field (its cells drawn): the model is still whole at the flip, then thins.
    m.now = null;
    frame(b, 0, m.levels, 20);
    expect(b.state()).toEqual({ listed: true, copy: undefined });
    const half = 20 + DRAW.fadeS / 2;
    frame(b, 0, m.levels, half);
    expect(b.state().listed).toBe(false);
    expect(b.state().copy).toBeCloseTo(0.5, 5);
    expect(b.cut.counts.fading).toBe(1);
    expect(b.fades.drawn).toBe(1);
    // Past the fade time: drawn nowhere, no fade term, no copy.
    frame(b, 0, m.levels, 20 + DRAW.fadeS + 0.01);
    expect(b.state()).toEqual({ listed: false, copy: undefined });
    expect(b.cut.counts).toMatchObject({ drawn: 0, cut: 1, fading: 0 });
    frame(b, 0, m.levels, 30);
    expect(b.cut.fades.size).toBe(0);
    // The cells give way (level 1 again): from nothing, to half at half the time, whole after.
    m.now = 1;
    frame(b, 0, m.levels, 40);
    expect(b.state()).toEqual({ listed: false, copy: undefined });
    frame(b, 0, m.levels, 40 + DRAW.fadeS / 4);
    expect(b.state().copy).toBeCloseTo(0.75, 5);
    // Flipped back out in the middle of coming in: it leaves from where it had come (a quarter present), no jump.
    m.now = null;
    frame(b, 0, m.levels, 40 + DRAW.fadeS / 4);
    expect(b.state().copy).toBeCloseTo(0.75, 5);
    frame(b, 0, m.levels, 40 + DRAW.fadeS / 4 + DRAW.fadeS / 8);
    expect(b.state().copy).toBeCloseTo(0.875, 5);
    m.now = 1;
    frame(b, 0, m.levels, 50);
    frame(b, 0, m.levels, 50 + DRAW.fadeS + 0.01);
    expect(b.state()).toEqual({ listed: true, copy: undefined });
    expect(b.cut.counts).toMatchObject({ drawn: 1, fading: 0 });
    // A level-0 chunk never fades it, at any time.
    m.now = 0;
    for (const t of [60, 60.1, 61]) {
      frame(b, 0, m.levels, t);
      expect(b.state(), `t ${t}`).toEqual({ listed: true, copy: undefined });
    }
  });

  it('dithers a model out over the last share of its end by size and draws it nowhere past it', () => {
    const heightM = 1.5;
    const end = objectDrawEndM(heightM, DRAW);
    expect(end).toBeGreaterThan(DRAW.detailM);
    expect(end).toBeLessThan(DRAW.bandEndM);
    const b = bench(0, heightM);
    const m = mask();
    // The camera walked away from it along x, every 0.5 m (the clock still: no flip, the mask says level 1 throughout).
    const rows: Array<{ d: number; listed: boolean; copy: number | undefined }> = [];
    for (let d = DRAW.detailM; d <= DRAW.bandEndM; d += 0.5) {
      frame(b, -d, m.levels, 5);
      rows.push({ d, ...b.state() });
    }
    const start = end * (1 - DRAW.fadeBandShare);
    for (const r of rows) {
      if (r.d < start - 1e-6) expect(r, `${r.d} m`).toMatchObject({ listed: true, copy: undefined });
      else if (r.d >= end) expect(r, `${r.d} m`).toMatchObject({ listed: false, copy: undefined });
      else {
        // Thinning: drawn only by its copy, its share gone the distance into the band.
        expect(r.listed, `${r.d} m`).toBe(false);
        expect(r.copy, `${r.d} m`).toBeCloseTo((r.d - start) / (end - start), 5);
      }
    }
    expect(rows.filter((r) => r.copy !== undefined).length).toBeGreaterThan(5);
    expect(rows.filter((r) => !r.listed && r.copy === undefined).length).toBeGreaterThan(5);
    // On a level-0 chunk the end does not apply (its cells are never drawn there).
    m.now = 0;
    frame(b, -end - 10, m.levels, 5);
    expect(b.state()).toEqual({ listed: true, copy: undefined });
  });

  it('keeps a model at its last level past its own cull distance inside the band, and lets the cull stand without a mask', () => {
    // A model of two levels, culled at 40 m by its cull size (inside low's detail ring) (an empty last level), as `applyLodGroups` makes it.
    let coarse: THREE.Mesh | null = null;
    const lodOf = (mesh: THREE.Mesh): THREE.Object3D => {
      const lod = new THREE.LOD();
      lod.addLevel(mesh, 0);
      coarse = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
      lod.addLevel(coarse, 20);
      const none = new THREE.Group();
      none.userData[LOD_CULL_LEVEL_KEY] = true;
      lod.addLevel(none, 40);
      return lod;
    };
    const b = bench(0, 20, lodOf);
    const m = mask();
    const drawnLevel = (): number => (b.scene.children.includes(b.mesh) ? 0 : b.scene.children.includes(coarse!) ? 1 : -1);
    for (const [d, want] of [[10, 0], [30, 1], [45, 1], [100, 1], [170, 1]] as const) {
      frame(b, -d, m.levels, 5);
      expect(drawnLevel(), `${d} m in the band`).toBe(want);
    }
    // Past the band's end: its end (a 20 m model reaches the band's end), cut whole.
    frame(b, -DRAW.bandEndM - 1, m.levels, 5);
    expect(drawnLevel()).toBe(-1);
    // A world the page has no mask for: the cut by the detail ring, the model's own cull size stands inside it.
    const unmasked: VoxelDrawnLevels = { at: () => undefined, version: () => 0 };
    frame(b, -10, unmasked, 5);
    expect(drawnLevel()).toBe(0);
    expect(b.cut.keepLast.size).toBe(0);
    const near = new THREE.PerspectiveCamera();
    near.position.set(-(DRAW.detailM - 1), 1.7, 0);
    applyStampedCut(b.cut, b.graph, MODELS, LOW, near, unmasked, 5);
    b.graph.updateLods(near);
    expect(DRAW.detailM - 1).toBeGreaterThan(40);
    expect(drawnLevel()).toBe(-1);
  });
});
