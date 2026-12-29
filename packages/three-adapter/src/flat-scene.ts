/**
 * A scene's tree as flat lists, kept from look to look: its nodes in the order of a walk, what kind of thing each is,
 * and where what is below it ends. A city's scene is thousands of nodes, gone through several times a frame; most of
 * a walk goes into asking each of them what it is, which never changes.
 *
 * Nobody tells of a change of the tree (whoever likes may add to it), so every look makes sure of it as it goes: a
 * node must still be the same child of the same parent, with as many children as it had. A branch (one of the scene's
 * children with all below it) that is not what it was is listed anew then and there. What is hidden is not looked
 * into, as in a walk; it is made sure of once it is shown.
 */
import type * as THREE from 'three';

import type { PassedBy } from './resting-draws';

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

export class FlatScene {
  /** The scene's children as they were last looked through, what each is, and its branch (null: it has no children). */
  private readonly roots: THREE.Object3D[] = [];
  private readonly kinds: number[] = [];
  private readonly branches: (Branch | null)[] = [];
  /** The branches by their root: one that only came to another place among the children is not listed again. */
  private readonly known = new WeakMap<THREE.Object3D, Branch>();
  /** Those of the scene's children that rest in the view's recordings (null: nobody says so). */
  rests: PassedBy | null = null;
  /** Branches listed since the list was made. */
  listings = 0;

  /**
   * Go through what is visible of `scene`: `see` hears of each node that draws, `whole` of each that is handed on with
   * all below it. The scene must be its own (no list is handed to three for it). `rests`: children that are passed by
   * where they still are, without a look at them.
   */
  look(scene: THREE.Object3D, see: (o: THREE.Object3D) => void, whole: (o: THREE.Object3D) => void, rests: PassedBy | null = null): void {
    const { children } = scene;
    const { roots, kinds, branches } = this;
    for (let i = 0; i < children.length; i += 1) {
      const o = children[i]!;
      if (rests !== null) {
        if (rests.passed[i] === o || rests.elsewhere(i, o)) continue;
        rests.at = i;
      }
      if (roots[i] !== o) this.take(i, o);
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
      if (rests !== null) rests.at = -1;
      through(b, see, whole);
    }
    if (rests !== null) {
      rests.at = -1;
      rests.looked(children.length);
    }
    roots.length = kinds.length = branches.length = children.length;
  }

  private take(i: number, o: THREE.Object3D): void {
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

/** The lists of `scene`, one set for whoever looks. */
export function flatSceneOf(scene: THREE.Object3D): FlatScene {
  let flat = flats.get(scene);
  if (flat === undefined) flats.set(scene, (flat = new FlatScene()));
  return flat;
}
