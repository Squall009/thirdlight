/**
 * What a voxel kit's pieces wear: the kit's one texture set (owner B5), read
 * from its pieces' GLB material, the way an artist's export carries it —
 * base colour, normal map, occlusion / roughness / metalness (glTF's
 * channels: occlusion R, roughness G, metal B) and their factors. A model
 * import extracts the file's images into KTX2 texture assets (streamed by
 * mip, counted in the texture budget); the loader draws those in their
 * place, so a kit's sheet is a texture like any model's.
 *
 * - **A kit with a trim layout** (a named one or its own `sheetLayout`)
 *   samples every map at the world-anchored U (`voxel-trim-u.ts`): the
 *   strips run on from piece to piece along the world. The normal map's
 *   tangent frame is made from that U's screen derivatives (as three does
 *   for a mesh without tangents, from its own UV), so a run drawn with U
 *   growing the other way (a mirrored or turned piece) is lit the right way
 *   round.
 * - **A kit without a layout** keeps its authored UVs (own bakes, sculpted
 *   pieces): the material as three's GLTFLoader made it, node-built.
 * - **A kit naming a project material** (its record's `material`) draws
 *   that material's texture set instead of its GLBs' own: the colour,
 *   normal and ORM maps of its texture slots (`KIT_MATERIAL_TEXTURE_SLOTS`,
 *   texture assets read through the host as an extracted image is) with its
 *   colour, roughness, metalness, normal scale and occlusion strength, so an
 *   image-free kit GLB draws a real sheet (`kitLookOfMaterial`).
 * - **A kit whose material has no image** draws a stand-in colour a kit;
 *   the labelled debug sets (`voxelKitDebugTexture`, a layout's
 *   `trimDebugTexture`) draw only when the page asks for them.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import * as TSL from 'three/tsl';
import { KIT_MATERIAL_TEXTURE_SLOTS } from '@thirdlight/project-model';
import { cameraRelative } from './camera-relative';
import { TEXTURE_ASSET_KEY } from './resource-bytes';
import { pieceWetLook, trimRunUv } from './voxel-trim-u';
import type { N as AnyNode } from './effects-tsl';

const { float, materialColor, materialNormal, materialRoughness, mix, normalView, positionView, texture, uniform, vec3 } = TSL;

/** The parts of a GLB material a kit piece draws: its maps (null: none) and factors. */
export interface VoxelKitLook {
  readonly map: THREE.Texture | null;
  readonly normalMap: THREE.Texture | null;
  readonly roughnessMap: THREE.Texture | null;
  readonly metalnessMap: THREE.Texture | null;
  readonly aoMap: THREE.Texture | null;
  readonly color: THREE.Color;
  readonly roughness: number;
  readonly metalness: number;
  /** As three's GLTFLoader set it (its y negated for a mesh without tangents: glTF's V runs down). */
  readonly normalScale: THREE.Vector2;
  readonly aoMapIntensity: number;
  /**
   * Its glow (linear, × its intensity; black: none), masked by the ORM's alpha as a voxel face's glow is: the mask
   * comes from the ORM already bound, so a glowing look binds no texture more.
   */
  readonly emissive: THREE.Color;
}

/** The textures a look samples (each once). */
export function kitLookTextures(look: VoxelKitLook): THREE.Texture[] {
  return [...new Set([look.map, look.normalMap, look.roughnessMap, look.metalnessMap, look.aoMap].filter((t): t is THREE.Texture => t !== null))];
}

/** The look of a GLB material, or null when it has no image (a placeholder material: the kit draws its stand-in). */
export function kitLookOf(material: THREE.Material): VoxelKitLook | null {
  const m = material as Partial<THREE.MeshStandardMaterial>;
  const look: VoxelKitLook = {
    map: m.map ?? null,
    normalMap: m.normalMap ?? null,
    roughnessMap: m.roughnessMap ?? null,
    metalnessMap: m.metalnessMap ?? null,
    aoMap: m.aoMap ?? null,
    color: m.color?.clone() ?? new THREE.Color(0xffffff),
    roughness: m.roughness ?? 1,
    metalness: m.metalness ?? 0,
    normalScale: m.normalScale?.clone() ?? new THREE.Vector2(1, 1),
    aoMapIntensity: m.aoMapIntensity ?? 1,
    // A file's glow factor where it has no glow image of its own (an image would need a texture the pieces do not bind).
    emissive: m.emissive !== undefined && (m.emissiveMap ?? null) === null ? m.emissive.clone().multiplyScalar(m.emissiveIntensity ?? 1) : new THREE.Color(0, 0, 0),
  };
  return kitLookTextures(look).length === 0 ? null : look;
}

/** What a kit's look reads of a project material (project-model's `MaterialDef`, instances resolved, fits it). */
export interface VoxelKitMaterialLike {
  readonly materialId: string;
  readonly textures: Readonly<Record<string, string>>;
  readonly params: Readonly<Record<string, unknown>>;
}

/** A material's texture slots a kit look reads and the number params, as one key: equal keys draw the same look. */
export function kitMaterialKey(m: VoxelKitMaterialLike): string {
  const p = m.params;
  return JSON.stringify([m.materialId, KIT_MATERIAL_TEXTURE_SLOTS.map((k) => m.textures[k] ?? ''), p['color'] ?? null, p['roughness'] ?? null, p['metalness'] ?? null, p['normalScale'] ?? null, p['aoIntensity'] ?? null, p['emissive'] ?? null, p['emissiveIntensity'] ?? null]);
}

const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/**
 * The look of a project material for a kit's pieces: its texture slots (colour in sRGB, normal and ORM as data,
 * repeating; each a copy of the host's decoded texture, which the caller releases), its colour, roughness, metalness,
 * normal scale (its green turned round, as for any mesh whose frame comes from its UVs: kit pieces carry no tangents),
 * occlusion strength and glow (its `emissive` × `emissiveIntensity`, masked by the ORM's alpha). Null when no slot's texture could be read and it sets no colour (nothing to draw but the
 * models' own looks).
 */
export async function kitLookOfMaterial(m: VoxelKitMaterialLike, load: (assetId: string) => Promise<THREE.Texture | null>): Promise<{ readonly look: VoxelKitLook | null; readonly textures: readonly THREE.Texture[] }> {
  const read = async (slot: (typeof KIT_MATERIAL_TEXTURE_SLOTS)[number], colour: boolean): Promise<THREE.Texture | null> => {
    const id = m.textures[slot];
    if (id === undefined) return null;
    let t: THREE.Texture | null = null;
    try {
      t = await load(id);
    } catch {
      t = null;
    }
    if (t === null) return null;
    const c = t.clone();
    c.colorSpace = colour ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    c.wrapS = THREE.RepeatWrapping;
    c.wrapT = THREE.RepeatWrapping;
    c.flipY = false;
    c.userData[TEXTURE_ASSET_KEY] = id;
    c.needsUpdate = true;
    return c;
  };
  const [map, normalMap, orm] = await Promise.all([read('map', true), read('normalMap', false), read('ormMap', false)]);
  const p = m.params;
  const s = num(p['normalScale'], 1);
  const look: VoxelKitLook = {
    map,
    normalMap,
    roughnessMap: orm,
    metalnessMap: orm,
    aoMap: orm,
    color: new THREE.Color(typeof p['color'] === 'string' ? p['color'] : '#ffffff'),
    roughness: num(p['roughness'], 1),
    metalness: num(p['metalness'], 0),
    normalScale: new THREE.Vector2(s, -s),
    aoMapIntensity: num(p['aoIntensity'], 1),
    emissive: new THREE.Color(typeof p['emissive'] === 'string' ? p['emissive'] : '#000000').multiplyScalar(num(p['emissiveIntensity'], 0)),
  };
  const textures = kitLookTextures(look);
  return { look: textures.length === 0 && typeof p['color'] !== 'string' ? null : look, textures };
}

/**
 * The material a kit's pieces draw with: its look as a lit node material placed camera-relative; `trim`: every
 * map read at the world-anchored U of the pieces' run faces (the draw gives each instance its `pieceU`). Each
 * piece wears its cell's wetness as the voxel surface does: darker, smoother, its normal detail flatter.
 */
export function kitLookMaterial(look: VoxelKitLook, trim: boolean): THREE.Material {
  const m = new MeshStandardNodeMaterial({ color: look.color, roughness: look.roughness, metalness: look.metalness });
  const wet = pieceWetLook();
  if (!trim) {
    if (look.map !== null) m.map = look.map;
    if (look.normalMap !== null) {
      m.normalMap = look.normalMap;
      m.normalScale.copy(look.normalScale);
    }
    if (look.roughnessMap !== null) m.roughnessMap = look.roughnessMap;
    if (look.metalnessMap !== null) m.metalnessMap = look.metalnessMap;
    if (look.aoMap !== null) {
      m.aoMap = look.aoMap;
      m.aoMapIntensity = look.aoMapIntensity;
    }
    // The material's own colour, roughness and normal (its maps at the authored UV), as wetness changes them.
    m.colorNode = materialColor.mul(wet.albedo);
    m.roughnessNode = materialRoughness.mul(wet.roughness);
    if (look.normalMap !== null) m.normalNode = mix(materialNormal, normalView, wet.flatten).normalize();
    glow(m, look, look.roughnessMap === null ? null : (texture(look.roughnessMap).a as AnyNode));
    return cameraRelative(m);
  }
  const st = trimRunUv();
  // The maps stay on the material for whoever reads which textures it draws; the nodes are what sample them.
  if (look.map !== null) m.map = look.map;
  m.colorNode = (look.map !== null ? texture(look.map, st).mul(uniform(look.color)) : uniform(look.color)).mul(wet.albedo);
  if (look.roughnessMap !== null) m.roughnessMap = look.roughnessMap;
  m.roughnessNode = (look.roughnessMap !== null ? texture(look.roughnessMap, st).g.mul(look.roughness) : float(look.roughness)).mul(wet.roughness);
  if (look.metalnessMap !== null) {
    m.metalnessMap = look.metalnessMap;
    m.metalnessNode = texture(look.metalnessMap, st).b.mul(look.metalness);
  }
  if (look.aoMap !== null) {
    m.aoMap = look.aoMap;
    m.aoNode = float(1).add(texture(look.aoMap, st).r.sub(1).mul(look.aoMapIntensity));
  }
  glow(m, look, look.roughnessMap === null ? null : (texture(look.roughnessMap, st).a as AnyNode));
  if (look.normalMap !== null) {
    m.normalMap = look.normalMap;
    // The tangent frame from the run U's screen derivatives (three's frame for a mesh without tangents, read from
    // the U the maps are sampled at, not the authored one).
    const q0 = positionView.dFdx();
    const q1 = positionView.dFdy();
    const st0 = st.dFdx();
    const st1 = st.dFdy();
    const n = normalView;
    const q1perp = q1.cross(n);
    const q0perp = n.cross(q0);
    const t = q1perp.mul(st0.x).add(q0perp.mul(st1.x));
    const b = q1perp.mul(st0.y).add(q0perp.mul(st1.y));
    const det = t.dot(t).max(b.dot(b));
    const scale = det.equal(0).select(float(0), det.inverseSqrt());
    const tex = texture(look.normalMap, st).xyz.mul(2).sub(1);
    const tn = vec3(tex.x.mul(look.normalScale.x), tex.y.mul(look.normalScale.y), tex.z);
    m.normalNode = mix(t.mul(scale).mul(tn.x).add(b.mul(scale).mul(tn.y)).add(n.mul(tn.z)).normalize(), n, wet.flatten).normalize();
  }
  return cameraRelative(m);
}

/** A look's glow as the material's emission, masked by `mask` (the ORM's alpha where it has one); none when black. */
function glow(m: MeshStandardNodeMaterial, look: VoxelKitLook, mask: AnyNode | null): void {
  if (look.emissive.r <= 0 && look.emissive.g <= 0 && look.emissive.b <= 0) return;
  const e = uniform(look.emissive);
  m.emissiveNode = mask === null ? e : (e.mul(mask) as unknown as typeof e);
}
