/**
 * One bind group for all draws that read the same things.
 *
 * three gives each object a bind group of its own: its textures, storage and, beside them, its uniforms. In each piece
 * of work the graphics card is handed, the browser copies what every group in use holds into the card's tables anew.
 * But what differs between two objects of one material is only where in a page their uniforms lie (see
 * `uniform-pages.ts`), and WebGPU can be told that at the draw: a dynamic offset. So the uniforms are bound that way,
 * and groups that hold the same otherwise are one.
 *
 * What three keeps as a bind group is then a `PlacedGroup`: the group they share, and this one's offsets. A pass that
 * is given one sets the group with them.
 *
 * What a shared group binds can be exchanged for all who hold it ({@link SharedBindGroups.exchange}): a texture that
 * comes in another size is another texture to WebGPU, and nothing else to its thousand draws. Which groups bind a thing
 * is kept with that thing: while a player walks, some texture comes sharper in most frames, and a town has thousands of groups.
 */
import { pageSearch } from './renderer-factory';

/** The page flag that leaves each object a bind group of its own (`?sharedGroups=off`: a diagnostic comparison). */
export const SHARED_GROUPS_URL_PARAM = 'sharedGroups';

/** So many of a group's uniform blocks are found by an offset: a pipeline has four groups, and WebGPU promises it eight such blocks. */
const OFFSETS_A_GROUP = 2;
/** So many groups are made before those nobody holds are forgotten; of those that bind one thing. */
const SWEEP = 1024;
const SWEEP_BINDERS = 16;

export interface BindEntry {
  readonly binding: number;
  resource: unknown;
}

export interface BindGroupDescriptor {
  readonly label?: string;
  readonly layout?: object;
  readonly entries: Iterable<BindEntry>;
}

interface LayoutEntry {
  readonly binding: number;
  readonly buffer?: { type?: string; hasDynamicOffset?: boolean };
}

/** One of three's bind groups, as far as its layout is made from it. */
export interface GroupParts {
  readonly name: string;
  readonly bindings: readonly { readonly isUniformBuffer?: boolean; readonly byteLength?: number }[];
}

interface Encoder {
  setBindGroup(i: number, group: unknown, offsets?: Uint32Array, from?: number, count?: number): void;
}

/** A part of a buffer, as a bind group takes it. */
export interface Piece {
  readonly buffer: object;
  readonly offset: number;
  readonly size: number;
}

/** A group as it is now, and what it binds. */
interface Shared {
  group: object;
  /** What it is found by. */
  key: string;
  readonly label: string;
  readonly layout: object;
  readonly entries: BindEntry[];
  /** It as it is held where nothing in it is found by an offset. */
  readonly plain: PlacedGroup | null;
}

/** A group others share, with this one's offsets: it stands where three keeps a bind group. */
class PlacedGroup {
  shared!: Shared;
  constructor(readonly offsets: Uint32Array) {}
}

const NOWHERE = new Uint32Array(0);

/** The graphics card's own group behind `group`, what three keeps as one: another one once something it binds was exchanged ({@link SharedBindGroups.exchange}), of which three's knows nothing. */
export const cardsGroup = (group: object): object => (group instanceof PlacedGroup ? group.shared.group : group);

const taught = new WeakSet<object>();

/** Have a pass take a `PlacedGroup` (`encoder`: what its kind of pass inherits). */
export function teachEncoder(encoder: Encoder): void {
  if (taught.has(encoder)) return;
  taught.add(encoder);
  const { setBindGroup } = encoder;
  encoder.setBindGroup = function setPlacedGroup(this: Encoder, i, group, offsets, from, count): void {
    if (group instanceof PlacedGroup) {
      if (group.offsets.length === 0) setBindGroup.call(this, i, group.shared.group);
      else setBindGroup.call(this, i, group.shared.group, group.offsets, 0, group.offsets.length);
    }
    else if (offsets === undefined) setBindGroup.call(this, i, group);
    else if (from === undefined) setBindGroup.call(this, i, group, offsets);
    else setBindGroup.call(this, i, group, offsets, from, count);
  };
}

/** The groups that bind one thing, and those of them nobody holds any more until so many are here. */
interface Binders {
  readonly groups: Set<WeakRef<Shared>>;
  sweepAt: number;
}

/** How many groups there are for how many asked for (diagnostics, tests). */
export interface SharedGroupCounts {
  readonly asked: number;
  readonly made: number;
}

export class SharedBindGroups {
  private readonly ours = new WeakSet<object>();
  /** By layout: which of its entries are found by an offset. */
  private readonly layouts = new WeakMap<object, readonly number[]>();
  private readonly ids = new WeakMap<object, number>();
  private readonly groups = new Map<string, WeakRef<Shared>>();
  /** By what is bound (a texture's view, a sampler; not a buffer): who binds it. */
  private readonly binders = new WeakMap<object, Binders>();
  private nextId = 1;
  private asked = 0;
  private made = 0;
  private sweepAt = SWEEP;

  /** Whether groups are to be shared: WebGPU's passes are here, and nothing says otherwise. */
  static wanted(): boolean {
    const g = globalThis as unknown as Record<string, { prototype: Encoder } | undefined>;
    const kinds = [g['GPURenderPassEncoder'], g['GPURenderBundleEncoder'], g['GPUComputePassEncoder']];
    if (kinds.some((k) => k === undefined) || new URLSearchParams(pageSearch()).get(SHARED_GROUPS_URL_PARAM) === 'off') return false;
    for (const k of kinds) teachEncoder(k!.prototype);
    return true;
  }

  /** The entries of the layout three makes for `group`: the uniform blocks that `lie` in a page are found by an offset. */
  layoutOf(group: GroupParts, entries: readonly LayoutEntry[], lies: (bytes: number) => boolean): void {
    this.ours.add(entries);
    // (three sets that one's layout with a group it makes itself.)
    if (group.name === 'cameraIndex') return;
    let left = OFFSETS_A_GROUP;
    group.bindings.forEach((b, i) => {
      if (left === 0 || b.isUniformBuffer !== true || !lies(b.byteLength!)) return;
      entries[i]!.buffer!.hasDynamicOffset = true;
      left -= 1;
    });
  }

  /** `layout` was made with `entries`. */
  madeLayout(layout: object, entries: readonly LayoutEntry[]): void {
    if (this.ours.has(entries)) this.layouts.set(layout, entries.filter((e) => e.buffer?.hasDynamicOffset === true).map((e) => e.binding));
  }

  /** The group for `d`, whose places are pieces of pages by now; `make` makes one. */
  groupOf(d: BindGroupDescriptor, make: () => object): object {
    const moved = d.layout === undefined ? undefined : this.layouts.get(d.layout);
    if (moved === undefined) return make();
    this.asked += 1;
    const offsets: number[] = [];
    for (const e of d.entries) {
      if (!moved.includes(e.binding)) continue;
      const r = e.resource as Piece;
      offsets.push(r.offset ?? 0);
      e.resource = { ...r, offset: 0 };
    }
    const key = this.keyOf(d.layout!, d.entries);
    let shared = this.groups.get(key)?.deref();
    if (shared === undefined) {
      shared = { group: make(), key, label: d.label ?? '', layout: d.layout!, entries: [...d.entries].map(({ binding, resource }) => ({ binding, resource })), plain: moved.length === 0 ? new PlacedGroup(NOWHERE) : null };
      if (shared.plain !== null) shared.plain.shared = shared;
      const ref = new WeakRef(shared);
      this.groups.set(key, ref);
      for (const { resource } of shared.entries) this.binds(resource, ref);
      this.made += 1;
      if (this.groups.size >= this.sweepAt) this.sweep();
    }
    if (shared.plain !== null) return shared.plain;
    const placed = new PlacedGroup(Uint32Array.from(offsets));
    placed.shared = shared;
    return placed;
  }

  /** Every group that binds one of `was` binds `now` in its place, for all who hold it (`make` makes one). A recording that was made with it has the one of before. */
  exchange(was: ReadonlySet<unknown>, now: object, make: (d: BindGroupDescriptor) => object): void {
    const binding = new Set<WeakRef<Shared>>();
    for (const r of was) for (const ref of this.binders.get(r as object)?.groups ?? []) binding.add(ref);
    for (const ref of binding) {
      const shared = ref.deref();
      if (shared === undefined) continue;
      for (const e of shared.entries) if (was.has(e.resource)) e.resource = now;
      this.binds(now, ref);
      shared.group = make({ label: shared.label, layout: shared.layout, entries: shared.entries });
      this.made += 1;
      if (this.groups.get(shared.key) === ref) this.groups.delete(shared.key);
      shared.key = this.keyOf(shared.layout, shared.entries);
      this.groups.set(shared.key, ref);
    }
    for (const r of was) this.binders.delete(r as object);
  }

  counts(): SharedGroupCounts {
    return { asked: this.asked, made: this.made };
  }

  /** `ref`'s group binds `resource`. */
  private binds(resource: unknown, ref: WeakRef<Shared>): void {
    if ((resource as Partial<Piece>).buffer !== undefined) return;
    let b = this.binders.get(resource as object);
    if (b === undefined) this.binders.set(resource as object, (b = { groups: new Set(), sweepAt: SWEEP_BINDERS }));
    b.groups.add(ref);
    if (b.groups.size < b.sweepAt) return;
    for (const other of b.groups) if (other.deref() === undefined) b.groups.delete(other);
    b.sweepAt = Math.max(SWEEP_BINDERS, b.groups.size * 2);
  }

  /** What a group of `entries` is found by, those in a page at its beginning. */
  private keyOf(layout: object, entries: Iterable<BindEntry>): string {
    let key = `${this.id(layout)}`;
    for (const { resource } of entries) {
      const r = resource as Partial<Piece>;
      key += r.buffer === undefined ? `,${this.id(r)}` : `,${this.id(r.buffer)}@${r.offset ?? 0}+${r.size ?? ''}`;
    }
    return key;
  }

  private id(of: object): number {
    let id = this.ids.get(of);
    if (id === undefined) this.ids.set(of, (id = this.nextId++));
    return id;
  }

  private sweep(): void {
    for (const [key, ref] of this.groups) if (ref.deref() === undefined) this.groups.delete(key);
    this.sweepAt = Math.max(SWEEP, this.groups.size * 2);
  }
}
