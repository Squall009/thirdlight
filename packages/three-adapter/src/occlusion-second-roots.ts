/**
 * The two-pass frame's second render handles only what it draws. three walks
 * the whole scene for every render: for the second one that is every
 * first-pass draw again (projected, listed, sorted and handed to the
 * render-object function only to be turned away), which on a scene of many
 * draws costs the page about as much as the first render. So before the
 * second render each top-level subtree with no second-pass draw and no light
 * is hidden; it is shown again at the second render's first draw (before
 * anything that draw sets off, a shadow map's render, needs every caster),
 * or after the render whatever happens.
 *
 * Which subtrees could be hidden (no light and no draw marked to come after
 * the pyramid, with every draw in it at any depth, hidden or not) is built
 * again only when the occludee registry changed or an object was added or
 * removed anywhere in the scene; whether a draw is the second pass's this
 * frame (its material, its role, its last answer) is asked each frame of that
 * flat list, so a draw changing pass is never missed.
 */
import type * as THREE from 'three';

/** A top-level subtree the second render may skip: its root and every draw below it. */
interface Root {
  readonly root: THREE.Object3D;
  readonly draws: readonly THREE.Object3D[];
}

const drawOf = (o: THREE.Object3D): THREE.Material | THREE.Material[] | undefined => (o as THREE.Mesh).material;

export class SecondPassRoots {
  private scene: THREE.Object3D | null = null;
  private registryVersion = -1;
  private stale = true;
  private readonly roots: Root[] = [];
  /** Every object listened to for children added or removed. */
  private readonly watched: THREE.Object3D[] = [];
  private readonly onChange = (): void => {
    this.stale = true;
  };
  /** Times the list was built (for tests and diagnostics). */
  builds = 0;

  constructor(
    /** Whether `o`'s draw is the second render's this frame. */
    private readonly drawsInSecond: (o: THREE.Object3D, material: THREE.Material | THREE.Material[]) => boolean,
    /** Whether `o` must be drawn after the pyramid whatever its pass (its subtree is never skipped). */
    private readonly afterPyramid: (o: THREE.Object3D) => boolean,
  ) {}

  /** Hide each of `scene`'s top-level subtrees that draws nothing in the second render, pushing it to `hidden`. */
  hide(scene: THREE.Object3D, registryVersion: number, hidden: THREE.Object3D[]): void {
    if (this.stale || scene !== this.scene || registryVersion !== this.registryVersion) this.build(scene, registryVersion);
    for (const r of this.roots) {
      if (!r.root.visible || this.drawn(r)) continue;
      r.root.visible = false;
      hidden.push(r.root);
    }
  }

  private drawn(r: Root): boolean {
    for (const d of r.draws) {
      const m = drawOf(d);
      if (m !== undefined && this.drawsInSecond(d, m)) return true;
    }
    return false;
  }

  private build(scene: THREE.Object3D, registryVersion: number): void {
    this.unwatch();
    this.scene = scene;
    this.registryVersion = registryVersion;
    this.stale = false;
    this.builds += 1;
    this.roots.length = 0;
    this.watch(scene);
    for (const c of scene.children) {
      const draws: THREE.Object3D[] = [];
      let kept = false;
      c.traverse((o) => {
        this.watch(o);
        if ((o as THREE.Light).isLight === true || this.afterPyramid(o)) kept = true;
        else if (drawOf(o) !== undefined) draws.push(o);
      });
      if (!kept) this.roots.push({ root: c, draws });
    }
  }

  private watch(o: THREE.Object3D): void {
    o.addEventListener('childadded', this.onChange);
    o.addEventListener('childremoved', this.onChange);
    this.watched.push(o);
  }

  private unwatch(): void {
    for (const o of this.watched) {
      o.removeEventListener('childadded', this.onChange);
      o.removeEventListener('childremoved', this.onChange);
    }
    this.watched.length = 0;
  }

  dispose(): void {
    this.unwatch();
    this.roots.length = 0;
    this.scene = null;
    this.stale = true;
  }
}
