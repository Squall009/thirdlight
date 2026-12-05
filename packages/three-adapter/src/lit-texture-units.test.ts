/**
 * The texture-unit budget of lit programs, counted on the programs three
 * builds (WGSL, no GPU): every lit program kind under the worst-case
 * settings — the sun's shadow with contact shadows, ambient occlusion,
 * screen-space reflections, the probes, the surface cache read, a
 * lightmap, projected decals, the environment map, and the light clusters
 * with their light tables (the cookie atlas with them) and shadow atlas —
 * binds at most what a WebGPU fragment stage may on the low tier's GPUs.
 */
import * as THREE from 'three';
import { SkinnedMesh } from 'three';
import { describe, expect, it } from 'vitest';

import { createAttributeInstancedMesh } from './attribute-instancing';
import { lightmappedMaterial } from './lightmaps';
import { localLightVariant } from './local-lights';
import { createMaterialLibrary, GRAPH_SURFACE_KEY, type MaterialDefLike } from './material-library';
import { decalVariant, ProjectedDecals } from './projected-decals';
import { SURFACE_READ } from './surface-cache-lookup';
import { SurfaceCacheTextures } from './surface-cache-read';
import { fragmentWgslOf, graphDef, PLAIN_GRAPHS, settle, SHADER_TYPE_MATERIALS, testTexture, wgslRenderer } from './test-wgsl';
import { LIGHT_PATH_TEXTURE_UNITS, LIT_TEXTURE_UNITS } from './texture-units';
import { worstRenderer, worstScene } from './test-worst-scene';

const node = (id: string, type: string, data?: Record<string, unknown>) => ({ id, type, position: [0, 0] as [number, number], ...(data !== undefined ? { data } : {}) });
const edge = (id: string, from: string, fp: string, to: string, tp: string) => ({ id, from: { node: from, port: fp }, to: { node: to, port: tp } });

/**
 * A layered surface's reads as its texture units see them: three texture
 * arrays (albedo, normals, ORM; the template reads each at four layers, one
 * binding each) and the paint weights.
 */
const LAYERED_LIKE = {
  nodes: [node('out', 'pbr'), node('a', 'sampleTexture', { texture: 'arr:albedo' }), node('n', 'normalMap', { texture: 'arr:normal' }), node('o', 'sampleTexture', { texture: 'arr:orm' }), node('w', 'vertexColor'), node('sp', 'split')],
  edges: [edge('e1', 'a', 'rgb', 'out', 'baseColor'), edge('e2', 'n', 'normal', 'out', 'normal'), edge('e3', 'o', 'g', 'out', 'roughness'), edge('e4', 'o', 'r', 'out', 'ao'), edge('e5', 'w', 'rgba', 'sp', 'in'), edge('e6', 'sp', 'x', 'out', 'metalness')],
};

/** Sampled textures (and depth, storage) the fragment stage binds. */
function units(wgsl: string): number {
  return (wgsl.match(/\bvar\s+\w+\s*:\s*texture_/g) ?? []).length;
}

function arrayTexture(): THREE.DataArrayTexture {
  const t = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4 * 2), 4, 4, 2);
  t.needsUpdate = true;
  return t;
}

/** The units each lit kind's program binds per variant (the clusters' one included), under the worst-case settings. */
async function countUnits(): Promise<Record<string, Record<string, number>>> {
  const r = worstRenderer();
  const scene = worstScene();
  // A texture of its own for every slot (one shared asset would bind once and count once).
  const loaded = new Map<string, THREE.Texture>();
  const library = createMaterialLibrary({ loadTexture: async (id) => (loaded.get(id) ?? loaded.set(id, id.startsWith('arr:') ? arrayTexture() : testTexture()).get(id))! });
  const own = (d: MaterialDefLike): MaterialDefLike => ({ ...d, textures: Object.fromEntries(Object.keys(d.textures).map((k) => [k, `${d.materialId}:${k}`])) });
  const everySlot = JSON.parse(JSON.stringify(PLAIN_GRAPHS['everySlot']!).replace('"texture":"tex"}},{"id":"nm"', '"texture":"graph:base"}},{"id":"nm"').replace('"texture":"tex"', '"texture":"graph:normal"'));
  const defs: MaterialDefLike[] = [
    ...SHADER_TYPE_MATERIALS.filter((d) => d.shader !== 'unlit').map(own),
    graphDef('graph', everySlot),
    graphDef('customLit', PLAIN_GRAPHS['customLit']!),
    graphDef('layered', LAYERED_LIKE),
  ];
  library.setMaterials(defs);
  const meshes: Record<string, THREE.Mesh> = {};
  for (const d of defs) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshStandardMaterial());
    library.apply(m, { '*': d.materialId });
    meshes[d.materialId] = m;
  }
  const tex = testTexture;
  const skinned = new SkinnedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ map: tex(), normalMap: tex(), roughnessMap: tex(), emissiveMap: tex() }));
  skinned.bind(new THREE.Skeleton([new THREE.Bone()]));
  meshes['skinned'] = skinned;
  meshes['lambert'] = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshLambertMaterial({ map: tex(), normalMap: tex(), emissiveMap: tex() }));
  await settle();
  meshes['instanced'] = createAttributeInstancedMesh(new THREE.BoxGeometry(), meshes['textured']!.material as THREE.Material, 4, { surfaceSlots: true }).mesh;
  const lightmapped = lightmappedMaterial((meshes['textured']!.material as THREE.Material).clone(), tex(), 1, false);
  if (lightmapped !== null) meshes['lightmapped'] = new THREE.Mesh(new THREE.BoxGeometry(), lightmapped);
  const decals = new ProjectedDecals();
  const cache = new SurfaceCacheTextures(4, 7);
  const counts: Record<string, Record<string, number>> = {};
  for (const [kind, mesh] of Object.entries(meshes)) {
    mesh.receiveShadow = true;
    const own = mesh.material as THREE.Material;
    const variants: Record<string, THREE.Material> = {
      dynamic: own,
      cache: localLightVariant(own, 'pixel', { kind: SURFACE_READ.model, textures: cache }),
      decals: decalVariant(own, decals),
      'cache+decals': decalVariant(localLightVariant(own, 'pixel', { kind: SURFACE_READ.model, textures: cache }), decals),
    };
    counts[kind] = {};
    for (const [v, m] of Object.entries(variants)) {
      mesh.material = m;
      counts[kind]![v] = units(fragmentWgslOf(r, scene, mesh));
    }
    mesh.material = own;
  }
  return counts;
}

/** Time the program builds of one count take at most (a loaded host). */
const BUILD_MS = 60_000;

/** What a lit program may bind with the light path's units (clusters, light tables, shadow atlas) all in: the whole budget. */
const ROOM = LIT_TEXTURE_UNITS - (LIGHT_PATH_TEXTURE_UNITS - 3);

describe('lit programs fit the texture-unit budget', () => {
  it('every lit kind, moving or reading the surface cache, leaves the light path its units', async () => {
    const counts = await countUnits();
    const over = Object.entries(counts).flatMap(([kind, by]) => ['dynamic', 'cache'].filter((v) => by[v]! > ROOM).map((v) => `${kind} ${v}: ${by[v]}`));
    expect(over, JSON.stringify(counts)).toEqual([]);
    // It builds some eighty programs: past vitest's 5 s on a loaded host.
  }, BUILD_MS);

  // Projected decals add two: their data and the one page array all three sets share.
  it('every lit kind reached by projected decals leaves the light path its units', async () => {
    const counts = await countUnits();
    const over = Object.entries(counts).flatMap(([kind, by]) => ['decals', 'cache+decals'].filter((v) => by[v]! > ROOM).map((v) => `${kind} ${v}: ${by[v]}`));
    expect(over, JSON.stringify(counts)).toEqual([]);
  }, BUILD_MS);
});
