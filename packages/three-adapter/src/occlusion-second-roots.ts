/**
 * The two-pass frame's second render handles only what it draws. three walks
 * the whole scene for every render: for the second one that is every
 * first-pass draw again (projected, listed, sorted and handed to the
 * render-object function only to be turned away), which on a scene of many
 * draws costs the page about as much as the first render. So before the
 * second render each largest subtree with no second-pass draw and no light is
 * hidden (a voxel world's root holds its far field, drawn after the pyramid,
 * beside its near rings, so the subtrees are found at any depth); it is shown
 * again at the second render's first draw (before anything that draw sets
 * off, a shadow map's render, needs every caster), or after the render
 * whatever happens.
 *
 * The scene's shape (every object, its draws, lights and draws marked to come
 * after the pyramid, in walk order) is built again only when the occludee
 * registry changed or an object was added or removed anywhere in the scene;
 * whether a draw is the second pass's this frame (its material, its role, its
 * last answer) is asked each frame of that flat list, so a draw changing pass
 * is never missed.
 */
import type * as THREE from 'three';

/** An object of the scene with the range of `items` its subtree holds. */
interface Node {
  readonly object: THREE.Object3D;
  readonly start: number;
  end: number;
  readonly children: Node[];
}

const materialOf = (o: THREE.Object3D): THREE.Material | THREE.Material[] | undefined => (o as THREE.Mesh).material;

export class SecondPassRoots {
  private scene: THREE.Object3D | null = null;
  private registryVersion = -1;
  private stale = true;
  /** The scene's top-level objects. */
  private top: Node[] = [];
  /** Draws, lights and draws after the pyramid in walk order; `always[i]`: never skipped (a light, a draw after the pyramid). */
  private items: THREE.Object3D[] = [];
  private always = new Uint8Array(0);
  /** Second-pass items before index i this frame. */
  private before = new Int32Array(1);
  /** Every object listened to for children added or removed. */
  private readonly watched: THREE.Object3D[] = [];
  private readonly onChange = (): void => {
    this.stale = true;
  };
  /** Times the scene's shape was built (for tests). */
  builds = 0;
  /** The last frame: subtrees hidden from the second render's walk, the draws in them, and every draw of the scene. */
  readonly last = { subtrees: 0, draws: 0, of: 0 };

  constructor(
    /** Whether `o`'s draw is the second render's this frame. */
    private readonly drawsInSecond: (o: THREE.Object3D, material: THREE.Material | THREE.Material[]) => boolean,
    /** Whether `o` must be drawn after the pyramid whatever its pass. */
    private readonly afterPyramid: (o: THREE.Object3D) => boolean,
  ) {}

  /** Hide each largest subtree of `scene` that draws nothing in the second render, pushing it to `hidden`. */
  hide(scene: THREE.Object3D, registryVersion: number, hidden: THREE.Object3D[]): void {
    if (this.stale || scene !== this.scene || registryVersion !== this.registryVersion) this.build(scene, registryVersion);
    const n = this.items.length;
    for (let i = 0; i < n; i++) {
      const o = this.items[i]!;
      const m = materialOf(o);
      const second = this.always[i] === 1 || (m !== undefined && this.drawsInSecond(o, m));
      this.before[i + 1] = this.before[i]! + (second ? 1 : 0);
    }
    this.last.subtrees = 0;
    this.last.draws = 0;
    this.last.of = n;
    this.hideIn(this.top, hidden);
  }

  private hideIn(nodes: readonly Node[], hidden: THREE.Object3D[]): void {
    for (const node of nodes) {
      // Nothing drawn below (an empty group): nothing to save.
      if (node.end === node.start || !node.object.visible) continue;
      if (this.before[node.end] === this.before[node.start]) {
        node.object.visible = false;
        hidden.push(node.object);
        this.last.subtrees += 1;
        this.last.draws += node.end - node.start;
      } else {
        this.hideIn(node.children, hidden);
      }
    }
  }

  private build(scene: THREE.Object3D, registryVersion: number): void {
    this.unwatch();
    this.scene = scene;
    this.registryVersion = registryVersion;
    this.stale = false;
    this.builds += 1;
    const items: THREE.Object3D[] = [];
    const always: number[] = [];
    const visit = (o: THREE.Object3D): Node => {
      this.watch(o);
      const node: Node = { object: o, start: items.length, end: 0, children: [] };
      if ((o as THREE.Light).isLight === true || this.afterPyramid(o)) {
        items.push(o);
        always.push(1);
      } else if (materialOf(o) !== undefined) {
        items.push(o);
        always.push(0);
      }
      for (const c of o.children) node.children.push(visit(c));
      node.end = items.length;
      return node;
    };
    this.watch(scene);
    this.top = scene.children.map(visit);
    this.items = items;
    this.always = Uint8Array.from(always);
    this.before = new Int32Array(items.length + 1);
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
    this.top = [];
    this.items = [];
    this.scene = null;
    this.stale = true;
  }
}
