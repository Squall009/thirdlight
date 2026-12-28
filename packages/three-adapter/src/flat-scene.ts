/**
 * A scene's tree as flat lists, kept from look to look: its nodes in the order of a walk, what kind of thing each is,
 * and where what is below it ends. A city's scene is thousands of nodes, gone through several times a frame; most of
 * a walk goes into asking each of them what it is, which never changes.
 *
 * Nobody tells of a change of the tree (whoever likes may add to it), so every look makes sure of it as it goes: a
 * node must still be the same child of the same parent, with as many children as it had. A branch (one of the scene's
 * children with all below it) that is not what it was is listed anew then and there. What is hidden is not looked
 * into, as in a walk; it is made sure of once it is shown.
 *
 * Of a child at rest (`resting.ts`) only its place among the scene's children is made sure of: it is not handed on,
 * whoever looks takes it from the table of those.
 */
import type * as THREE from 'three';

import { restOf, Resting, type Rest } from './resting';

type Node = THREE.Object3D & {
  isMesh?: boolean;
  isSprite?: boolean;
  isLine?: boolean;
  isPoints?: boolean;
  isLight?: boolean;
  isLOD?: boolean;
  isGroup?: boolean;
  isBundleGroup?: boolean;
  isClippingGroup?: boolean;
};

/** What a node is to a render's list. */
export const FLAT = {
  /** Draws nothing itself. */
  plain: 0,
  /** The same, but what is below it is drawn in an order of its own once it has one. */
  group: 1,
  /** Draws. */
  draw: 2,
  /** Gives what is below it more than a place (a light, a level of detail, a group of its own rules): not looked into. */
  whole: 3,
} as const;

function kindOf(o: Node): number {
  if (o.isLight === true || o.isLOD === true || o.isBundleGroup === true || o.isClippingGroup === true) return FLAT.whole;
  if (o.isGroup === true) return FLAT.group;
  return o.isMesh === true || o.isSprite === true || o.isLine === true || o.isPoints === true ? FLAT.draw : FLAT.plain;
}

/** A child of the scene with children of its own, and all below it. */
interface Branch {
  readonly nodes: THREE.Object3D[];
  readonly kinds: number[];
  /** The place of the first node that is not below this one. */
  readonly ends: number[];
  /** The place of its parent, which of that one's children it is, and how many it has itself (-1: they are not listed). */
  readonly parents: number[];
  readonly places: number[];
  readonly counts: number[];
}

function list(b: Branch, o: Node, parent: number, place: number): void {
  const at = b.nodes.length;
  const kind = kindOf(o);
  b.nodes.push(o);
  b.kinds.push(kind);
  b.parents.push(parent);
  b.places.push(place);
  b.ends.push(at + 1);
  b.counts.push(kind === FLAT.whole ? -1 : o.children.length);
  if (kind === FLAT.whole) return;
  const { children } = o;
  for (let i = 0; i < children.length; i += 1) list(b, children[i]!, at, i);
  b.ends[at] = b.nodes.length;
}

function branchOf(root: THREE.Object3D): Branch {
  const b: Branch = { nodes: [], kinds: [], ends: [], parents: [], places: [], counts: [] };
  list(b, root, -1, 0);
  return b;
}

/** Whether the branch is what it was when it was listed, as far as it is visible. */
function holds(b: Branch): boolean {
  const { nodes, ends, parents, places, counts } = b;
  for (let k = 0; k < nodes.length; ) {
    const o = nodes[k]!;
    if (k > 0 && nodes[parents[k]!]!.children[places[k]!] !== o) return false;
    if (!o.visible) {
      k = ends[k]!;
      continue;
    }
    if (counts[k] !== -1 && counts[k] !== o.children.length) return false;
    k += 1;
  }
  return true;
}

/** How far ahead a child is looked for among those of the last look, and how often in one look. */
const AHEAD = 16;
const SHIFTS_A_LOOK = 32;

export class FlatScene {
  /** The scene's children as they were last looked through, what each is, and its branch (null: it has no children). */
  private readonly roots: THREE.Object3D[] = [];
  private readonly kinds: number[] = [];
  private readonly branches: (Branch | null)[] = [];
  /** Its rest, of a child that is at rest. */
  private readonly rests: (Rest | null)[] = [];
  /** The children at rest. */
  readonly resting = new Resting();
  private laid = 0;
  private woken = 0;
  /** The rests whose place was given up in this look (they are awake unless their object turned up at another). */
  private readonly loose: Rest[] = [];
  private looks = 0;
  /** The branches by their root: one that only came to another place among the children is not listed again. */
  private readonly known = new WeakMap<THREE.Object3D, Branch>();
  /** Branches listed since the list was made. */
  listings = 0;

  /**
   * Go through what is visible of `scene`: `see` hears of each node that draws, `whole` of each that is handed on with
   * all below it. The scene must be its own (no list is handed to three for it).
   */
  look(scene: THREE.Object3D, see: (o: THREE.Object3D) => void, whole: (o: THREE.Object3D) => void): void {
    const { children } = scene;
    const { roots, kinds, branches, rests, resting } = this;
    resting.look();
    this.looks += 1;
    const laid = resting.laid !== this.laid;
    this.laid = resting.laid;
    // (A rest is not looked at unless one of them ended: that is one more thing to fetch for each.)
    const woken = resting.woken !== this.woken;
    this.woken = resting.woken;
    let shifts = 0;
    for (let i = 0; i < children.length; i += 1) {
      const o = children[i]!;
      if (roots[i] !== o && (shifts >= SHIFTS_A_LOOK || (shifts += 1, !this.shift(i, children)))) this.take(i, o);
      if (laid && (rests[i] = restOf(o)) !== null) rests[i]!.placed = true;
      const rest = rests[i]!;
      if (rest !== null) {
        if (!woken || !rest.over) continue;
        rests[i] = null;
      }
      if (!o.visible) continue;
      let b = branches[i]!;
      if (b === null) {
        if (o.children.length > 0 && kinds[i] !== FLAT.whole) {
          b = this.branch(i, o);
        } else {
          const kind = kinds[i]!;
          if (kind === FLAT.draw) see(o);
          else if (kind === FLAT.whole || (kind === FLAT.group && o.renderOrder !== 0)) whole(o);
          continue;
        }
      } else if (!holds(b)) b = this.branch(i, o);
      through(b, see, whole);
    }
    for (let i = children.length; i < rests.length; i += 1) this.gone(i);
    for (const rest of this.loose) if (rest.seen !== this.looks) resting.wake(rest);
    this.loose.length = 0;
    // (Laid down below another object: such a one is gone through with its branch.)
    if (laid) for (let row = resting.count - 1; row >= 0; row -= 1) if (!resting.rests[row]!.placed) resting.wake(resting.rests[row]!);
    roots.length = kinds.length = branches.length = rests.length = children.length;
  }

  /** Those of the scene's children that may not be at rest as they were at the last look (`children`: of the scene as it is). */
  eachAwake(children: readonly THREE.Object3D[], see: (o: THREE.Object3D) => void): void {
    const { roots, rests, resting } = this;
    const quiet = resting.noted.length === 0 && resting.woken === this.woken;
    for (let i = 0; i < children.length; i += 1) {
      const o = children[i]!;
      const rest = roots[i] === o ? rests[i]! : restOf(o);
      if (rest === null || (!quiet && (rest.over || rest.noted))) see(o);
    }
  }

  /** Some of the last look's children are gone from the place `i`, or one came there: those after them are taken along (false: it is neither). */
  private shift(i: number, children: readonly THREE.Object3D[]): boolean {
    const { roots, kinds, branches, rests } = this;
    const o = children[i]!;
    for (let gone = 1; gone <= AHEAD && i + gone < roots.length; gone += 1) {
      if (roots[i + gone] !== o) continue;
      for (let k = 0; k < gone; k += 1) this.gone(i + k);
      for (const list of [roots, kinds, branches, rests]) list.splice(i, gone);
      return true;
    }
    if (i + 1 >= children.length || roots[i] === undefined || roots[i] !== children[i + 1]) return false;
    for (const list of [roots, kinds, branches, rests] as unknown[][]) list.splice(i, 0, null);
    this.take(i, o);
    return true;
  }

  /** The last look's child `i` is not there any more. */
  private gone(i: number): void {
    const rest = this.rests[i] ?? null;
    if (rest !== null) this.loose.push(rest);
  }

  private take(i: number, o: THREE.Object3D): void {
    this.gone(i);
    // (Many come and go at once as one walks through a city: what only came to another place rests on.)
    const rest = restOf(o);
    if (rest !== null) rest.seen = this.looks;
    this.rests[i] = rest;
    this.roots[i] = o;
    this.kinds[i] = kindOf(o);
    this.branches[i] = this.known.get(o) ?? null;
  }

  /** The branch of the scene's child `i`, listed now. */
  private branch(i: number, o: THREE.Object3D): Branch {
    const b = branchOf(o);
    this.known.set(o, b);
    this.branches[i] = b;
    this.listings += 1;
    return b;
  }
}

function through(b: Branch, see: (o: THREE.Object3D) => void, whole: (o: THREE.Object3D) => void): void {
  const { nodes, kinds, ends } = b;
  for (let k = 0; k < nodes.length; ) {
    const o = nodes[k]!;
    if (!o.visible) {
      k = ends[k]!;
      continue;
    }
    const kind = kinds[k]!;
    if (kind === FLAT.whole || (kind === FLAT.group && o.renderOrder !== 0)) {
      whole(o);
      k = ends[k]!;
      continue;
    }
    if (kind === FLAT.draw) see(o);
    k += 1;
  }
}

const flats = new WeakMap<THREE.Object3D, FlatScene>();

/** The lists of `scene`, if anybody looked at it (null: nothing of it is at rest). */
export function knownFlatScene(scene: THREE.Object3D): FlatScene | null {
  return flats.get(scene) ?? null;
}

/** The lists of `scene`, one set for whoever looks. */
export function flatSceneOf(scene: THREE.Object3D): FlatScene {
  let flat = flats.get(scene);
  if (flat === undefined) flats.set(scene, (flat = new FlatScene()));
  return flat;
}
