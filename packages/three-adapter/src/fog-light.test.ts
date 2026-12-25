/**
 * The fog's lit term against its CPU reference (the same steps over numbers, `CPU_SCALAR_OPS`): the light a fog point
 * reads from the scene's lights (the bench's noon and night looks), a point in the sun field's shade (the real field's
 * composed windows and its CPU march) against one in the open, a gas drawn flat (`lit` 0) exactly as before fog took
 * light, glow added by the fog's opacity through the draw's blend, and the low tier's term (no light volume) reading
 * no volume. The programs' texture counts are voxel-texture-units.test.ts's.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';
import { describe, expect, it, vi } from 'vitest';
import { CPU_SCALAR_OPS } from '@thirdlight/shared';
import { SkyColumns } from '@thirdlight/voxel';

import { ClusterGpu } from './cluster-gpu';
import { ClusteredLights } from './cluster-lights';
import { ClusterTextures } from './cluster-pack';
import { buildPostPipeline, type PostPlan } from './environment-nodes';
import { stageTexturesOfMesh, wgslOf, wgslRenderer } from './test-wgsl';
import { fogClusterNodes, fogLampsNode } from './fog-lamps';
import { FOG_LAMBERT, fogFlatAmbient, fogLightKey, fogLightOf, fogLightSources, fogLightTerms, fogSunColour, gasLitColourOf, type FogPointLight } from './fog-light';
import { VoxelIndoorLight } from './voxel-indoor-light';
import { volumeReadFlag } from './voxel-light-volume-layout';
import { VoxelVolumeLight } from './voxel-light-volume-read';
import { SunField, SunFieldLight, type SunFieldRenderer } from './voxel-sun-field';

const o = CPU_SCALAR_OPS;
const EDGE = 32;
const VOXEL_M = 0.5;
/** The sun's light travelling east, down and a little south: shade falls east of a tower. */
const DIR = new THREE.Vector3(0.3, -1, 0.2).normalize();

/** The bench's two looks (tools/voxel-bench lighting-cameras.ts LIGHTING_PRESETS): its key light and ambient light. */
function look(night: boolean): THREE.Light[] {
  const key = night ? new THREE.DirectionalLight('#8899ff', 0) : new THREE.DirectionalLight('#ffffff', 1.2);
  key.castShadow = true;
  return [key, night ? new THREE.AmbientLight('#405070', 0.08) : new THREE.AmbientLight('#8090a8', 0.6)];
}

/** What a fog point in the open reads under `lights` (no field: the sun unshaded; no volume). */
function open(lights: THREE.Light[], shade = 1): FogPointLight {
  const s = fogLightSources(lights);
  return { sun: fogSunColour(s, new THREE.Color()).toArray(), shade, flat: fogFlatAmbient(s, new THREE.Color()).toArray(), covered: 0, indoorShare: 0.2, volume: null };
}

const sum = (c: readonly number[]): number => c[0]! + c[1]! + c[2]!;

/** A ground 2 m up everywhere over chunk columns −8 … 8 and a 30 m tower over chunk column (0, 0) (x and z 0 … 16 m). */
function towerSky(): SkyColumns {
  const s = new SkyColumns(EDGE);
  const wires = [];
  for (let cx = -8; cx <= 8; cx++) for (let cz = -8; cz <= 8; cz++) wires.push({ cx, cz, heights: new Int16Array(EDGE * EDGE).fill(cx === 0 && cz === 0 ? 60 : 4) });
  s.apply(wires);
  return s;
}

const noGpu: SunFieldRenderer = { compute: () => undefined, copyTextureToTexture: () => undefined };

describe('the fog\'s lit term', () => {
  it('reads the scene\'s key light and flat ambient: noon and night differ, a hidden light gives nothing, the shadow-casting light is the key', () => {
    const noon = fogLightOf(open(look(false)), o);
    const night = fogLightOf(open(look(true)), o);
    // Noon: the sun's white 1.2 and the ambient's blue-grey 0.6, through the Lambert factor.
    const amb = new THREE.Color('#8090a8');
    for (let c = 0; c < 3; c++) expect(noon[c]).toBeCloseTo((1.2 + amb.toArray()[c]! * 0.6) * FOG_LAMBERT, 6);
    // Night: no sun, the dim ambient alone; far darker, and bluer.
    expect(sum(night)).toBeLessThan(sum(noon) / 50);
    expect(night[2]).toBeGreaterThan(night[0]!);
    // A light scene-lights.ts turned off (hidden) lights no fog.
    const lights = look(false);
    lights.forEach((l) => (l.visible = false));
    expect(fogLightOf(open(lights), o)).toEqual([0, 0, 0]);
    // Two directional lights: the one casting the shadow is the key.
    const fill = new THREE.DirectionalLight('#ff0000', 5);
    const both = [fill, ...look(false)];
    expect(fogLightSources(both).key).toBe(both[1]);
    // A hemisphere light gives the mean of its sky and ground.
    const hemi = new THREE.HemisphereLight('#ffffff', '#000000', 2);
    expect(fogFlatAmbient(fogLightSources([hemi]), new THREE.Color()).toArray()).toEqual([1, 1, 1]);
  });

  it('a post pass follows the light objects the scene has now, looked for once a render; an in-scene draw keeps its build\'s', () => {
    const uniforms = (t: ReturnType<typeof fogLightTerms>) => [t.sun, t.toSun] as Array<{ value: { toArray(): number[] }; update(frame: { renderId: number }): void }>;
    let shining = look(false);
    let asked = 0;
    const live = uniforms(fogLightTerms(fogLightSources(shining), TSL.vec3(0), true, null, () => ((asked += 1), shining)));
    const kept = uniforms(fogLightTerms(fogLightSources(shining), TSL.vec3(0), true));
    const read = (of: typeof live, renderId: number): number[][] => of.map((u) => (u.update({ renderId }), u.value.toArray()));
    expect(read(live, 1)).toEqual([[1.2, 1.2, 1.2], [0, 1, 0]]);
    expect(asked).toBe(1);
    // Another sun object takes the place of the first (a turn of the lit programs): the pass is not built again for it.
    const evening = new THREE.DirectionalLight('#ff0000', 2);
    evening.position.set(3, 4, 0);
    evening.updateMatrixWorld();
    shining = [evening];
    expect(read(live, 1)[0]).toEqual([1.2, 1.2, 1.2]);
    expect(read(live, 2)[0]).toEqual([2, 0, 0]);
    read(live, 2)[1]!.forEach((v, i) => expect(v).toBeCloseTo([0.6, 0.8, 0][i]!, 9));
    expect(asked).toBe(2);
    expect(read(kept, 2)[0]).toEqual([1.2, 1.2, 1.2]);
  });

  it('a point in the sun field\'s shade (east of a tower, the field\'s own march) is darker than one in the open', () => {
    const f = new SunField(EDGE, VOXEL_M, () => [towerSky()]);
    f.setSteps(32);
    f.follow(0, 0, DIR, 100, 0);
    for (let i = 0; i < 10_000 && (f.near.waiting > 0 || f.far.window.waiting > 0); i++) f.frame(() => true, noGpu);
    const shaded = f.probe([17, 2.5, 8]).lit;
    const sunny = f.probe([-60, 2.5, -60]).lit;
    expect([shaded, sunny]).toEqual([0, 1]);
    const inShade = fogLightOf(open(look(false), shaded), o);
    const inSun = fogLightOf(open(look(false), sunny), o);
    expect(sum(inShade)).toBeLessThan(sum(inSun) / 2);
    // In the shade only the ambient is left.
    const amb = new THREE.Color('#8090a8').toArray();
    for (let c = 0; c < 3; c++) expect(inShade[c]).toBeCloseTo(amb[c]! * 0.6 * FOG_LAMBERT, 6);
    // Under a roof the flat term is the stand-in's share of it (the surfaces' cover and share).
    const roofed = fogLightOf({ ...open(look(false), 0), covered: 1 }, o);
    for (let c = 0; c < 3; c++) expect(roofed[c]).toBeCloseTo(inShade[c]! * 0.2, 6);
    f.dispose();
  });

  it('a gas with lit 0 draws exactly its flat colour, as before fog took light, by day and by night', () => {
    const colour = new THREE.Color('#dfe6ea').toArray();
    for (const night of [false, true]) expect(gasLitColourOf(colour, fogLightOf(open(look(night)), o), 0, 0, o)).toEqual(colour);
    // Lit 1 is its colour by the light; a half mixes the two.
    const light = fogLightOf(open(look(false)), o);
    const lit = gasLitColourOf(colour, light, 1, 0, o);
    const half = gasLitColourOf(colour, light, 0.5, 0, o);
    for (let c = 0; c < 3; c++) {
      expect(lit[c]).toBeCloseTo(colour[c]! * light[c]!, 9);
      expect(half[c]).toBeCloseTo((colour[c]! + lit[c]!) / 2, 9);
    }
  });

  it('glow adds glow × its colour by the fog\'s opacity (the draw\'s blend), at night too', () => {
    const colour = [0.9, 0.4, 0.1];
    const behind = [0.05, 0.05, 0.08];
    const light = fogLightOf(open(look(true)), o);
    const over = (rgb: number[], alpha: number): number[] => rgb.map((v, c) => v * alpha + behind[c]! * (1 - alpha));
    for (const alpha of [0, 0.3, 1]) {
      const plain = over(gasLitColourOf(colour, light, 1, 0, o), alpha);
      const glowing = over(gasLitColourOf(colour, light, 1, 2, o), alpha);
      for (let c = 0; c < 3; c++) expect(glowing[c]! - plain[c]!).toBeCloseTo(2 * colour[c]! * alpha, 9);
    }
  });

  it('the volume\'s light replaces the flat term by its weight (medium and high); low has none to read and keeps the flat term', () => {
    const base = open(look(false), 0);
    const volume = { light: [0.3, 0.6, 0.9], weight: 0.75 };
    const read = fogLightOf({ ...base, volume }, o);
    const flat = fogLightOf(base, o);
    for (let c = 0; c < 3; c++) expect(read[c]).toBeCloseTo((flat[c]! * 0.25 / FOG_LAMBERT + volume.light[c]! * 0.75) * FOG_LAMBERT, 9);
    // A read of weight 0 is the flat term.
    expect(fogLightOf({ ...base, volume: { light: [9, 9, 9], weight: 0 } }, o)).toEqual(flat);
    // Which lights a program finds: low's page has the stand-in and no volume; medium's and high's the volume.
    const tex = (): THREE.Texture => new THREE.DataTexture(new Uint32Array(4), 2, 2, THREE.RedIntegerFormat, THREE.UnsignedIntType);
    const field = new SunFieldLight(new SunField(EDGE, VOXEL_M, () => []));
    const low = fogLightSources([...look(false), field, new VoxelIndoorLight()]);
    const medium = fogLightSources([...look(false), field, new VoxelVolumeLight({ pool: tex(), indexTex: tex(), originNodes: [] }, volumeReadFlag(null))]);
    expect([low.volume, fogLightKey(low), fogLightKey(medium)]).toEqual([null, 'f-i', 'fv-']);
    // A page that reads no volume (`?surfaceRead=0`) builds its fog as low's.
    expect(fogLightKey(fogLightSources([field, new VoxelVolumeLight({ pool: tex(), indexTex: tex(), originNodes: [] }, volumeReadFlag('0'))]))).toBe('f--');
    field.field.dispose();
  });

  it('the fog volumes\' post pass reads the same term: the scene\'s lights handed in, the shade lines and the volume bound with the volume, none without', () => {
    const plan: PostPlan = { ao: null, fogVolumes: true, dof: null, bloom: null, grading: null, aa: 'none', displayBackground: null, samples: 0, upscale: null };
    const tex = (): THREE.Texture => new THREE.DataTexture(new Uint32Array(4), 2, 2, THREE.RedIntegerFormat, THREE.UnsignedIntType);
    const counts = (volume: boolean, clusters: { shadows: boolean; areas: boolean } | null = null): { fragment: number; names: string[]; fragmentBuffers: number } => {
      const r = wgslRenderer();
      // The shadow atlas's compare as the worst scene asks it (test-worst-scene.ts): the renderer is not initialised.
      (r as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false;
      const scene = new THREE.Scene();
      const field = new SunFieldLight(new SunField(EDGE, VOXEL_M, () => []));
      const lights: THREE.Object3D[] = [...look(false), field, volume ? new VoxelVolumeLight({ pool: tex(), indexTex: tex(), originNodes: [0, 1, 2, 3].map(() => TSL.uniform(new THREE.Vector3())) }, volumeReadFlag(null)) : new VoxelIndoorLight()];
      if (clusters !== null) lights.push(Object.assign(new ClusteredLights(new ClusterGpu(new ClusterTextures())), clusters, { layered: true, cookies: true, uncached: true }));
      // As the scene's last render left its lights node.
      (r.lighting.getNode(scene as never) as unknown as { setLights(l: unknown[]): void }).setLights(lights);
      let quad: THREE.Mesh | null = null;
      (r as unknown as { render(o: THREE.Object3D): void }).render = (o) => void (quad ??= o as THREE.Mesh);
      const camera = new THREE.PerspectiveCamera();
      const p = buildPostPipeline(r, scene, camera, plan);
      // With no volume there it rests.
      expect(p.passes).not.toContain('fogVolumes');
      p.update(camera, [{ min: [0, 0, 0], max: [1, 1, 1], color: '#ffffff', density: 1, falloff: 0.5, heightFalloff: 0 }]);
      expect(p.passes).toContain('fogVolumes');
      p.render();
      const c = stageTexturesOfMesh(r, new THREE.Scene(), quad!);
      if (clusters !== null) {
        // The lamps are summed before the light reads them: their loop stands ahead of the first read of the sum
        // (a term set up apart from the code gathering its point once put the loop after the read, so it gave none).
        const lines = wgslOf(r, new THREE.Scene(), quad!).split('\n');
        const loop = lines.findIndex((l) => l.includes('for ( var fogLamp'));
        const read = lines.findIndex((l) => /\btlFogLamps\b/.test(l) && !/^(var<private> )?tlFogLamps\b/.test(l.trim()));
        expect(loop).toBeGreaterThan(0);
        expect(read).toBeGreaterThan(loop);
      }
      p.dispose();
      field.field.dispose();
      return c;
    };
    const low = counts(false);
    const medium = counts(true);
    expect(low.names.filter((n) => n.includes('voxel sun shade lines'))).toHaveLength(1);
    // The volume's pool and index: two more.
    expect(medium.fragment - low.fragment).toBe(2);
    expect(medium.names.filter((n) => n.includes('DataTexture 2×2'))).toHaveLength(2);
    // With the local lights (fog-lamps.ts, read once a pixel at the same point): their lists a storage buffer, and the
    // shadow atlas whether a listed lamp casts or not (the stack is not built again when one does); never the light
    // tables (areas by their centre, no cookies).
    const lamps = counts(true, { shadows: false, areas: false });
    const shadowed = counts(true, { shadows: true, areas: true });
    console.log(`fog volumes' post program (fragment textures, storage buffers): low ${low.fragment}, ${low.fragmentBuffers}; medium ${medium.fragment}, ${medium.fragmentBuffers}; + lamps ${lamps.fragment}, ${lamps.fragmentBuffers}; + shadowed and area lamps ${shadowed.fragment}, ${shadowed.fragmentBuffers}`);
    expect(shadowed).toEqual(lamps);
    expect([shadowed.fragment - medium.fragment, shadowed.fragmentBuffers - medium.fragmentBuffers]).toEqual([1, 1]);
    expect(shadowed.fragment).toBeLessThanOrEqual(16);
  });

  it('invoking fogLampsNode twice in the same shader emits unique names with no TSL declaration warnings', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const r = wgslRenderer();
      (r as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false;
      const light = Object.assign(new ClusteredLights(new ClusterGpu(new ClusterTextures())), { shadows: false, areas: false, layered: true, cookies: true, uncached: true });
      const mat = new THREE.MeshBasicNodeMaterial();
      const t = fogClusterNodes(light);
      mat.colorNode = TSL.Fn((builder: unknown) => {
        const a = fogLampsNode(builder as never, light, t, TSL.vec3(0, 1, 0));
        const b = fogLampsNode(builder as never, light, t, TSL.vec3(1, 2, 3));
        return a.add(b);
      })();
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), mat);
      const wgsl = wgslOf(r, new THREE.Scene(), mesh);
      expect(wgsl).toContain('for ( var fogLamp');
      expect(wgsl).toContain('for ( var fogLamp_1');
      const dupWarnings = warn.mock.calls.map((c) => c.map(String).join(' ')).filter((s) => /Declaration name|tlFogLamps/.test(s));
      expect(dupWarnings).toEqual([]);
      light.dispose();
    } finally {
      warn.mockRestore();
    }
  });
});
