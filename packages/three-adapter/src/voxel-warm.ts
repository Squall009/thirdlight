/**
 * What a voxel world will draw, handed to the program warmer
 * (program-warmer.ts) when its view is made, before a chunk arrives: its
 * surfaces in each pass and its kit pieces, one draw a program three keys
 * apart. The draws here are made only for their programs: one triangle with
 * no area (a surface) or no copy (a piece), hidden, kept until the view is
 * disposed so the builds they made stay in three's caches for the chunks
 * that draw with the same material and layout.
 *
 * - **Surfaces in the view** (`voxel-colour`): one draw each program a
 *   chunk, node or seam takes (`VoxelSurface.materialFor`'s paths, or the
 *   one full program), receiving shadows as the chunks do. They are compiled
 *   alone (the warmer's groups); the depth pyramid's two passes draw a chunk
 *   with the same program as one pass, so these are its programs too.
 * - **Surfaces in the shadow maps** (`voxel-shadow`): drawn only by the
 *   shadow cameras (`OFF_VIEW_LAYER`); the program warmer builds them by a
 *   real pass of the key light's shadow maps and the lamps' atlas over them
 *   alone (a precompile draws no shadow pass).
 * - **Kit pieces** (`kit-piece`): every piece the world's kits can place,
 *   one held piece draw a program key not built yet (a kit's pieces share
 *   its one material, so a kit of forty meshes is a few programs).
 */
import * as THREE from 'three';

import { CULLABLE_COPIES_KEY, INSTANCE_CULLER_KEY } from './attribute-instancing';
import { disposeObjectTree } from './dispose';
import { graphBankOf } from './graph-share';
import { meshWarmDraw, oneByProgramKey, type WarmDraw } from './program-warmer';
import { shadowSourceKeyOf } from './shadow-source';
import { OFF_VIEW_LAYER } from './view-hidden';
import { PieceDraw } from './voxel-piece-draw';
import { PIECE_RENDER_ORDER } from './voxel-piece-batches';
import { programRefused } from './node-builds';
import { DECALS_LATER_KEY, DECALS_REACH_KEY } from './projected-decals';
import { dropMark } from './user-marks';
import { VOXEL_OWNER_ATTRIBUTE, VOXEL_SURFACE_KEY, type VoxelSurfaceObject } from './voxel-surface';
import { VOXEL_CRACK_ATTRIBUTE } from './voxel-surface-damage';

/** `mesh.userData[WARM_ONLY_KEY]`: a draw made only for its programs (disposed with its view: {@link disposeWarmDraws}). */
export const WARM_ONLY_KEY = '__tlWarmOnly';

/** Dispose the draws made only for their programs below `root` (a view going), their geometries with them. */
export function disposeWarmDraws(root: THREE.Object3D): void {
  const found: THREE.Mesh[] = [];
  root.traverse((o) => void (o.userData[WARM_ONLY_KEY] === true && found.push(o as THREE.Mesh)));
  const geometries = new Set<THREE.BufferGeometry>();
  for (const m of found) {
    m.removeFromParent();
    disposeObjectTree(m);
    // A piece draw frees its own buffers, never the kit mesh's attributes it shares.
    const piece = pieceDraws.get(m);
    if (piece !== undefined) piece.dispose();
    else geometries.add(m.geometry);
  }
  for (const g of geometries) g.dispose();
}

/** The held piece draws by their meshes (their disposal). */
const pieceDraws = new WeakMap<THREE.Object3D, PieceDraw>();

/** One triangle with no area in a voxel surface's vertex layout. */
export function surfaceWarmGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  g.setAttribute(VOXEL_CRACK_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(3), 1));
  g.setAttribute(VOXEL_OWNER_ATTRIBUTE, new THREE.BufferAttribute(new Int8Array(12), 4, true));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array([0, 1, 2]), 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 0);
  return g;
}

/** What a view's surfaces draw with, for {@link voxelSurfaceWarm}. */
export interface VoxelSurfaceWarmSource {
  /** Where the held draws hang (the view's root: its anchor, its occlusion group). */
  readonly root: THREE.Object3D;
  /** Every program a surface draw takes. */
  readonly materials: readonly THREE.Material[];
  /** Surfaces cast and receive shadows. */
  readonly shadows: boolean;
  /** The per-object values the surface's shader reads. */
  readonly surface: VoxelSurfaceObject;
}

/** A view's surfaces' held draws, one a pass kind (colour, shadow); none for a pass the view never draws. */
export function voxelSurfaceWarm(src: VoxelSurfaceWarmSource, built: Set<string>, alive: () => boolean): WarmDraw[] {
  const geometry = surfaceWarmGeometry();
  const make = (material: THREE.Material, pass: 'colour' | 'shadow'): THREE.Mesh => {
    const m = new THREE.Mesh(geometry, material);
    m.name = `voxel warm ${pass}`;
    m.userData[WARM_ONLY_KEY] = true;
    m.visible = false;
    m.matrixAutoUpdate = false;
    m.frustumCulled = false;
    m.castShadow = pass !== 'colour';
    // As the chunks it stands for: three keys a shadow pass's program by it too.
    m.receiveShadow = src.shadows;
    if (pass !== 'colour') m.layers.set(OFF_VIEW_LAYER);
    m.userData[VOXEL_SURFACE_KEY] = src.surface;
    src.root.add(m);
    return m;
  };
  const colour: THREE.Mesh[] = [];
  const shadow: THREE.Mesh[] = [];
  const seenShadowKeys = new Set<string>();
  for (const material of src.materials) {
    colour.push(make(material, 'colour'));
    const key = shadowSourceKeyOf(material);
    if (!src.shadows || seenShadowKeys.has(key)) continue;
    seenShadowKeys.add(key);
    shadow.push(make(material, 'shadow'));
  }
  const out = [meshWarmDraw('voxel-colour', () => colour, built, { alive })];
  if (shadow.length > 0) out.push(meshWarmDraw('voxel-shadow', () => shadow, built, { alive }));
  return out;
}

/**
 * The programs of a view's surfaces drawn together, built in the background (until `ready` is told, each surface
 * draws on its own; it is not told when the device refused one). `geometry`: what they draw, where that is no surface.
 */
export function voxelGroundWarm(root: THREE.Object3D, materials: readonly THREE.Material[], shadows: boolean, alive: () => boolean, ready: () => void, geometry: THREE.BufferGeometry = surfaceWarmGeometry()): WarmDraw {
  const meshes = materials.map((material) => {
    const m = new THREE.Mesh(geometry, material);
    m.name = 'voxel warm ground';
    m.userData[WARM_ONLY_KEY] = true;
    // No decal reaches it here; what they lie on is drawn with the same geometry (`voxel-ground-pool.ts`), its program made beside this one.
    m.userData[DECALS_REACH_KEY] = false;
    m.userData[DECALS_LATER_KEY] = true;
    m.visible = false;
    m.matrixAutoUpdate = false;
    m.frustumCulled = false;
    m.receiveShadow = shadows;
    root.add(m);
    return m;
  });
  const warm = meshWarmDraw('voxel-ground', () => meshes, new Set(), { alive });
  return {
    ...warm,
    background: true,
    release: () => {
      warm.release();
      if (!materials.some(programRefused)) ready();
    },
  };
}

/** The program surfaces drawn together cast with (`material`), built ahead; until `ready` is told, each casts by its own mesh. */
export function voxelGroundCasterWarm(root: THREE.Object3D, material: THREE.Material, alive: () => boolean, ready: () => void): WarmDraw {
  const geometry = new THREE.BufferGeometry();
  const surface = surfaceWarmGeometry();
  geometry.setAttribute('position', surface.getAttribute('position'));
  geometry.setIndex(surface.index);
  geometry.boundingSphere = surface.boundingSphere;
  const m = new THREE.Mesh(geometry, material);
  m.name = 'voxel warm ground caster';
  m.userData[WARM_ONLY_KEY] = true;
  m.visible = false;
  m.matrixAutoUpdate = false;
  m.frustumCulled = false;
  m.castShadow = true;
  m.layers.set(OFF_VIEW_LAYER);
  root.add(m);
  const warm = meshWarmDraw('voxel-shadow', () => [m], new Set(), { alive });
  return {
    ...warm,
    release: (there) => {
      warm.release(there);
      if (there !== false) ready();
    },
  };
}

/** The scene `o` hangs in (null: none). */
export function sceneOf(o: THREE.Object3D): THREE.Object3D | null {
  let at: THREE.Object3D | null = o;
  while (at !== null && (at as THREE.Scene).isScene !== true) at = at.parent;
  return at;
}

/** The program key a kit piece's draw takes: its material (or the nodes it shares with others) and its mesh's vertex layout (a piece draw adds the same instancing to each). */
export function pieceProgramKey(kind: { readonly geometry: THREE.BufferGeometry; readonly material: THREE.Material }): string {
  const bank = graphBankOf(kind.material);
  return `${bank === null ? kind.material.uuid : `bank ${bank}`}|${Object.keys(kind.geometry.attributes).sort().join(',')}|${kind.geometry.index !== null}`;
}

/**
 * The world's kit pieces as held piece draws: of `kinds` (every piece its kits can place), one draw a program key not
 * in `built` (drawn or handed already; the keys handed here are added), with no copy, hung in `root` (the view's piece
 * draws') and shown there while held, casting and receiving as the pieces do. Null when every key is built.
 */
export function kitPieceWarm(kinds: Iterable<{ readonly geometry: THREE.BufferGeometry; readonly material: THREE.Material }>, built: Set<string>, root: THREE.Object3D, shadows: boolean, alive: () => boolean): WarmDraw | null {
  const fresh = oneByProgramKey(kinds, pieceProgramKey, built);
  if (fresh.length === 0) return null;
  // Handed once: a later call (more meshes loaded) hands only keys new to it.
  for (const k of fresh) built.add(pieceProgramKey(k));
  const draws = fresh.map((k) => {
    const d = new PieceDraw(k.geometry, k.material, 1, { viewCount: () => null });
    d.mesh.name = 'voxel warm piece';
    d.mesh.userData[WARM_ONLY_KEY] = true;
    // Not the GPU culler's to adopt: these copies are never drawn, only built (as a shadow pass draws a piece).
    dropMark(d.mesh.userData, CULLABLE_COPIES_KEY);
    pieceDraws.set(d.mesh, d);
    d.mesh.visible = false;
    d.mesh.frustumCulled = false;
    d.mesh.castShadow = d.mesh.receiveShadow = shadows;
    d.mesh.renderOrder = PIECE_RENDER_ORDER;
    root.add(d.mesh);
    return d;
  });
  let held = draws;
  return {
    kind: 'kit-piece',
    wanted: () => held.length > 0,
    objects: () => held.map((d) => d.mesh),
    hold: () => {
      // As the pieces draw: a scene's culler adopts each at its first draw, and its copies are read another way from then.
      const culled = sceneOf(root)?.userData[INSTANCE_CULLER_KEY] !== undefined;
      for (const d of held) {
        d.markCulled(culled);
        d.mesh.visible = true;
      }
    },
    release: () => {
      for (const d of held) d.mesh.visible = false;
      held = [];
    },
    alive,
  };
}
