/**
 * Voxel worlds lit without the light volume (the low tier, or a level's `voxelLight: 'off'`): the flat term's
 * stand-in under a roof, its parts on the page and the store a level chooses.
 *
 * - The read's twin with no volume (weight 0 everywhere: `volumeSurfaceAmbient`, the cover `SunField.coveredAt` on a
 *   real sun field, no GPU) on the bench room standing in a street: the room's floor, walls and ceiling take the tier's
 *   indoor share of the flat ambient, the street and the house's outer walls all of it.
 * - The stand-in on a page (`VoxelIndoorTerm`): its light in the scene with the tier's share and the ambient and
 *   hemisphere lights held while the volume is not the store, all of it taken out (and let go) when it is.
 * - The store a page's voxel worlds are lit by (`VoxelWorldDraws` on a WebGPU renderer), each frame: the tier's, with a
 *   level's `voxelLight` over it; the stand-in only where a voxel world is drawn and no volume lights it.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { LIGHTING_TIER_SETTINGS, type QualityLevelConfig } from '@thirdlight/project-model';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import { SkyColumns } from '@thirdlight/voxel';

import { isProbeHeld } from './probe-lighting';
import { VoxelIndoorLight, VoxelIndoorTerm } from './voxel-indoor-light';
import { VOLUME_STAND_IN_REACH_M, volumeSurfaceAmbient } from './voxel-light-volume-layout';
import { benchRoomSolid } from './voxel-light-volume-room-fixture';
import { SunField, type SunFieldRenderer } from './voxel-sun-field';
import type { VoxelTextureResidency } from './voxel-world-looks';
import { VoxelWorldDraws } from './voxel-world-draws';

const EDGE = 32;
const VOXEL_M = 0.5;
const DIR = new THREE.Vector3(0.3, -1, 0.2).normalize();
const LOW_SHARE = LIGHTING_TIER_SETTINGS.low.voxelLightVolume.indoorShare;

/** The sky heights of the bench room in a street: a column's top is one above its highest solid cell (the street's ground: 0). */
function benchSkies(): SkyColumns {
  const s = new SkyColumns(EDGE);
  const wires = [];
  for (let cx = -4; cx <= 4; cx++) for (let cz = -4; cz <= 4; cz++) {
    const h = new Int16Array(EDGE * EDGE);
    for (let x = 0; x < EDGE; x++) for (let z = 0; z < EDGE; z++) {
      let top = 0;
      for (let y = 12; y >= 0; y--) if (benchRoomSolid(cx * EDGE + x, y, cz * EDGE + z)) {
        top = y + 1;
        break;
      }
      h[x * EDGE + z] = top;
    }
    wires.push({ cx, cz, heights: h });
  }
  s.apply(wires);
  return s;
}

const renderer: SunFieldRenderer = { compute: () => undefined, copyTextureToTexture: () => undefined } as unknown as SunFieldRenderer;

describe('voxel worlds lit without the volume', () => {
  it('the read with no volume takes the indoor share in the bench room and the whole flat term in the street', () => {
    const sky = benchSkies();
    const f = new SunField(EDGE, VOXEL_M, () => [sky]);
    f.setSteps(12);
    f.follow(2, 2.5, DIR, 100, 0);
    for (let n = 0; (f.near.waiting > 0 || f.far.window.waiting > 0) && n < 10_000; n++) f.frame(() => true, renderer);
    const flat = [0.9, 1, 1.1];
    const none = { light: [0, 0, 0], weight: 0 };
    const ambient = (p: number[], n: number[], eye: number[]): number[] => volumeSurfaceAmbient(none, flat, f.coveredAt(p, n, eye, VOLUME_STAND_IN_REACH_M), LOW_SHARE, CPU_SCALAR_OPS);
    const dim = flat.map((c) => c * LOW_SHARE);
    // The room is x 0 … 4, y 0 … 2.5, z 0 … 5 m: its floor, back wall, side wall, ceiling and the sill under its window.
    const inside: Array<[number[], number[]]> = [[[1.3, 0, 2.2], [0, 1, 0]], [[3.6, 0, 4.6], [0, 1, 0]], [[2.2, 1.2, 5], [0, 0, -1]], [[4, 1.1, 3.3], [-1, 0, 0]], [[2.6, 2.5, 1.7], [0, -1, 0]], [[0.2, 0, 2.4], [0, 1, 0]]];
    for (const eye of [[2, 1.6, 2.5], [12, 1.6, 12]]) {
      for (const [p, n] of inside) expect(ambient(p, n, eye), `${p} from ${eye}`).toEqual(dim.map((c) => expect.closeTo(c, 12)));
      // The street round it and the house's outer walls (taken two columns off their face, past the eaves): the flat term whole.
      const outside: Array<[number[], number[]]> = [[[10, 0, 10], [0, 1, 0]], [[-6, 0, 2], [0, 1, 0]], [[4.5, 1, 2], [1, 0, 0]], [[2, 1, -0.5], [0, 0, -1]]];
      for (const [p, n] of outside) expect(ambient(p, n, eye), `${p} from ${eye}`).toEqual(flat);
    }
  });

  it('puts the stand-in in the scene with the share and holds the flat lights while on; takes it out and lets them go when off', () => {
    const scene = new THREE.Scene();
    const amb = new THREE.AmbientLight(0xffffff, 1);
    const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1);
    const sun = new THREE.DirectionalLight(0xffffff, 3);
    scene.add(amb, hemi, sun);
    const term = new VoxelIndoorTerm();
    term.frame(scene, true, LOW_SHARE);
    const lights = (): VoxelIndoorLight[] => scene.children.filter((o): o is VoxelIndoorLight => (o as Partial<VoxelIndoorLight>).isVoxelIndoorLight === true);
    expect(lights()).toHaveLength(1);
    expect(lights()[0]!.indoorShare.value).toBe(LOW_SHARE);
    expect([isProbeHeld(amb), isProbeHeld(hemi), isProbeHeld(sun)]).toEqual([true, true, false]);
    // A later frame: the same light, the share followed; a hemisphere light added is held too.
    const late = new THREE.HemisphereLight();
    scene.add(late);
    term.frame(scene, true, 0.5);
    expect(lights()).toHaveLength(1);
    expect(lights()[0]!.indoorShare.value).toBe(0.5);
    expect(isProbeHeld(late)).toBe(true);
    // One that joins between the frame's share and the programs built after it: held without another frame.
    const later = new THREE.AmbientLight();
    scene.add(later);
    term.holdAgain();
    expect(isProbeHeld(later)).toBe(true);
    // Off (the volume lights the worlds, or none is drawn): out, every held light let go.
    term.frame(scene, false, LOW_SHARE);
    expect(lights()).toHaveLength(0);
    expect(term.current).toBeNull();
    expect([amb, hemi, late, later].some(isProbeHeld)).toBe(false);
    term.holdAgain();
    expect(isProbeHeld(later)).toBe(false);
    term.frame(scene, true, LOW_SHARE);
    expect(lights()).toHaveLength(1);
    term.drop();
    expect(lights()).toHaveLength(0);
  });

  it('lights a page by the volume or without it as the level says, each frame: the tier, a level\'s voxelLight over it; the stand-in only without the volume and with a world drawn', () => {
    const scene = new THREE.Scene();
    let level: QualityLevelConfig = { id: 'low', lighting: 'low' };
    const residency = { level: () => level } as unknown as VoxelTextureResidency;
    const gpu = { backend: { isWebGPUBackend: true, device: {} } };
    const draws = new VoxelWorldDraws({ lighting: true, scene: () => scene, renderer: () => gpu as never, report: () => undefined, residency });
    const frame = (): void => draws.lights.frame();
    const standIn = (): number => scene.children.filter((o) => (o as Partial<VoxelIndoorLight>).isVoxelIndoorLight === true).length;
    const cases: Array<[QualityLevelConfig, 'volume' | 'off']> = [
      [{ id: 'low', lighting: 'low' }, 'off'],
      [{ id: 'low', lighting: 'low', voxelLight: 'volume' }, 'volume'],
      [{ id: 'medium', lighting: 'medium' }, 'volume'],
      [{ id: 'medium', lighting: 'medium', voxelLight: 'off' }, 'off'],
      [{ id: 'high', lighting: 'high', voxelLight: 'off' }, 'off'],
      [{ id: 'high', lighting: 'high' }, 'volume'],
    ];
    // No voxel world drawn yet (no sun field): the store follows the level, no stand-in.
    for (const [l, store] of cases) {
      level = l;
      frame();
      expect(draws.lightStore.current, JSON.stringify(l)).toBe(store);
      expect(standIn()).toBe(0);
    }
    // A world drawn (its sun field made): the stand-in wherever the volume is not the store.
    (draws.lights as { sun: unknown }).sun = { dispose: () => undefined, setTier: () => undefined, frame: () => undefined };
    for (const [l, store] of cases) {
      level = l;
      frame();
      expect(draws.lightStore.current, JSON.stringify(l)).toBe(store);
      expect(standIn(), JSON.stringify(l)).toBe(store === 'off' ? 1 : 0);
    }
    draws.dispose();
    expect(standIn()).toBe(0);
  });
});
