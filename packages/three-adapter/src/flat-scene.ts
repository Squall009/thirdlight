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
 * Of an object at rest (`resting.ts`) only its place among its parent's children is made sure of: it is not handed on,
 * whoever looks takes it from the table of those. What it hangs in is looked at: once that is hidden, or gone, all at
 * rest below it are awake. A group with nothing but such below it (a voxel world has one for each chunk) is itself
 * passed over: it is `closed`, with a watch on what is asked of it.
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

type Still = THREE.Object3D & { tlStill?: boolean; tlPlacedBelow?: Float64Array; tlClosed?: Closed | null; tlOpened?: number };

/** Whether all below `o` is at rest, as it was at the last look: its walks need not go there while no rest was written to. */
export function stillBelow(o: THREE.Object3D): boolean {
  return (o as Still).tlStill === true;
}

/** Whether all below `o` was placed by the world matrix it has now, at the last walk that went there. */
export function placedBelow(o: THREE.Object3D): boolean {
  const at = (o as Still).tlPlacedBelow;
  const e = o.matrixWorld.elements;
  if (at === undefined) return false;
  for (let i = 0; i < 16; i += 1) if (at[i] !== e[i]) return false;
  return true;
}

/** All below `o` is placed by the world matrix it has now. */
export function notePlacedBelow(o: THREE.Object3D): void {
  ((o as Still).tlPlacedBelow ??= new Float64Array(16)).set(o.matrixWorld.elements);
}

/** All below `o` rests from now on, until something comes to it (what comes is not placed yet). */
function stillFrom(o: Still): void {
  o.tlStill = true;
  o.tlPlacedBelow?.fill(Number.NaN);
  o.addEventListener('childadded', stirs);
}

const stirs = ({ target }: { target: unknown }): void => {
  (target as Still).tlStill = false;
};

/** What is asked of a group that is passed over. */
const ASKED = ['visible', 'renderOrder', 'matrixAutoUpdate', 'matrixWorldNeedsUpdate'] as const;
/** How often a group is closed, at most: one that is shown and hidden all the time is looked at. */
const OPENED = 16;

/** The watch on a group that is passed over with all below it. */
class Closed {
  noted = false;
  /** Something came to it or left it. */
  grew = false;
  readonly now: unknown[];
  readonly was: readonly unknown[];

  constructor(
    readonly object: Still,
    public branch: Branch,
    public at: number,
    private readonly told: Closed[],
  ) {
    this.was = ASKED.map((name) => object[name]);
    this.now = [...this.was];
    object.tlClosed = this;
    Object.defineProperties(object, CLOSED_FIELDS);
    object.addEventListener('childadded', growsOrShrinks);
    object.addEventListener('childremoved', growsOrShrinks);
  }

  note(): void {
    if (!this.noted) this.told.push(this);
    this.noted = true;
  }

  holds(): boolean {
    return !this.grew && this.now.every((v, i) => v === this.was[i]);
  }

  /** The group is an object like others again. */
  end(): void {
    const { object: o } = this;
    o.removeEventListener('childadded', growsOrShrinks);
    o.removeEventListener('childremoved', growsOrShrinks);
    ASKED.forEach((name, i) => Object.defineProperty(o, name, { configurable: true, enumerable: true, writable: true, value: this.now[i] }));
    o.tlClosed = null;
  }
}

const growsOrShrinks = ({ target }: { target: unknown }): void => {
  const c = (target as Still).tlClosed ?? null;
  if (c === null) return;
  c.grew = true;
  c.note();
};

const CLOSED_FIELDS: PropertyDescriptorMap = Object.fromEntries(ASKED.map((name, i) => [name, {
  configurable: true,
  enumerable: true,
  get(this: Still): unknown {
    return this.tlClosed!.now[i];
  },
  set(this: Still, v: unknown): void {
    const c = this.tlClosed!;
    if (c.now[i] === v) return;
    c.now[i] = v;
    c.note();
  },
}]));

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
  /** The rest of each that is at rest, and the watch of each that is passed over with all below it. */
  readonly rests: (Rest | null)[];
  readonly closed: (Closed | null)[];
  /** Whether there may be any at rest, and the look that last found its root at another place. */
  rested: boolean;
  seen: number;
  /** The place of each node (made once it is asked for). */
  at: Map<THREE.Object3D, number> | null;
}

function list(b: Branch, o: Node, parent: number, place: number): void {
  const at = b.nodes.length;
  const kind = kindOf(o);
  b.nodes.push(o);
  b.kinds.push(kind);
  b.parents.push(parent);
  b.places.push(place);
  b.ends.push(at + 1);
  b.rests.push(null);
  b.closed.push(null);
  b.counts.push(kind === FLAT.whole ? -1 : o.children.length);
  if (kind === FLAT.whole) return;
  const { children } = o;
  for (let i = 0; i < children.length; i += 1) list(b, children[i]!, at, i);
  b.ends[at] = b.nodes.length;
}

/** `rest` is that of the node at `k`. */
function put(b: Branch, k: number, rest: Rest): void {
  b.rests[k] = rest;
  b.rested = true;
  rest.where = b;
  rest.at = k;
}

/** Whether there is nothing but what rests or is passed over below the node at `k`. */
function covered(b: Branch, k: number): boolean {
  for (let c = k + 1; c < b.ends[k]!; c = b.ends[c]!) if (b.rests[c] === null && b.closed[c] === null) return false;
  return b.ends[k]! > k + 1;
}

function placeIn(b: Branch, o: THREE.Object3D): number | undefined {
  b.at ??= new Map(b.nodes.map((n, k) => [n, k]));
  return b.at.get(o);
}

function branchOf(root: THREE.Object3D): Branch {
  const b: Branch = { nodes: [], kinds: [], ends: [], parents: [], places: [], counts: [], rests: [], closed: [], rested: false, seen: 0, at: null };
  list(b, root, -1, 0);
  return b;
}

const NONE: readonly THREE.Object3D[] = [];

/** Whether the branch is what it was when it was listed, as far as it is visible. */
function holds(b: Branch): boolean {
  const { nodes, ends, parents, places, counts, rests, closed } = b;
  let parent = -1;
  let siblings: readonly THREE.Object3D[] = NONE;
  for (let k = 0; k < nodes.length; ) {
    const o = nodes[k]!;
    if (parents[k]! !== parent) siblings = nodes[(parent = parents[k]!)]!.children;
    if (k > 0 && siblings[places[k]!] !== o) return false;
    if (rests[k] !== null || closed[k] !== null) {
      k = ends[k]!;
      continue;
    }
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
/** More than so many laid down are looked for all at once. */
const FEW = 4;
/** So many that woke are looked for all at once. */
const MANY = 32;

export class FlatScene {
  /** The scene's children as they were last looked through, what each is, and its branch (null: it has no children). */
  private readonly roots: THREE.Object3D[] = [];
  private readonly kinds: number[] = [];
  private readonly branches: (Branch | null)[] = [];
  /** Its rest, of a child that is at rest. */
  private readonly rests: (Rest | null)[] = [];
  /** What is at rest of it. */
  readonly resting = new Resting();
  private woken = 0;
  /** The rests whose place was given up in this look (they are awake unless their object turned up at another). */
  private readonly loose: Rest[] = [];
  /** The same of branches with some at rest. */
  private readonly looseBranches: Branch[] = [];
  /** The closed groups that were written to since the last look. */
  private readonly told: Closed[] = [];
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
    this.openTold();
    this.placeEnded();
    if (resting.fresh.length > 0) this.placeFresh(scene);
    this.woken = resting.woken;
    let shifts = 0;
    for (let i = 0; i < children.length; i += 1) {
      const o = children[i]!;
      if (roots[i] !== o && (shifts >= SHIFTS_A_LOOK || (shifts += 1, !this.shift(i, children)))) this.take(i, o);
      if (rests[i] !== null) continue;
      let b = branches[i]!;
      if (!o.visible) {
        if (b !== null && b.rested) this.wakeBelow(b, 0);
        continue;
      }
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
      this.through(b, see, whole);
    }
    for (let i = children.length; i < rests.length; i += 1) this.gone(i);
    for (const rest of this.loose) if (rest.seen !== this.looks) resting.wake(rest);
    this.loose.length = 0;
    for (const b of this.looseBranches) if (b.seen !== this.looks) this.wakeBelow(b, 0);
    this.looseBranches.length = 0;
    roots.length = kinds.length = branches.length = rests.length = children.length;
  }

  /** Whether nothing that rests or is passed over was written to since the last look. */
  get quiet(): boolean {
    return this.resting.noted.length === 0 && this.told.length === 0;
  }

  /** Those of the scene's children that may not be at rest as they were at the last look (`children`: of the scene as it is). */
  eachAwake(children: readonly THREE.Object3D[], see: (o: THREE.Object3D) => void): void {
    const { roots, rests, resting } = this;
    const quiet = resting.noted.length === 0 && resting.woken === this.woken;
    for (let i = 0; i < children.length; i += 1) {
      const o = children[i]!;
      const rest = roots[i] === o ? rests[i]! : restOf(o);
      // (One that hung in something else, or nobody knows where, is to be placed.)
      if (rest === null || (roots[i] !== o && (rest.where !== null || !rest.placed)) || (!quiet && (rest.over || rest.noted))) see(o);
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
    const b = this.branches[i] ?? null;
    if (b !== null && b.rested) this.looseBranches.push(b);
  }

  private take(i: number, o: THREE.Object3D): void {
    this.gone(i);
    // (Many come and go at once as one walks through a city: what only came to another place rests on.)
    const rest = restOf(o);
    if (rest !== null) rest.seen = this.looks;
    this.rests[i] = rest;
    this.roots[i] = o;
    this.kinds[i] = kindOf(o);
    const b = this.known.get(o) ?? null;
    if (b !== null) b.seen = this.looks;
    this.branches[i] = b;
  }

  /** Those laid down since the last look get their place. */
  private placeFresh(scene: THREE.Object3D): void {
    const { fresh } = this.resting;
    const { roots } = this;
    // (By the lists, not by who its parent is: a child of the scene may belong to something that is not in it, a model's levels do.)
    const places = fresh.length > FEW ? new Map(roots.map((o, i) => [o, i])) : null;
    const placeOf = (o: THREE.Object3D): number => (places === null ? roots.indexOf(o) : (places.get(o) ?? -1));
    for (const rest of fresh) {
      if (rest.over) continue;
      const { object } = rest;
      const i = placeOf(object);
      if (i >= 0 || object.parent === scene) {
        // (One that came to another place since is found there.)
        if (i >= 0) this.rests[i] = rest;
        rest.placed = true;
        continue;
      }
      // (What hangs in something that left the scene is not in it, though its branch is known.)
      let b: Branch | undefined;
      for (let root = object.parent; root !== null && root !== scene; root = root.parent) {
        const known = this.known.get(root);
        if (known === undefined || (root.parent !== scene && placeOf(root) < 0)) continue;
        b = known;
        break;
      }
      const k = b === undefined ? undefined : placeIn(b, object);
      if (b === undefined || k === undefined || b.kinds[k] !== FLAT.draw) continue;
      put(b, k, rest);
      rest.placed = true;
    }
    // (Laid down where these lists do not go, below a light or a level of detail.)
    for (const rest of fresh) if (!rest.placed) this.resting.wake(rest);
    // (All of them have their place before it is asked whether a group has nothing else below it.)
    for (const rest of fresh) if (!rest.over && rest.where !== null) this.close(rest.where as Branch, (rest.where as Branch).parents[rest.at]!);
    fresh.length = 0;
  }

  /** What woke since the last look is looked at again, and what it hangs in. */
  private placeEnded(): void {
    const { ended } = this.resting;
    const { rests } = this;
    // (A rest is not looked at otherwise: that is one more thing to fetch for each.)
    const many = ended.length > MANY;
    if (many) for (let i = 0; i < rests.length; i += 1) if (rests[i]?.over === true) rests[i] = null;
    for (const rest of ended) {
      const b = rest.where as Branch | null;
      if (b === null) {
        const i = many ? -1 : rests.indexOf(rest);
        if (i >= 0) rests[i] = null;
        continue;
      }
      if (b.rests[rest.at] !== rest) continue;
      b.rests[rest.at] = null;
      this.open(b, b.parents[rest.at]!);
    }
    ended.length = 0;
  }

  /** The closed groups written to are open, unless they are what they were. */
  private openTold(): void {
    for (const c of this.told) {
      c.noted = false;
      if (c.branch.closed[c.at] !== c || c.holds()) continue;
      c.object.tlOpened = (c.object.tlOpened ?? 0) + 1;
      this.open(c.branch, c.at);
    }
    this.told.length = 0;
  }

  /** The node at `k` and all it hangs in are looked at. */
  private open(b: Branch, k: number): void {
    for (let p = k; p >= 0; p = b.parents[p]!) {
      (b.nodes[p] as Still).tlStill = false;
      b.closed[p]?.end();
      b.closed[p] = null;
    }
  }

  /** The node at `k`, and what it hangs in, are passed over as far as there is nothing but what rests below them. */
  private close(b: Branch, k: number): void {
    for (let p = k; p >= 0; p = b.parents[p]!) {
      if (b.closed[p] !== null) return;
      if (!covered(b, p)) return;
      const o = b.nodes[p] as Still;
      const kind = b.kinds[p]!;
      if (kind === FLAT.draw || kind === FLAT.whole || !o.visible || o.children.length !== b.counts[p]) return;
      stillFrom(o);
      if (p === 0 || o.matrixAutoUpdate || o.matrixWorldNeedsUpdate || o.renderOrder !== 0 || (o.tlOpened ?? 0) >= OPENED) return;
      b.closed[p] = new Closed(o, b, p, this.told);
    }
  }

  /** What rests or is passed over in `was` is so in `b`, the same branch listed again, as far as it is still there. */
  private carry(was: Branch, b: Branch): void {
    if (!was.rested) return;
    const rests = new Map<THREE.Object3D, Rest>();
    const closed = new Map<THREE.Object3D, Closed>();
    for (let k = 0; k < was.nodes.length; k += 1) {
      const rest = was.rests[k]!;
      const c = was.closed[k]!;
      if (rest !== null && !rest.over) rests.set(was.nodes[k]!, rest);
      if (c !== null) closed.set(was.nodes[k]!, c);
      else if (rest === null) (was.nodes[k] as Still).tlStill = false;
    }
    was.rested = false;
    was.rests.fill(null);
    was.closed.fill(null);
    // (From the last: what is below a group is known before it.)
    for (let k = b.nodes.length - 1; k >= 0; k -= 1) {
      const o = b.nodes[k]!;
      const rest = rests.get(o);
      if (rest !== undefined) {
        put(b, k, rest);
        rests.delete(o);
      }
      const c = closed.get(o);
      if (c === undefined || !covered(b, k)) continue;
      closed.delete(o);
      c.branch = b;
      c.at = k;
      b.closed[k] = c;
    }
    if (covered(b, 0)) stillFrom(b.nodes[0]!);
    for (const c of closed.values()) {
      c.object.tlStill = false;
      c.end();
    }
    for (const rest of rests.values()) {
      rest.where = null;
      this.resting.wake(rest);
    }
  }

  /** What is at rest at the place `from` of a branch and below it is awake. */
  private wakeBelow(b: Branch, from: number): void {
    this.open(b, from);
    for (let k = from; k < b.ends[from]!; k += 1) {
      const rest = b.rests[k]!;
      if (rest !== null) {
        b.rests[k] = null;
        rest.where = null;
        this.resting.wake(rest);
      } else {
        (b.nodes[k] as Still).tlStill = false;
        b.closed[k]?.end();
        b.closed[k] = null;
      }
    }
    if (from === 0) b.rested = false;
  }

  private through(b: Branch, see: (o: THREE.Object3D) => void, whole: (o: THREE.Object3D) => void): void {
    const { nodes, kinds, ends, rests, closed, rested } = b;
    for (let k = 0; k < nodes.length; ) {
      if (rests[k] !== null || closed[k] !== null) {
        k = ends[k]!;
        continue;
      }
      const o = nodes[k]!;
      if (!o.visible) {
        if (rested && ends[k]! > k + 1) this.wakeBelow(b, k);
        k = ends[k]!;
        continue;
      }
      const kind = kinds[k]!;
      if (kind === FLAT.whole || (kind === FLAT.group && o.renderOrder !== 0)) {
        if (rested) this.wakeBelow(b, k);
        whole(o);
        k = ends[k]!;
        continue;
      }
      if (kind === FLAT.draw) see(o);
      k += 1;
    }
  }

  /** The branch of the scene's child `i`, listed now. */
  private branch(i: number, o: THREE.Object3D): Branch {
    const was = this.known.get(o);
    const b = branchOf(o);
    if (was !== undefined) this.carry(was, b);
    this.known.set(o, b);
    this.branches[i] = b;
    this.listings += 1;
    return b;
  }
}

/** The child of the scene that `rest` is of, or hangs below (null: its place is not known yet). */
export function rootOfRest(rest: Rest): THREE.Object3D | null {
  return !rest.placed ? null : rest.where === null ? rest.object : (rest.where as Branch).nodes[0]!;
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
