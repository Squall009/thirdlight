/**
 * A plant's far levels and the wind's reach: a level of a stored-copies set every vertex of which is drawn past its
 * foliage material's `windDistance` builds no wind term in its program (WGSL built, no GPU), a level drawn on both
 * sides of the reach keeps it, and the impostor's program has none. The set's draws are marked where the frame and the
 * program warmer mark them (`onBeforeRender`, the warm draw's `wanted`), and the programs are read from three's
 * builds: the wind term is the sway's two sines and the reach's fade (a smoothstep) in the vertex stage, and the
 * wind field's samples there.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { lodLevelOf } from '@thirdlight/shared';
import { INSTANCE_FLOATS } from '@thirdlight/project-model';

import { buildGpuCopySet, type GpuCopySetHandle } from './copies-gpu';
import { COPY_LEVEL_FADE_S, packCopyState, selectCopy, unpackCopyState, type CopySelection } from './copy-rows-rule';
import { beforeProgram } from './draw-hooks';
import { impostorMesh, type ImpostorAtlas } from './impostor';
import { LodTuning } from './lod-switch';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { litScene, wgslOf, wgslRenderer } from './test-wgsl';
import type { ModelInstance } from './visual';
import { LEVEL_FADE_APPROACH_M, LEVEL_FADE_APPROACH_SPEED_M_S, levelNearestMetres, standsStill, WIND_REACH_KEY, WIND_STILL_ATTRIBUTE } from './wind-reach';

const leaves = (windDistance: number): MaterialDefLike => ({ materialId: 'leaves', name: 'leaves', shader: 'foliage', params: { windDistance }, textures: {} }) as unknown as MaterialDefLike;

/** The wind's work in a program's vertex stage: the sway's sines, the reach's fade, the vertex stage's texture samples. */
function windWork(wgsl: string): { sines: number; fades: number; samples: number } {
  const vertex = wgsl.split('@fragment')[0]!;
  const count = (re: RegExp): number => (vertex.match(re) ?? []).length;
  return { sines: count(/\bsin\(/g), fades: count(/\bsmoothstep\(/g), samples: count(/\btextureSampleLevel\(/g) };
}

/** A model of three levels switching at 30 and 120 (level units at scale 1), each a box, wearing a file material. */
function tree(): ModelInstance {
  const root = new THREE.Group();
  const lod = new THREE.LOD();
  [0, 30, 120].forEach((d, i) => lod.addLevel(new THREE.Mesh(new THREE.BoxGeometry(1 - i * 0.1, 1, 1), new THREE.MeshStandardMaterial()), d));
  root.add(lod);
  return { glbRoot: root } as unknown as ModelInstance;
}

/** `n` copies 3 m apart along x, scale `scale(i)`. */
function copies(n: number, scale = (_i: number): number => 1): Float32Array {
  const f = new Float32Array(n * INSTANCE_FLOATS);
  for (let i = 0; i < n; i++) {
    const o = i * INSTANCE_FLOATS;
    f[o] = i * 3;
    f[o + 6] = 1;
    f[o + 7] = f[o + 8] = f[o + 9] = scale(i);
  }
  return f;
}

/** An impostor quad over a stand-in atlas (no bake: its program is what is read). */
function impostor(): THREE.Mesh {
  const target = new THREE.RenderTarget(16, 16, { count: 2 });
  const atlas = { albedo: target.textures[0], normals: target.textures[1], target, frames: 8, center: new THREE.Vector3(0, 0.5, 0), radius: 0.9 } as unknown as ImpostorAtlas;
  return impostorMesh(atlas, 'tree');
}

/** A set of the tree dressed with the leaves (reach `windDistance`), marked as the program warmer marks it; each draw's level and program. */
function built(windDistance: number, opts: { tuning?: LodTuning; scale?: (i: number) => number; impostor?: boolean; warmed?: boolean } = {}): { set: GpuCopySetHandle; programs: () => string[]; still: () => boolean[]; dispose: () => void } {
  const lib = createMaterialLibrary({ loadTexture: async () => null });
  lib.setMaterials([leaves(windDistance)]);
  const tuning = opts.tuning ?? new LodTuning();
  // The impostor joins the levels at a screen size (here: past the tree's last switch).
  const imp = opts.impostor === true ? { impostor: { mesh: impostor(), size: 0.001 } } : {};
  const set = buildGpuCopySet(tree(), copies(4, opts.scale), 4, 'woods', { tuning, lodPerCopy: true, ...imp });
  // Dressed as a stored set is (an impostor's quad keeps its own material).
  for (const m of set.meshes) if (!(m.material as THREE.Material).name.startsWith('impostor:')) lib.apply(m, { '*': 'leaves' });
  if (opts.warmed !== false) set.warmDraw(new Set()).wanted();
  const scene = litScene();
  scene.add(set.group);
  const renderer = wgslRenderer();
  return {
    set,
    programs: () => set.meshes.map((m) => wgslOf(renderer, scene, m)),
    still: () => set.meshes.map((m) => m.geometry.hasAttribute(WIND_STILL_ATTRIBUTE)),
    dispose: () => (set.dispose(), lib.dispose()),
  };
}

describe('the nearest a plant\'s level is drawn', () => {
  const at = { switchAt: 120, smallestScale: 1, largestScale: 1, modelReach: 0, slack: 0 };

  const fade = LEVEL_FADE_APPROACH_M;

  it('is its switch times the smallest copy, less the hysteresis share, times the LOD bias, less the fade\'s way', () => {
    expect(fade).toBeCloseTo((COPY_LEVEL_FADE_S + 1 / 30) * LEVEL_FADE_APPROACH_SPEED_M_S, 9);
    expect(levelNearestMetres(at, 1, 0)).toBe(120 - fade);
    expect(levelNearestMetres(at, 1, 0.1)).toBeCloseTo(108 - fade, 9);
    expect(levelNearestMetres({ ...at, smallestScale: 0.5 }, 1, 0)).toBe(60 - fade);
    expect(levelNearestMetres(at, 2, 0)).toBe(240 - fade);
  });

  it('less the model\'s reach at the largest copy and a block\'s slack; a first level, or no copy, from the eye', () => {
    expect(levelNearestMetres({ ...at, modelReach: 5, largestScale: 2, slack: 10 }, 1, 0)).toBe(100 - fade);
    expect(levelNearestMetres({ ...at, switchAt: 0 }, 1, 0)).toBe(0);
    expect(levelNearestMetres({ ...at, smallestScale: 0 }, 1, 0)).toBe(0);
    expect(levelNearestMetres({ ...at, switchAt: 10, modelReach: 50 }, 1, 0)).toBe(0);
  });

  it('is never reached by the shared level rule, nor by a level left fading out as the camera closes in', () => {
    // Three levels switching at 60 and 200 (level units at scale 1), copies 0.6–1.4, the project's bias and share.
    const switches = [0, 60, 200];
    const bias = 1.5;
    const hysteresis = 0.1;
    const smallest = 0.6;
    for (const k of [1, 2]) {
      const nearest = levelNearestMetres({ switchAt: switches[k]!, smallestScale: smallest, largestScale: 1.4, modelReach: 0, slack: 0 }, bias, hysteresis);
      expect(nearest).toBeGreaterThan(0);
      // The rule (`lodLevelOf`, the pass's own steps) at every distance under it, whatever the copy draws now.
      for (let m = 0; m < nearest; m += 0.25) for (const current of [-1, 0, 1, 2]) for (const scale of [smallest, 1, 1.4]) expect(lodLevelOf(switches, m / bias, scale, current, hysteresis)).toBeLessThan(k);
      // The pick with its cross-fade, the camera closing in on the smallest copy at the speed allowed, 30 picks a second:
      // the level, drawn or left, is listed no nearer than that.
      const sel: CopySelection = { switches, culls: false, toDistance: 1 / bias, hysteresis, worldScale: 1, density: null, nearReach: null, ungrouped: false, levels: [true, true, true] };
      const dt = 1 / 30;
      let state = packCopyState(-1, -1, 0);
      let nearestListed = Infinity;
      for (let m = 600; m > 0; m -= LEVEL_FADE_APPROACH_SPEED_M_S * dt) {
        const pick = selectCopy(sel, m, smallest, 0, true, state, dt);
        state = pick.state;
        if (pick.levels.some(([level]) => level === k)) nearestListed = Math.min(nearestListed, m);
      }
      expect(unpackCopyState(state).level).toBe(0);
      expect(nearestListed).toBeGreaterThanOrEqual(nearest);
      // Before the fade's way was allowed for, the level left was listed inside the nearest then worked out.
      expect(nearestListed).toBeLessThan(nearest + LEVEL_FADE_APPROACH_M);
    }
  });

  it('a draw stands still only when it wears foliage and every foliage material reaches nearer', () => {
    const foliage = (r: number): THREE.Material => Object.assign(new THREE.MeshStandardMaterial(), { userData: { [WIND_REACH_KEY]: r } });
    const plain = new THREE.MeshStandardMaterial();
    expect(standsStill([foliage(40)], 40)).toBe(true);
    expect(standsStill([foliage(40)], 39.9)).toBe(false);
    expect(standsStill([foliage(0)], 1e6)).toBe(false);
    expect(standsStill([plain], 1e6)).toBe(false);
    expect(standsStill([plain, foliage(40)], 100)).toBe(true);
    expect(standsStill([foliage(40), foliage(200)], 100)).toBe(false);
  });
});

describe('a plant\'s levels past the wind\'s reach build no wind term', () => {
  it('a level wholly past the reach builds none; a level drawn on both sides of it keeps the term and its fade', () => {
    // Reach 40 m: level 1 from 27 m (30 less the 10 % hysteresis, less the box's reach), level 2 from about 107 m.
    const b = built(40);
    expect(b.still()).toEqual([false, false, true]);
    const [near, straddles, far] = b.programs().map(windWork);
    expect(near).toMatchObject({ sines: 2, fades: 1 });
    expect(straddles).toEqual(near);
    expect(far).toMatchObject({ sines: 0, fades: 0 });
    // The wind field's samples are gone with it (the copies' own reads stay).
    expect(far!.samples).toBeLessThan(near!.samples);
    b.dispose();
  });

  it('the impostor\'s program has no wind term, and its quad is never marked (it wears no foliage)', () => {
    const b = built(40, { impostor: true });
    const programs = b.programs();
    const quads = b.set.meshes.map((m) => (m.material as THREE.Material).name.startsWith('impostor:'));
    expect(quads.filter(Boolean)).toHaveLength(1);
    const q = quads.indexOf(true);
    expect(b.still()[q]).toBe(false);
    expect(windWork(programs[q]!)).toMatchObject({ sines: 0, fades: 0 });
    // The model's levels before it keep the term (the impostor takes over past the tree's own last switch).
    for (let i = 0; i < programs.length; i++) if (i !== q && !b.still()[i]) expect(windWork(programs[i]!).sines).toBe(2);
    b.dispose();
  });

  it('wind everywhere (a reach of 0) keeps the term on every level', () => {
    const b = built(0);
    expect(b.still()).toEqual([false, false, false]);
    for (const p of b.programs()) expect(windWork(p)).toMatchObject({ sines: 2, fades: 1 });
    b.dispose();
  });

  it('a level is marked before a program is looked for ahead of its first draw (the mark keys it)', () => {
    const b = built(40, { warmed: false });
    expect(b.still()).toEqual([false, false, false]);
    for (const m of b.set.meshes) beforeProgram(m, b.set.group.parent!);
    expect(b.still()).toEqual([false, false, true]);
    b.dispose();
  });

  it('a reach past the far level keeps it swaying; a small copy brings the level nearer and keeps the term', () => {
    const wide = built(150);
    expect(wide.still()).toEqual([false, false, false]);
    wide.dispose();
    // One copy at a third of the size switches at a third of the distance (about 35 m): within the reach.
    const small = built(40, { scale: (i) => (i === 2 ? 1 / 3 : 1) });
    expect(small.still()).toEqual([false, false, false]);
    small.dispose();
    // A copy shrunk to nothing (hidden) draws no vertex: it does not bring the level nearer.
    const hidden = built(40, { scale: (i) => (i === 2 ? 0 : 1) });
    expect(hidden.still()).toEqual([false, false, true]);
    hidden.dispose();
  });

  it('a change of the project\'s LOD bias that brings the level within the reach gives its program the term back', () => {
    const tuning = new LodTuning();
    const b = built(40, { tuning });
    expect(windWork(b.programs()[2]!).sines).toBe(0);
    // A third of the bias: level 2 from about 35 m, inside the reach (as the frame marks it, before the draw).
    tuning.set({ bias: 1 / 3 });
    const far = b.set.meshes[2]!;
    far.onBeforeRender(null as never, null as never, new THREE.PerspectiveCamera(), far.geometry, far.material as THREE.Material, null as never);
    expect(b.still()[2]).toBe(false);
    expect(windWork(b.programs()[2]!)).toMatchObject({ sines: 2, fades: 1 });
    b.dispose();
  });
});
