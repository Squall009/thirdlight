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
 * What takes part in no render though it is shown can be said to {@link standAside}: it is in no list then, and a look
 * takes no longer for it.
 */
import type * as THREE from 'three';

import { SIDE_BY_SIDE_KEY } from './batch-members';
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
  /** A batch whose members lie side by side with those of all others (`batch-members.ts`): draws. */
  sideBySide: 4,
} as const;

function kindOf(o: Node): number {
  if (o.isLight === true || o.isLOD === true || o.isBundleGroup === true || o.isClippingGroup === true) return FLAT.whole;
  if (o.isGroup === true) return FLAT.group;
  if (o.userData?.[SIDE_BY_SIDE_KEY] === true) return FLAT.sideBySide;
  return o.isMesh === true || o.isSprite === true || o.isLine === true || o.isPoints === true ? FLAT.draw : FLAT.plain;
}

type See = (o: THREE.Object3D, sideBySide: boolean) => void;

/** How often what stands aside below a child of a scene changed, by that child. */
interface Asides {
  changes: number;
}

interface AsideCarrier extends THREE.Object3D {
  _tlAside?: boolean;
}

interface FlatSceneCarrier extends THREE.Object3D {
  _tlFlatScene?: FlatScene;
}

const asidesBelow = new WeakMap<THREE.Object3D, Asides>();

function asidesOf(root: THREE.Object3D): Asides {
  let a = asidesBelow.get(root);
  if (a === undefined) asidesBelow.set(root, (a = { changes: 0 }));
  return a;
}

/** What comes below one that stands aside may well be drawn. */
const joined = (e: { readonly target: THREE.Object3D }): void => standAside(e.target, false);

/**
 * Whether `o`, somewhere below a child of the scene, takes part in no render with all below it, though it is shown: no
 * view sees it, and it casts nothing. Whoever says so answers for it, and says so again when it does; `o` does of itself
 * when something is added to it.
 */
export function standAside(o: THREE.Object3D, on: boolean): void {
  const c = o as AsideCarrier;
  if ((c._tlAside === true) === on) return;
  if (on) {
    c._tlAside = true;
    o.addEventListener('childadded', joined);
  } else {
    c._tlAside = false;
    o.removeEventListener('childadded', joined);
  }
  let root = o;
  while (root.parent !== null && root.parent.parent !== null) root = root.parent;
  asidesOf(root).changes += 1;
}

/** A child of the scene with children of its own, and all below it but what stands aside. */
interface Branch {
  /** What stands aside below it, and how often that had changed when it was listed. */
  readonly asides: Asides;
  readonly changes: number;
  readonly nodes: THREE.Object3D[];
  readonly kinds: number[];
  /** The place of the first node that is not below this one. */
  readonly ends: number[];
  /** Its parent node, which of that one's children it is, and how many it has itself (-1: they are not listed). */
  readonly parentNodes: (THREE.Object3D | null)[];
  readonly places: number[];
  readonly counts: number[];
}

function list(b: Branch, o: Node, parentNode: THREE.Object3D | null, place: number): void {
  const at = b.nodes.length;
  const kind = kindOf(o);
  b.nodes.push(o);
  b.kinds.push(kind);
  b.parentNodes.push(parentNode);
  b.places.push(place);
  b.ends.push(at + 1);
  b.counts.push(kind === FLAT.whole ? -1 : o.children.length);
  if (kind === FLAT.whole) return;
  const { children } = o;
  for (let i = 0; i < children.length; i += 1) if ((children[i]! as AsideCarrier)._tlAside !== true) list(b, children[i]!, o, i);
  b.ends[at] = b.nodes.length;
}

function branchOf(root: THREE.Object3D): Branch {
  const asides = asidesOf(root);
  const b: Branch = { asides, changes: asides.changes, nodes: [], kinds: [], ends: [], parentNodes: [], places: [], counts: [] };
  list(b, root, null, 0);
  return b;
}

/** Whether the branch is what it was when it was listed, as far as it is visible. */
function holds(b: Branch): boolean {
  if (b.changes !== b.asides.changes) return false;
  const { nodes, ends, parentNodes, places, counts } = b;
  const len = nodes.length;
  if (len === 0) return true;
  const root = nodes[0]!;
  if (!root.visible) return true;
  const rootCount = counts[0]!;
  if (rootCount !== -1 && rootCount !== root.children.length) return false;
  for (let k = 1; k < len; ) {
    const o = nodes[k]!;
    if (parentNodes[k]!.children[places[k]!] !== o) return false;
    if (!o.visible) {
      k = ends[k]!;
      continue;
    }
    const c = counts[k]!;
    if (c !== -1 && c !== o.children.length) return false;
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
   * Go through what is visible of `scene`: `see` hears of each node that draws (`sideBySide`: it is a batch whose members
   * are asked elsewhere), `whole` of each that is handed on with all below it. The scene must be its own (no list is
   * handed to three for it). `rests`: children that are passed by where they still are, without a look at them.
   * `membersApart`: so are those batches.
   */
  look(scene: THREE.Object3D, see: See, whole: (o: THREE.Object3D) => void, rests: PassedBy | null = null, membersApart = false): void {
    const { children } = scene;
    const len = children.length;
    const { roots, kinds, branches } = this;
    if (rests !== null) {
      const passedArr = rests.passed;
      for (let i = 0; i < len; i += 1) {
        const o = children[i]!;
        const passed = passedArr[i];
        if (passed === o) continue;
        const sameRoot = roots[i] === o;
        // (One that was here at the last walk already is no resting one that came to this place: that is asked of the others.)
        if ((passed !== undefined || !sameRoot) && rests.elsewhere(i, o)) {
          this.take(i, o);
          continue;
        }
        rests.at = i;
        if (!sameRoot) {
          this.take(i, o);
          rests.came(i);
        }
        const kind = kinds[i]!;
        if (kind === FLAT.draw && rests.awake(i, o)) continue;
        if (membersApart && kind === FLAT.sideBySide) continue;
        if (!o.visible) continue;
        let b = branches[i]!;
        if (b === null) {
          if (o.children.length > 0 && kind !== FLAT.whole) {
            b = this.branch(i, o);
          } else {
            if (kind === FLAT.draw || kind === FLAT.sideBySide) see(o, kind === FLAT.sideBySide);
            else if (kind === FLAT.whole || (kind === FLAT.group && o.renderOrder !== 0)) whole(o);
            continue;
          }
        } else if (!holds(b)) b = this.branch(i, o);
        rests.at = -1;
        through(b, see, whole);
      }
      rests.at = -1;
      rests.looked(len);
    } else {
      for (let i = 0; i < len; i += 1) {
        const o = children[i]!;
        if (roots[i] !== o) this.take(i, o);
        const kind = kinds[i]!;
        if (membersApart && kind === FLAT.sideBySide) continue;
        if (!o.visible) continue;
        let b = branches[i]!;
        if (b === null) {
          if (o.children.length > 0 && kind !== FLAT.whole) {
            b = this.branch(i, o);
          } else {
            if (kind === FLAT.draw || kind === FLAT.sideBySide) see(o, kind === FLAT.sideBySide);
            else if (kind === FLAT.whole || (kind === FLAT.group && o.renderOrder !== 0)) whole(o);
            continue;
          }
        } else if (!holds(b)) b = this.branch(i, o);
        through(b, see, whole);
      }
    }
    roots.length = kinds.length = branches.length = len;
  }

  private take(i: number, o: THREE.Object3D): void {
    this.roots[i] = o;
    this.kinds[i] = kindOf(o);
    this.branches[i] = o.children.length === 0 ? null : (this.known.get(o) ?? null);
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

function through(b: Branch, see: See, whole: (o: THREE.Object3D) => void): void {
  const { nodes, kinds, ends } = b;
  const len = nodes.length;
  for (let k = 0; k < len; ) {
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
    if (kind === FLAT.draw || kind === FLAT.sideBySide) see(o, kind === FLAT.sideBySide);
    k += 1;
  }
}

const flats = new WeakMap<THREE.Object3D, FlatScene>();

/**
 * Those of the children of `scene` that rest, by their places (null: none do). Such a one has nothing below it, and its
 * owner writes its matrices: whoever goes through the children for either passes by it where it still is.
 */
export function restingIn(scene: THREE.Object3D): readonly (THREE.Object3D | undefined)[] | null {
  let flat = (scene as FlatSceneCarrier)._tlFlatScene;
  if (flat === undefined) {
    flat = flats.get(scene);
    if (flat !== undefined) (scene as FlatSceneCarrier)._tlFlatScene = flat;
  }
  return flat?.rests?.passed ?? null;
}

/** The lists of `scene`, one set for whoever looks. */
export function flatSceneOf(scene: THREE.Object3D): FlatScene {
  let flat = (scene as FlatSceneCarrier)._tlFlatScene;
  if (flat !== undefined) return flat;
  flat = flats.get(scene);
  if (flat === undefined) flats.set(scene, (flat = new FlatScene()));
  (scene as FlatSceneCarrier)._tlFlatScene = flat;
  return flat;
}
