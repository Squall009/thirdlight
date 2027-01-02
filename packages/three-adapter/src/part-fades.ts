/**
 * Placed drawables thinned by the shared dither while they come or go: a
 * stamped model whose cells take over (or give way) fades in time, and one
 * near its end by size dithers out over the end's last share
 * (stamped-draw-cut.ts decides the share gone; the render graph hands each
 * part of such an object here instead of listing it).
 *
 * A copy rather than a mask on the part's own material: the part may be
 * merged into a static batch, whose one draw cannot carry a fade per
 * object, and its own program stays as it is for every other object
 * wearing that material. The copy draws the part's geometry with the
 * material's fade variant (`dither-fade.ts`, one variant per source
 * material, held while the part is held, so a second fade builds no
 * program) and the fade read per object (`objectFade`). It casts no
 * shadow, so an object's shadow is off while it fades: where it leaves for
 * its cells, those cast at once.
 */
import * as THREE from 'three/webgpu';

import { ditherKeep, fadeCopy, fadeVariant, FadeVariants, objectFade } from './dither-fade';
import { everyShaderWanted } from './every-shader';
import { LEVEL_FADE_NEARER, LevelFades, type LevelFader } from './level-fades';
import { colourKeyOf, type WarmDraw } from './program-warmer';
import type { RenderGraph } from './render-graph';
import { maxScaleOf, VIEW_CULL_KEY } from './view-cull';

/** `copy.userData[PART_FADE_KEY]`: how far a fading copy has gone (0 drawn whole … 1 gone). */
export const PART_FADE_KEY = '__tlPartFade';

/** Keep a pixel of a fading copy while the dither is at least its fade (one node shared by every variant). */
const keepNode = ditherKeep(objectFade(PART_FADE_KEY));

const makeVariant = (src: THREE.Material): THREE.Material | null => fadeVariant(src, keepNode, 'draw fade');

/** Asks for the program of a copy that nothing draws yet; `done` once it is there (false: it was given up on). */
export type BuildCopy = (copy: THREE.Mesh, done: (there: boolean) => void) => void;

/** The background build of a copy's program ({@link BuildCopy}): nothing is hidden for it, nothing waits. */
export function fadeWarmDraw(copy: THREE.Mesh, done: (there: boolean) => void): WarmDraw {
  return { kind: 'rebuild', background: true, wanted: () => true, objects: () => [copy], hold: () => undefined, release: (there = true) => done(there), alive: () => true };
}

/**
 * Have `fades` draw what fades in `scene` as `graph` tells it: a stamped model coming, going or near its end and, with
 * `levels`, a placed model between two levels of detail (level-fades.ts), whose programs are built by `warmer` first.
 */
export function drawFades(fades: PartFades, scene: THREE.Scene, graph: RenderGraph, warmer: { add(draw: WarmDraw): unknown }, levels: boolean): void {
  fades.attachTo(scene);
  fades.buildWith((copy, done) => void warmer.add(fadeWarmDraw(copy, done)));
  graph.setFader(fades, levels ? new LevelFades(fades, undefined, undefined, everyShaderWanted()) : null);
}

const _nearer = new THREE.Matrix4();

/** Whether the part is one mesh of one material, drawn as placed (no skin, no copies): a multi-material one would need a copy per group. */
const fadesAlone = (mesh: THREE.Mesh): boolean => mesh.isMesh === true && !Array.isArray(mesh.material) && (mesh as THREE.SkinnedMesh).isSkinnedMesh !== true && (mesh as THREE.InstancedMesh).isInstancedMesh !== true;

/** `m` shrunk towards `eye` until the part `mesh` there stands a little nearer to it: over the same pixels, in front of what stands where it did. */
function drawNearer(m: THREE.Matrix4, mesh: THREE.Mesh, eye: THREE.Vector3): void {
  const g = mesh.geometry;
  if (g.boundingSphere === null) g.computeBoundingSphere();
  const e = m.elements;
  const away = Math.hypot(e[12]! - eye.x, e[13]! - eye.y, e[14]! - eye.z);
  const by = Math.min(LEVEL_FADE_NEARER.most, LEVEL_FADE_NEARER.share * g.boundingSphere!.radius * maxScaleOf(e));
  const k = 1 - Math.min(0.5, by / Math.max(away, 1e-3));
  m.premultiply(_nearer.set(k, 0, 0, (1 - k) * eye.x, 0, k, 0, (1 - k) * eye.y, 0, 0, k, (1 - k) * eye.z, 0, 0, 0, 1));
}

export class PartFades implements LevelFader {
  /**
   * The copies' parent (the copies place themselves, it never moves): in the owner's scene only while a copy is
   * drawn, so a scene with nothing fading holds no empty container.
   */
  readonly group = new THREE.Group();
  private home: THREE.Object3D | null = null;
  private readonly variants = new FadeVariants<THREE.Object3D>(makeVariant);
  private readonly copies = new Map<THREE.Object3D, THREE.Mesh>();

  /** Programs of copies that are there, and those asked for ({@link ready}). */
  private readonly built = new Set<string>();
  private readonly asked = new Set<string>();
  private build: BuildCopy | null = null;

  constructor() {
    this.group.name = 'draw fades';
  }

  /** The scene the copies' group joins while any copy is drawn. */
  attachTo(scene: THREE.Object3D): void {
    this.home = scene;
    if (this.copies.size > 0 && this.group.parent !== scene) scene.add(this.group);
  }

  /** Who builds the program of a copy before it is first drawn (none: every one counts as there). */
  buildWith(build: BuildCopy): void {
    this.build = build;
  }

  ready(o: THREE.Object3D): boolean {
    const mesh = o as THREE.Mesh;
    // What draws many copies by itself changes their levels itself; what is seen through needs its order.
    if (!fadesAlone(mesh) || mesh.userData[VIEW_CULL_KEY] !== undefined || (mesh.material as THREE.Material).transparent) return false;
    const { variant } = this.variants.hold(o, mesh.material as THREE.Material);
    if (variant === null) return false;
    if (this.build === null) return true;
    const probe = fadeCopy(mesh, variant, `${mesh.name} (fade)`);
    const key = `${colourKeyOf(probe)}|${variant.version}`;
    if (this.built.has(key)) return true;
    if (this.asked.has(key)) return false;
    this.asked.add(key);
    this.build(probe, (there) => {
      this.asked.delete(key);
      if (there) this.built.add(key);
    });
    return false;
  }

  show(o: THREE.Object3D, fade: number, eye: THREE.Vector3 | null = null): boolean {
    const mesh = o as THREE.Mesh;
    if (!fadesAlone(mesh)) return false;
    const { variant } = this.variants.hold(o, mesh.material as THREE.Material);
    if (variant === null) return false;
    let copy = this.copies.get(o);
    if (copy === undefined) {
      copy = fadeCopy(mesh, variant, `${mesh.name} (fade)`);
      this.copies.set(o, copy);
      this.group.add(copy);
      if (this.home !== null && this.group.parent !== this.home) this.home.add(this.group);
    } else if (copy.material !== variant) copy.material = variant;
    copy.matrixWorld.copy(mesh.matrixWorld);
    if (eye !== null) drawNearer(copy.matrixWorld, mesh, eye);
    copy.userData[PART_FADE_KEY] = fade;
    return true;
  }

  hide(o: THREE.Object3D): void {
    const copy = this.copies.get(o);
    if (copy === undefined) return;
    copy.removeFromParent();
    this.copies.delete(o);
    if (this.copies.size === 0) this.group.removeFromParent();
  }

  drop(o: THREE.Object3D): void {
    this.hide(o);
    this.variants.release(o);
  }

  /** Copies drawn now, and fade variants alive (tests, counts). */
  get drawn(): number {
    return this.copies.size;
  }

  get variantCount(): number {
    return this.variants.size;
  }

  /** The fade a part's copy draws at now (undefined: no copy). */
  fadeOf(o: THREE.Object3D): number | undefined {
    return this.copies.get(o)?.userData[PART_FADE_KEY] as number | undefined;
  }

  dispose(): void {
    for (const c of this.copies.values()) c.removeFromParent();
    this.copies.clear();
    this.variants.dispose();
    this.group.removeFromParent();
  }
}
