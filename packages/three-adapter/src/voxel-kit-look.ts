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
import { carryGraphOnClone, drawThroughBank, GraphBank, textureShape } from './graph-share';
import { TEXTURE_ASSET_KEY } from './resource-bytes';
import { pieceWetLook, trimRunUv } from './voxel-trim-u';
import type { N as AnyNode } from './effects-tsl';

const { float, materialColor, materialNormal, materialReference, materialRoughness, mix, normalView, positionView, vec3 } = TSL;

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

/** The nodes of the looks that draw alike (by {@link lookShape}), and the bank they read each material's own textures and factors through. */
interface KitLookNodes {
  readonly bank: GraphBank;
  readonly color: AnyNode;
  readonly roughness: AnyNode;
  readonly metalness: AnyNode | null;
  readonly ao: AnyNode | null;
  readonly emissive: AnyNode | null;
  readonly normal: AnyNode | null;
}

/** A page's kit look nodes, by shape: a kit set has many looks and one shader, built once. */
export type KitLookNodesCache = Map<string, KitLookNodes>;

const glows = (look: VoxelKitLook): boolean => look.emissive.r > 0 || look.emissive.g > 0 || look.emissive.b > 0;

/** What a look's shader is written from: which of its maps it has, which of them are one texture, whether it glows. */
function lookShape(look: VoxelKitLook, trim: boolean): string {
  const all = kitLookTextures(look);
  const slots = [look.map, look.normalMap, look.roughnessMap, look.metalnessMap, look.aoMap].map((t) => (t === null ? -1 : all.indexOf(t)));
  return `${trim}|${slots.join(',')}|${glows(look)}|${all.map(textureShape).join(';')}`;
}

/** A look's glow as the material's emission, masked by `mask` (the ORM's alpha where it has one); null when black. */
function glowNode(bank: GraphBank, look: VoxelKitLook, mask: AnyNode | null): AnyNode | null {
  if (!glows(look)) return null;
  const e = bank.value('emissive', look.emissive);
  return mask === null ? e : e.mul(mask);
}

function lookNodes(look: VoxelKitLook, trim: boolean): KitLookNodes {
  const bank = new GraphBank();
  // Every texture has its slot, in the order the materials' tables list them.
  for (const t of kitLookTextures(look)) bank.node(t);
  const wet = pieceWetLook();
  if (!trim) {
    return {
      bank,
      // The material's own colour, roughness and normal (its maps at the authored UV), as wetness changes them.
      color: materialColor.mul(wet.albedo),
      roughness: materialRoughness.mul(wet.roughness),
      metalness: null,
      ao: null,
      // The map three itself reads, by the same name: one binding.
      emissive: glowNode(bank, look, look.roughnessMap === null ? null : (materialReference('roughnessMap', 'texture') as unknown as AnyNode).a),
      normal: look.normalMap === null ? null : mix(materialNormal, normalView, wet.flatten).normalize(),
    };
  }
  const st = trimRunUv();
  const read = (t: THREE.Texture): AnyNode => bank.node(t).sample(st);
  const color = bank.value('color', look.color);
  const roughness = bank.value('roughness', look.roughness);
  let normal: AnyNode | null = null;
  if (look.normalMap !== null) {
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
    const tex = read(look.normalMap).xyz.mul(2).sub(1);
    const strength = bank.value('normalScale', look.normalScale);
    const tn = vec3(tex.x.mul(strength.x), tex.y.mul(strength.y), tex.z);
    normal = mix(t.mul(scale).mul(tn.x).add(b.mul(scale).mul(tn.y)).add(n.mul(tn.z)).normalize(), n, wet.flatten).normalize();
  }
  return {
    bank,
    color: (look.map !== null ? read(look.map).mul(color) : color).mul(wet.albedo),
    roughness: (look.roughnessMap !== null ? read(look.roughnessMap).g.mul(roughness) : roughness).mul(wet.roughness),
    metalness: look.metalnessMap !== null ? read(look.metalnessMap).b.mul(bank.value('metalness', look.metalness)) : null,
    ao: look.aoMap !== null ? float(1).add(read(look.aoMap).r.sub(1).mul(bank.value('aoMapIntensity', look.aoMapIntensity))) : null,
    emissive: glowNode(bank, look, look.roughnessMap === null ? null : read(look.roughnessMap).a),
    normal,
  };
}

/**
 * The material a kit's pieces draw with: its look as a lit node material placed camera-relative; `trim`: every
 * map read at the world-anchored U of the pieces' run faces (the draw gives each instance its `pieceU`). Each
 * piece wears its cell's wetness as the voxel surface does: darker, smoother, its normal detail flatter. Looks
 * drawn through one `cache` share their programs.
 */
export function kitLookMaterial(look: VoxelKitLook, trim: boolean, cache: KitLookNodesCache = new Map()): THREE.Material {
  const m = new MeshStandardNodeMaterial({ color: look.color, roughness: look.roughness, metalness: look.metalness });
  // The maps stay on a trim look's material for whoever reads which textures it draws; the nodes are what sample them.
  if (look.map !== null) m.map = look.map;
  if (look.normalMap !== null) {
    m.normalMap = look.normalMap;
    if (!trim) m.normalScale.copy(look.normalScale);
  }
  if (look.roughnessMap !== null) m.roughnessMap = look.roughnessMap;
  if (look.metalnessMap !== null) m.metalnessMap = look.metalnessMap;
  if (look.aoMap !== null) {
    m.aoMap = look.aoMap;
    if (!trim) m.aoMapIntensity = look.aoMapIntensity;
  }
  const shape = lookShape(look, trim);
  let nodes = cache.get(shape);
  if (nodes === undefined) cache.set(shape, (nodes = lookNodes(look, trim)));
  m.colorNode = nodes.color;
  m.roughnessNode = nodes.roughness;
  if (nodes.metalness !== null) m.metalnessNode = nodes.metalness;
  if (nodes.ao !== null) m.aoNode = nodes.ao;
  if (nodes.emissive !== null) m.emissiveNode = nodes.emissive;
  if (nodes.normal !== null) m.normalNode = nodes.normal;
  const { color, roughness, metalness, normalScale, aoMapIntensity, emissive } = look;
  drawThroughBank(m, nodes.bank, kitLookTextures(look), { color, roughness, metalness, normalScale, aoMapIntensity, emissive });
  carryGraphOnClone(m);
  return cameraRelative(m);
}
