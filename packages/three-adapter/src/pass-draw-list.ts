/**
 * What a frame's renders draw, found in one walk of the scene. Three walks the whole scene for every render: a
 * two-pass frame with a sun shadow is three walks over every node of a city, most of them groups, copies out of
 * view and draws the pass has no use for. Here the scene is walked once, before the first render; each render is
 * then handed a flat list of its own draws as the scene's children, for as long as three looks through them.
 *
 * Three stays the judge: it tests what it is handed again (visible, layers, frustum) and sorts it, so a list may
 * hold too much, never too little. What gives its children more than a place (a light, a level of detail, a group
 * that orders or clips) is handed on whole.
 *
 * The scene is its own again at the render's first draw: a draw can render a shadow map, or run a hook that reads
 * the scene.
 */
import * as THREE from 'three';

type Drawable = THREE.Object3D & {
  isMesh?: boolean;
  isSprite?: boolean;
  isLine?: boolean;
  isPoints?: boolean;
  isLight?: boolean;
  isLOD?: boolean;
  isGroup?: boolean;
  isBundleGroup?: boolean;
  isClippingGroup?: boolean;
  isSkinnedMesh?: boolean;
  isInstancedMesh?: boolean;
  boundingSphere?: THREE.Sphere | null;
  geometry: THREE.BufferGeometry;
};

const NONE: THREE.Object3D[] = [];
const PLANES = 6;
const _frustum = new THREE.Frustum();
const _projection = new THREE.Matrix4();

/** The list of the frame being drawn, by scene. */
const drawing = new WeakMap<THREE.Object3D, PassDrawList>();

/** The list of `scene`'s frame, while its renders run (null: none runs). */
export function passDrawListOf(scene: THREE.Object3D): PassDrawList | null {
  return drawing.get(scene) ?? null;
}

export class PassDrawList {
  /** What the view may draw. */
  readonly inView: THREE.Object3D[] = [];
  /** What a shadow camera may draw. */
  readonly casters: THREE.Object3D[] = [];
  /** Handed on with all below them, to every render. */
  readonly whole: THREE.Object3D[] = [];
  /** Listed draws with children (listed on their own): handed on without them. */
  private readonly parents: THREE.Object3D[] = [];
  private readonly parentsChildren: THREE.Object3D[][] = [];
  private readonly handed: THREE.Object3D[] = [];
  private scene: THREE.Object3D | null = null;
  private children: THREE.Object3D[] | null = null;
  private readonly planes = new Float64Array(PLANES * 4);
  private culls = true;
  private viewMask = 0;

  /** Walk `scene` for a frame seen by `camera` (its world matrices are up to date). */
  collect(scene: THREE.Object3D, camera: THREE.Camera): void {
    this.inView.length = 0;
    this.casters.length = 0;
    this.whole.length = 0;
    this.parents.length = 0;
    this.scene = scene;
    this.viewMask = camera.layers.mask;
    // An array camera sees by its own cameras' frusta: three tests those.
    this.culls = (camera as THREE.ArrayCamera).isArrayCamera !== true;
    if (this.culls) {
      _projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      _frustum.setFromProjectionMatrix(_projection, camera.coordinateSystem, camera.reversedDepth);
      for (let i = 0; i < PLANES; i += 1) {
        const { normal, constant } = _frustum.planes[i]!;
        this.planes[i * 4] = normal.x;
        this.planes[i * 4 + 1] = normal.y;
        this.planes[i * 4 + 2] = normal.z;
        this.planes[i * 4 + 3] = constant;
      }
    }
    const { children } = scene;
    for (let i = 0; i < children.length; i += 1) this.visit(children[i] as Drawable);
    drawing.set(scene, this);
  }

  /** The next render of the scene looks through the view's draws `drawn` takes, until {@link end}. */
  beginView(drawn: (o: THREE.Object3D) => boolean): void {
    this.begin(this.inView, drawn);
  }

  /** The next render of the scene (a shadow map's) looks through the casters `drawn` takes (null: all), until {@link end}. */
  beginCasters(drawn: ((o: THREE.Object3D) => boolean) | null = null): void {
    this.begin(this.casters, drawn);
  }

  /** The scene is its own again. */
  end(): void {
    if (this.children === null) return;
    this.scene!.children = this.children;
    this.children = null;
    for (let i = 0; i < this.parents.length; i += 1) this.parents[i]!.children = this.parentsChildren[i]!;
  }

  /** The frame's renders are done: nothing of the scene is held. */
  clear(): void {
    this.end();
    if (this.scene !== null) drawing.delete(this.scene);
    this.scene = null;
    for (const list of [this.inView, this.casters, this.whole, this.parents, this.parentsChildren, this.handed]) list.length = 0;
  }

  private begin(from: readonly THREE.Object3D[], drawn: ((o: THREE.Object3D) => boolean) | null): void {
    const { scene, handed } = this;
    if (scene === null || this.children !== null) return;
    handed.length = 0;
    for (let i = 0; i < this.whole.length; i += 1) handed.push(this.whole[i]!);
    for (let i = 0; i < from.length; i += 1) {
      const o = from[i]!;
      if (o.visible && (drawn === null || drawn(o))) handed.push(o);
    }
    for (let i = 0; i < this.parents.length; i += 1) {
      const p = this.parents[i]!;
      this.parentsChildren[i] = p.children;
      p.children = NONE;
    }
    this.children = scene.children;
    scene.children = handed;
  }

  private visit(o: Drawable): void {
    if (!o.visible) return;
    if (o.isLight === true || o.isLOD === true || o.isBundleGroup === true || o.isClippingGroup === true || (o.isGroup === true && o.renderOrder !== 0)) {
      this.whole.push(o);
      return;
    }
    const { children } = o;
    for (let i = 0; i < children.length; i += 1) this.visit(children[i] as Drawable);
    if (o.isMesh !== true && o.isSprite !== true && o.isLine !== true && o.isPoints !== true) return;
    const casts = o.castShadow;
    const seen = (o.layers.mask & this.viewMask) !== 0 && !this.outside(o);
    if (casts) this.casters.push(o);
    if (seen) this.inView.push(o);
    if ((casts || seen) && children.length > 0) this.parents.push(o);
  }

  /** Whether a mesh lies outside the view by its geometry's sphere, as three tests it (one with bounds of its own is three's to test). */
  private outside(o: Drawable): boolean {
    if (!this.culls || !o.frustumCulled || o.isMesh !== true || o.isSkinnedMesh === true || o.isInstancedMesh === true || o.boundingSphere !== undefined) return false;
    const g = o.geometry;
    if (g.boundingSphere === null) g.computeBoundingSphere();
    const { center: c, radius } = g.boundingSphere!;
    const e = o.matrixWorld.elements;
    const x = e[0]! * c.x + e[4]! * c.y + e[8]! * c.z + e[12]!;
    const y = e[1]! * c.x + e[5]! * c.y + e[9]! * c.z + e[13]!;
    const z = e[2]! * c.x + e[6]! * c.y + e[10]! * c.z + e[14]!;
    const r = radius * Math.sqrt(Math.max(
      e[0]! * e[0]! + e[1]! * e[1]! + e[2]! * e[2]!,
      e[4]! * e[4]! + e[5]! * e[5]! + e[6]! * e[6]!,
      e[8]! * e[8]! + e[9]! * e[9]! + e[10]! * e[10]!,
    ));
    const p = this.planes;
    for (let k = 0; k < PLANES * 4; k += 4) {
      if (p[k]! * x + p[k + 1]! * y + p[k + 2]! * z + p[k + 3]! < -r) return true;
    }
    return false;
  }
}
