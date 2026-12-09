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
import type { PartFader } from './render-graph';

/** `copy.userData[PART_FADE_KEY]`: how far a fading copy has gone (0 drawn whole … 1 gone). */
export const PART_FADE_KEY = '__tlPartFade';

/** Keep a pixel of a fading copy while the dither is at least its fade (one node shared by every variant). */
const keepNode = ditherKeep(objectFade(PART_FADE_KEY));

const makeVariant = (src: THREE.Material): THREE.Material | null => fadeVariant(src, keepNode, 'draw fade');

export class PartFades implements PartFader {
  /**
   * The copies' parent (the copies place themselves, it never moves): in the owner's scene only while a copy is
   * drawn, so a scene with nothing fading holds no empty container.
   */
  readonly group = new THREE.Group();
  private home: THREE.Object3D | null = null;
  private readonly variants = new FadeVariants<THREE.Object3D>(makeVariant);
  private readonly copies = new Map<THREE.Object3D, THREE.Mesh>();

  constructor() {
    this.group.name = 'draw fades';
  }

  /** The scene the copies' group joins while any copy is drawn. */
  attachTo(scene: THREE.Object3D): void {
    this.home = scene;
    if (this.copies.size > 0 && this.group.parent !== scene) scene.add(this.group);
  }

  show(o: THREE.Object3D, fade: number): boolean {
    const mesh = o as THREE.Mesh;
    // One material a mesh (a multi-material mesh would need a copy per group), drawn as placed (no skin, no instances).
    if (mesh.isMesh !== true || Array.isArray(mesh.material) || (mesh as THREE.SkinnedMesh).isSkinnedMesh === true || (mesh as THREE.InstancedMesh).isInstancedMesh === true) return false;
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
