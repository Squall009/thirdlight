/**
 * What kit pieces wear: their kit's one texture set read from the pieces'
 * GLB material (a real GLB parsed by the engine's loader port, its image
 * drawn from the texture asset an import extracted it into), at the
 * world-anchored U for a kit with a trim layout; a stand-in colour when the
 * material has no image; the labelled debug textures only behind the debug
 * switch; and a kit naming a project material: an image-free GLB's pieces
 * draw that material's texture set. The programs build on both backends.
 */
import * as THREE from 'three';
import * as TSL from 'three/tsl';
import { describe, expect, it } from 'vitest';
import { DRAFT_TRIM_LAYOUT } from '@thirdlight/project-model';

import { createGltfLoaderPort } from './gltf-loader';
import { TEXTURE_ASSET_KEY } from './resource-bytes';
import { buildGlb } from './test-glb';
import { fragmentWgslOf, glslRenderer, litScene, wgslRenderer } from './test-wgsl';
import { worldPieceTable } from '@thirdlight/voxel';
import { programRenderer } from './test-programs';
import { kitLookMaterial, kitLookOfMaterial, kitMaterialKey, type KitLookNodesCache } from './voxel-kit-look';
import { VoxelPieceTint } from './voxel-piece-tint';
import { VoxelKitMeshes, type VoxelKitBytes, type VoxelKitDraw, type VoxelKitRecordLike } from './voxel-kit-pieces';
import { PieceDraw } from './voxel-piece-draw';
import { trimRunGeometry } from './voxel-trim-u';

const DIGEST = 'c'.repeat(64);

/** A kit whose two slots name two nodes of one GLB (a textured material on the mesh node). */
function kit(trimLayout?: string): VoxelKitRecordLike {
  const mesh = { assetId: 'sheet-kit', digest: DIGEST };
  return { voxelKitId: 'k', materials: [3], ...(trimLayout !== undefined ? { trimLayout } : {}), slots: { 'edge-out-top': { meshes: [{ mesh: { ...mesh, node: 'Rotor' } }] }, 'edge-out-vertical': { meshes: [{ mesh: { ...mesh, node: 'Main' } }] } } };
}

/** The sheet texture asset an import extracted the GLB's image into (a DataTexture standing in for its KTX2). */
function sheet(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array([200, 120, 60, 255]), 1, 1);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

describe("kit pieces wear their kit's texture set", () => {
  it("reads the GLB's material once a file, its image from the extracted texture asset: a lit material with the sheet, the trim U on every map for a layout kit", async () => {
    const glb = buildGlb({ image: true, clip: false });
    let reads = 0;
    const read: VoxelKitBytes = async () => (reads++, { bytes: glb, version: 1, textures: { '0': 'sheet-albedo' } });
    const asked: string[] = [];
    const meshes = new VoxelKitMeshes();
    const loaded = await meshes.load([kit()], read, createGltfLoaderPort(), undefined, async (id) => (asked.push(id), sheet()));
    expect(loaded.failed).toEqual([]);
    // Two nodes of one file: read and parsed once, the extracted image asked for once.
    expect(reads).toBe(1);
    expect(asked).toEqual(['sheet-albedo']);
    const ref = kit().slots['edge-out-top']!.meshes[0]!.mesh;
    const look = meshes.look(ref)!;
    expect(look).not.toBeNull();
    expect(look.map!.userData[TEXTURE_ASSET_KEY]).toBe('sheet-albedo');
    // Every node of the file shares the look, so the kit's pieces share one draw material.
    expect(meshes.look(kit().slots['edge-out-vertical']!.meshes[0]!.mesh)).toBe(look);
    const plain = meshes.material('k', undefined, look) as THREE.MeshStandardMaterial;
    expect(plain.type).toBe('MeshStandardNodeMaterial');
    expect(plain.map).toBe(look.map);
    expect([plain.roughness, plain.metalness]).toEqual([look.roughness, look.metalness]);
    expect(meshes.material('k', undefined, look)).toBe(plain);
    const trim = meshes.material('k', DRAFT_TRIM_LAYOUT, look) as THREE.MeshStandardMaterial & { colorNode: unknown };
    expect(trim).not.toBe(plain);
    expect(trim.colorNode).not.toBeNull();
    // Both programs build, the trim one reading the per-instance U.
    for (const renderer of [wgslRenderer(), glslRenderer()]) {
      const run = trimRunGeometry(new THREE.BoxGeometry(0.5, 0.1, 0.1), DRAFT_TRIM_LAYOUT, 0);
      for (const [m, g] of [[trim, run], [plain, new THREE.BoxGeometry()]] as const) {
        const scene = litScene();
        // Drawn as the piece batches draw a kind: copies through instance columns, the data in their riders.
        const mesh = new PieceDraw(g, m, 2, { viewCount: () => null }).mesh;
        scene.add(mesh);
        expect(fragmentWgslOf(renderer, scene, mesh).length).toBeGreaterThan(100);
      }
    }
    meshes.dispose();
  });

  it('draws a stand-in colour for a material without an image, and the debug sets only behind the debug switch', async () => {
    const glb = buildGlb({ clip: false });
    const read: VoxelKitBytes = async () => ({ bytes: glb, version: 1 });
    const meshes = new VoxelKitMeshes();
    await meshes.load([kit()], read, createGltfLoaderPort());
    const ref = kit().slots['edge-out-top']!.meshes[0]!.mesh;
    expect(meshes.look(ref)).toBeNull();
    const stand = meshes.material('k', DRAFT_TRIM_LAYOUT, null) as THREE.MeshLambertMaterial;
    expect(stand.map).toBeNull();
    expect(meshes.material('k', undefined, null)).toBe(stand);
    meshes.dispose();
    // Debug: the labelled sets even with a textured look (a page's ?trimDebug=1).
    const debug = new VoxelKitMeshes({ debug: true });
    const withImage = buildGlb({ image: true, clip: false });
    await debug.load([kit()], async () => ({ bytes: withImage, version: 1, textures: { '0': 'sheet-albedo' } }), createGltfLoaderPort(), undefined, async () => sheet());
    const look = debug.look(ref);
    expect((debug.material('k', undefined, look) as THREE.MeshLambertMaterial).map).toBe(debug.texture);
    expect((debug.material('k', DRAFT_TRIM_LAYOUT, look) as THREE.MeshLambertMaterial).map).not.toBe(debug.texture);
    debug.dispose();
  });

  it("draws an image-free kit GLB with the project material its kit names: that material's colour, normal and ORM maps and values; pending while they load; the GLB's own look without one; copies released on dispose", async () => {
    const glb = buildGlb({ clip: false });
    const read: VoxelKitBytes = async () => ({ bytes: glb, version: 1 });
    const named: VoxelKitRecordLike = { ...kit(), material: 'lab-trim' };
    const material = { materialId: 'lab-trim', textures: { map: 'lab-albedo', normalMap: 'lab-normal', ormMap: 'lab-orm', emissiveMap: 'lab-glow' }, params: { color: '#c08040', roughness: 0.6, metalness: 0.2, normalScale: 0.5 } };
    const asked: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const decoded = new Map<string, THREE.Texture>();
    const texture = async (id: string): Promise<THREE.Texture> => {
      asked.push(id);
      await gate;
      const t = sheet();
      decoded.set(id, t);
      return t;
    };
    const meshes = new VoxelKitMeshes();
    const loading = meshes.load([named], read, createGltfLoaderPort(), undefined, texture, [material]);
    const table = worldPieceTable([named], 0);
    const set = meshes.set(table, [named]);
    // The material's textures still loading: its pieces wait (as for a mesh), never draw the GLB's stand-in first.
    await new Promise((r) => setTimeout(r, 0));
    expect(meshes.materialLook('lab-trim')).toBe('pending');
    release();
    expect((await loading).failed).toEqual([]);
    // Only the slots a piece draws are read (not its emissive map).
    expect(asked.sort()).toEqual(['lab-albedo', 'lab-normal', 'lab-orm']);
    const ref = named.slots['edge-out-top']!.meshes[0]!.mesh;
    // The GLB has no image: its own look is none.
    expect(meshes.look(ref)).toBeNull();
    const draw = set.resolve(3, 0, 0) as VoxelKitDraw;
    const m = draw.material as THREE.MeshStandardMaterial;
    expect(m.type).toBe('MeshStandardNodeMaterial');
    expect(m.map!.userData[TEXTURE_ASSET_KEY]).toBe('lab-albedo');
    expect(m.map!.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(m.normalMap!.userData[TEXTURE_ASSET_KEY]).toBe('lab-normal');
    expect(m.normalMap!.colorSpace).toBe(THREE.NoColorSpace);
    for (const t of [m.roughnessMap, m.metalnessMap, m.aoMap]) expect(t!.userData[TEXTURE_ASSET_KEY]).toBe('lab-orm');
    expect([m.roughness, m.metalness, m.color.getHexString(), m.normalScale.x, m.normalScale.y]).toEqual([0.6, 0.2, new THREE.Color('#c08040').getHexString(), 0.5, -0.5]);
    expect(meshes.states()['material:lab-trim']).toBe('ready, sheet lab-albedo');
    // Every piece of the kit shares it.
    expect((set.resolve(3, 1, 0) as VoxelKitDraw).material).toBe(m);
    // A kit naming a material the project lacks draws its GLB's own look (here none: the stand-in).
    const other = new VoxelKitMeshes();
    const lost: VoxelKitRecordLike = { ...kit(), material: 'gone' };
    await other.load([lost], read, createGltfLoaderPort(), undefined, texture, [material]);
    expect(other.materialLook('gone')).toBeNull();
    expect(((other.set(worldPieceTable([lost], 0), [lost]).resolve(3, 0, 0) as VoxelKitDraw).material as THREE.MeshLambertMaterial).type).toBe('MeshLambertNodeMaterial');
    other.dispose();
    // The copies the looks drew with are released with the meshes; the host's decoded textures stay its own.
    const freed: string[] = [];
    for (const t of [m.map!, m.normalMap!, m.roughnessMap!]) t.addEventListener('dispose', () => freed.push(t.userData[TEXTURE_ASSET_KEY] as string));
    let hostFreed = 0;
    for (const t of decoded.values()) t.addEventListener('dispose', () => hostFreed++);
    meshes.dispose();
    expect(freed.sort()).toEqual(['lab-albedo', 'lab-normal', 'lab-orm']);
    expect(hostFreed).toBe(0);
  });

  it("glows by the named material's emissive × intensity, masked by its ORM's alpha, and a change of either is a new look", async () => {
    const lit = { materialId: 'lamp-trim', textures: { map: 'lamp-albedo', ormMap: 'lamp-orm' }, params: { emissive: '#ff8000', emissiveIntensity: 4 } };
    const { look } = await kitLookOfMaterial(lit, async () => sheet());
    const want = new THREE.Color('#ff8000').multiplyScalar(4);
    expect(look!.emissive.toArray()).toEqual(want.toArray());
    // Unlit by default; the key tells the two apart, so a kit's lamp edge loads again when its glow changes.
    const dark = { ...lit, params: {} };
    expect((await kitLookOfMaterial(dark, async () => sheet())).look!.emissive.toArray()).toEqual([0, 0, 0]);
    expect(kitMaterialKey(lit)).not.toBe(kitMaterialKey(dark));
    expect(kitMaterialKey(lit)).not.toBe(kitMaterialKey({ ...lit, params: { ...lit.params, emissiveIntensity: 2 } }));
    // Both paths (authored UV, trim U) give the material an emission read through the ORM it already samples.
    for (const trim of [false, true]) {
      const m = kitLookMaterial(look!, trim) as THREE.MeshStandardMaterial & { emissiveNode: unknown };
      expect(m.emissiveNode).not.toBeNull();
      const wgsl = fragmentWgslOf(wgslRenderer(), litScene(), new THREE.Mesh(trim ? trimRunGeometry(new THREE.BoxGeometry(), DRAFT_TRIM_LAYOUT) : new THREE.BoxGeometry(), m));
      const none = fragmentWgslOf(wgslRenderer(), litScene(), new THREE.Mesh(trim ? trimRunGeometry(new THREE.BoxGeometry(), DRAFT_TRIM_LAYOUT) : new THREE.BoxGeometry(), kitLookMaterial({ ...look!, emissive: new THREE.Color(0, 0, 0) }, trim)));
      const textures = (w: string): number => (w.match(/\bvar\s+\w+\s*:\s*texture_/g) ?? []).length;
      expect(textures(wgsl), `trim ${trim}`).toBe(textures(none));
    }
  });

  it('looks that differ in textures and factors draw through one program, each its own, tinted or not', async () => {
    const programOf = await programRenderer();
    const cache: KitLookNodesCache = new Map();
    const named = (name: string): THREE.Texture => Object.assign(sheet(), { name });
    const lookOf = async (id: string, color: string) =>
      (await kitLookOfMaterial({ materialId: id, textures: { map: `${id}-c`, normalMap: `${id}-n`, ormMap: `${id}-o` }, params: { color, roughness: 0.5 } }, async (t) => named(t))).look!;
    const looks = [await lookOf('a', '#ff0000'), await lookOf('b', '#00ff00')];
    const tint = new VoxelPieceTint(() => TSL.vec3(1));
    for (const trim of [false, true]) {
      const materials = looks.map((l) => kitLookMaterial(l, trim, cache));
      for (const set of [materials, materials.map((m) => tint.of(m))]) {
        const drawn = set.map((m) => programOf(new THREE.Mesh(trim ? trimRunGeometry(new THREE.BoxGeometry(), DRAFT_TRIM_LAYOUT) : new THREE.BoxGeometry(), m)));
        expect(drawn[1]!.state, `trim ${trim}`).toBe(drawn[0]!.state);
        if (!trim) continue;
        const own = drawn.map((d) => d.textures.filter((t) => /^.-/.test(t)).sort());
        expect(own).toEqual([['a-c', 'a-n', 'a-o'], ['b-c', 'b-n', 'b-o']]);
      }
    }
    expect(cache.size).toBe(2);
    const plain = await kitLookOfMaterial({ materialId: 'c', textures: { map: 'c-c' }, params: {} }, async (t) => named(t));
    kitLookMaterial(plain.look!, true, cache);
    expect(cache.size).toBe(3);
  });
});
