/**
 * Archived in 48.2 (block layers removed): cases moved out of dither-fade.test.ts, where they
 * tested block layers only. Kept as record; not run.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { andMask, ditherKeep, fadeCopy, fadeVariant, FadeVariants, nodeMaterialCopy, objectFade } from './dither-fade';
import { LIGHT_LAYERS_KEY } from './light-layers';
import { digestOf } from './material-graph';
import { graphDef, libraryScene, litScene, PLAIN_GRAPHS, SHADER_TYPE_MATERIALS, wgslOf, wgslRenderer } from './test-wgsl';

const LAYER: BlockLayerComponent = { cellSize: [1, 1, 1], bounds: { min: [0, 0, 0], max: [4, 4, 4] }, cutaway: { regions: [{ region: 'roof' }] } };

/** The cut-away's fade variant programs, as the cut-away built them with its own dither. */
const CUTAWAY_FADE_WGSL: Readonly<Record<string, string>> = {
  standard: '85049c98ebe1d477',
  textured: '60f7b504142ef008',
  blended: 'db133ececb250084',
  foliage: '6a6b6348891152e6',
  kit: 'c3e3871509113919',
  water: '89374c29fe539497',
  unlit: '23e9db8a77754b60',
  trim: '669e5f3c33425a2e',
  'graph-plain': '87bc55dcaff0968c',
  'graph-tinted': '2afac5ea80de690b',
  'graph-everySlot': 'e9917a1939f096ff',
  'graph-unlit': 'b7e4dde6adb833a2',
  'graph-customLit': 'ae4b029f16a24714',
  classicStandard: '85049c98ebe1d477',
  classicLambert: 'd7df11b05b06114c',
  classicBasic: 'ca48e854737ea7e3',
};

/** The cut-away's fade variant of each mesh's material (the one its precompile probe wears). */
function cutawayProbes(meshes: Record<string, THREE.Mesh>): Record<string, THREE.Mesh> {
  const probes: THREE.Object3D[] = [];
  const cut = new CutawayDrawing({ precompile: (o) => probes.push(o) });
  cut.setLayer('L', LAYER, new Map([['roof', [[0, 0, 0, 4, 4, 4]]]]), [0, 0, 0]);
  const out: Record<string, THREE.Mesh> = {};
  for (const [id, mesh] of Object.entries(meshes)) {
    probes.length = 0;
    cut.register('L', id, [{ mesh, zones: [0] }]);
    out[id] = probes[0] as THREE.Mesh;
  }
  return out;
}

/** The fragment stage of a mesh's WGSL. */
const fragmentOf = (wgsl: string): string => wgsl.slice(wgsl.indexOf('@fragment'));

describe('dither-fade.test.ts: block layers (retired)', () => {
  it('build the programs they built before the dither moved to its own module, on every material kind', async () => {
    const defs = [...SHADER_TYPE_MATERIALS, ...Object.entries(PLAIN_GRAPHS).map(([id, g]) => graphDef(`graph-${id}`, g))];
    const { scene, meshes } = await libraryScene(defs);
    const geo = new THREE.SphereGeometry(1, 8, 6);
    for (const [id, m] of [['classicStandard', new THREE.MeshStandardMaterial({ color: '#808080' })], ['classicLambert', new THREE.MeshLambertMaterial()], ['classicBasic', new THREE.MeshBasicMaterial()]] as const) {
      const mesh = new THREE.Mesh(geo, m);
      scene.add(mesh);
      meshes[id] = mesh;
    }
    const renderer = wgslRenderer();
    const now: Record<string, string> = {};
    for (const [id, probe] of Object.entries(cutawayProbes(meshes))) {
      expect(probe.userData.__tlCutawayFade).toBe(1);
      scene.add(probe);
      const wgsl = wgslOf(renderer, scene, probe);
      expect(fragmentOf(wgsl)).toContain('discard');
      now[id] = digestOf(wgsl);
    }
    expect(now).toEqual(CUTAWAY_FADE_WGSL);
  });
});
