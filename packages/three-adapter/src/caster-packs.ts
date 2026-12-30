/**
 * A shadow map's draws that stay as they are, recorded once and handed to the graphics card as one.
 *
 * The sun's map of what moves is drawn anew in every frame. A town has some two hundred draws in it, most of them a
 * batch of which one or two members move, and from frame to frame they are the same draws. So a caster that is drawn as it was
 * (`caster-draws.ts`) is recorded once it has been for a while, as the view's draws are (`draw-packs.ts`): how many
 * copies it draws, from where on, is read from a buffer of the card's. Two buffers are sent, those numbers and all the
 * copies, and a few recordings executed. A batch of which the map takes nothing is given no copies, and nothing is
 * recorded anew.
 *
 * One that is not what it was is drawn as before, and may join again once it has settled. A recording that names a
 * destroyed buffer is made again without the draws that read it.
 *
 * It takes a card that draws from a first copy on in an indirect draw.
 */
import { alike, CASTER_PACKS_URL_PARAM, CasterDraws, isAsKnown, type AlikeCasters, type KnownCaster } from './caster-draws';
import { keptDrawsOf, type Kept, type KeptDraws, type RenderContext, type RendererParts } from './kept-draws';
import { drawsFirstInstance } from './occlusion-instances-rule';
import { passCastersOf } from './pass-casters';
import { ARGS, ARGS_BYTES, executeRecorded, groupsHold, namesOf, nothingSet, recordDraw, unname, watchEnd, type BoundGroup, type GpuBuffer, type GpuObject, type Named, type Recording } from './recorded-draw';
import { pageSearch } from './renderer-factory';

/** How often a draw is handed on as it was before it joins a pack; one that was in a pack before. */
const SETTLED_DRAWS = 10;
const SETTLED_AGAIN = 2;
/** The most draws of a pack, and the packs there is room for. */
const PACK_DRAWS = 64;
const MOST_PACKS = 64;
/** How long (drawings) a pack waits for more draws before it is recorded with them, unless this many came. */
const GATHER_FRAMES = 12;
const GATHER_DRAWS = 32;
/** The drawings after which a draw the map took nothing of gives its place up, and how often that is looked at. */
const FORGET_FRAMES = 240;
const SWEEP_FRAMES = 60;

interface Recorded extends KnownCaster {
  slot: number;
  /** What it reads of the card's that may be destroyed. */
  names: readonly Named[];
}

/** Draws recorded together. */
interface Pack extends AlikeCasters, Recording {
  /** The bind groups all of them have. */
  shared: readonly BoundGroup[];
  readonly members: (Recorded | null)[];
  readonly waiting: Recorded[];
  waitsSince: number;
  bundle: GpuObject | null;
  gone: number;
  /** Its first place among the numbers. */
  readonly at: number;
}

/** How many draws `p` has or is to have. */
const drawsOf = (p: Pack): number => p.members.length - p.gone + p.waiting.length;

/** The recordings of one shadow map. */
export class CasterPacks extends CasterDraws<Pack> {
  /** Objects that were in a pack. */
  private readonly known = new WeakSet<object>();
  /** Each draw's numbers, and the places among them no pack has. */
  private readonly numbers = new Uint32Array(MOST_PACKS * PACK_DRAWS * ARGS);
  private readonly numbersBuffer: GpuBuffer;
  private readonly free = Array.from({ length: MOST_PACKS }, (_, i) => i * PACK_DRAWS);

  private constructor(r: RendererParts, kept: KeptDraws) {
    super(r, kept);
    // (GPUBufferUsage.COPY_DST | INDIRECT)
    this.numbersBuffer = this.backend.device.createBuffer({ label: 'caster packs', size: this.numbers.byteLength, usage: 0x8 | 0x100 });
  }

  /** The recordings of a map `renderer` draws (null: it keeps no draws, cannot draw from a first copy on, or none are wanted). */
  static for(renderer: object): CasterPacks | null {
    const r = renderer as RendererParts;
    const kept = keptDrawsOf(r);
    if (r.backend?.isWebGPUBackend !== true || kept === null || !drawsFirstInstance(r) || new URLSearchParams(pageSearch()).get(CASTER_PACKS_URL_PARAM) === 'off') return null;
    return new CasterPacks(r, kept);
  }

  protected renew(): void {
    for (const p of [...this.packs]) {
      if (p.ended.size > 0) this.repair(p);
      else if (p.renewed && p.bundle !== null) this.encode(p);
    }
  }

  protected isSettled(k: Kept, o: object): boolean {
    return k.redrawn >= (this.known.has(o) ? SETTLED_AGAIN : SETTLED_DRAWS);
  }

  protected join(m: KnownCaster): boolean {
    // (What it names of the card's but its own copies' buffer: that one it draws no more.)
    const names = namesOf(this.backend, m.part.record, { ...m.set, vertices: m.set.vertices.filter((_, i) => i !== m.column) });
    const pack = names === null ? null : this.packFor(m);
    if (names === null || pack === null) return false;
    this.known.add(m.object);
    if (pack.waiting.length === 0) pack.waitsSince = this.frame;
    pack.waiting.push(Object.assign(m, { slot: -1, names }));
    for (const n of names) watchEnd(n, pack);
    return true;
  }

  /** The pack `m` belongs to, with room for it (null: there is room for no more packs). */
  private packFor({ k, part }: KnownCaster): Pack | null {
    for (const p of this.packs) if (drawsOf(p) < PACK_DRAWS && alike(p, k, part)) return p;
    const at = this.free.pop();
    if (at === undefined) return null;
    const pack: Pack = { part, k, shared: [], members: [], waiting: [], waitsSince: 0, bundle: null, gone: 0, at, wanted: -1, want: [], dissolved: false, names: new Set(), ended: new Set(), renewed: false };
    this.packs.add(pack);
    return pack;
  }

  protected stands(pack: Pack): boolean {
    // (What was sent for one may have ended what another names.)
    return pack.ended.size === 0 && !pack.dissolved && pack.bundle !== null && groupsHold(pack.shared);
  }

  protected play(packs: readonly Pack[], context: RenderContext): void {
    let from = Number.POSITIVE_INFINITY;
    let to = 0;
    for (const { members, at: place } of packs) {
      for (let i = 0; i < members.length; i += 1) {
        const m = members[i]!;
        const n = m !== null && m.wanted === this.frame ? m.n : 0;
        const at = (place + i) * ARGS;
        if ((n === 0 && this.numbers[at + 1] === 0) || !this.write(at, m, n)) continue;
        if (at < from) from = at;
        to = Math.max(to, at + ARGS);
      }
    }
    if (to > from) this.backend.device.queue.writeBuffer(this.numbersBuffer, from * 4, this.numbers, from, to - from);
    executeRecorded(this.backend, context, packs.map((p) => p.bundle!));
  }

  /** The numbers at `at`: `n` copies of `m`. Returns whether they were others. */
  private write(at: number, m: Recorded | null, n: number): boolean {
    const { numbers } = this;
    if (m === null || n === 0) {
      numbers[at + 1] = 0;
      return true;
    }
    const { length, first, from, set } = m;
    // (A draw without an index has no base vertex before its first copy.)
    const copy = at + (set.index === null ? 3 : 4);
    if (numbers[at] === length && numbers[at + 1] === n && numbers[at + 2] === first && numbers[copy] === from) return false;
    numbers[at] = length;
    numbers[at + 1] = n;
    numbers[at + 2] = first;
    numbers[at + 3] = 0;
    numbers[copy] = from;
    return true;
  }

  /** What waits long enough is recorded. */
  protected settle(): void {
    for (const pack of [...this.packs]) {
      const waits = pack.waiting.length;
      if (waits >= GATHER_DRAWS || (waits > 0 && this.frame - pack.waitsSince >= GATHER_FRAMES)) this.encode(pack);
    }
    if (this.frame % SWEEP_FRAMES === 0) this.sweep();
  }

  /** Every recording reads the copies from where they are now. */
  protected grew(): void {
    for (const pack of [...this.packs]) if (pack.bundle !== null) this.encode(pack);
  }

  /** Record `pack` with those that wait for it. */
  private encode(pack: Pack): void {
    pack.renewed = false;
    const all = this.all(pack);
    const now = all.filter((m) => isAsKnown(m) && groupsHold(m.bound));
    for (const m of all) {
      m.among = null;
      this.members.delete(m.object);
    }
    pack.members.length = pack.waiting.length = 0;
    pack.gone = 0;
    unname(pack);
    if (now.length === 0) {
      this.dissolve(pack);
      return;
    }
    const e = this.backend.pipelineUtils.createBundleEncoder(this.context!, 'caster pack');
    const sets = nothingSet();
    for (const m of now) {
      m.slot = pack.members.length;
      m.among = pack;
      for (const n of m.names) watchEnd(n, pack);
      recordDraw(e, sets, m.set, m.bound, this.numbersBuffer, [(pack.at + m.slot) * ARGS_BYTES], m.column, this.copiesBuffer);
      pack.members.push(m);
      this.members.set(m.object, m);
    }
    const shared = now[0]!.bound.filter(({ data, group }, i) => now.every((m) => m.bound[i]?.data === data && m.bound[i]!.group === group));
    for (const m of now) m.groups = m.bound.filter(({ data }) => !shared.some((g) => g.data === data));
    pack.shared = shared;
    pack.bundle = e.finish();
    this.counts.recordings += 1;
    this.counts.recorded += now.length;
  }

  protected gone(m: KnownCaster, pack: Pack): void {
    pack.members[(m as Recorded).slot] = null;
    pack.gone += 1;
    if (pack.gone === pack.members.length && pack.waiting.length === 0) this.dissolve(pack);
  }

  protected all(pack: Pack): readonly Recorded[] {
    return [...pack.members.filter((m) => m !== null), ...pack.waiting];
  }

  protected override dissolve(pack: Pack): void {
    if (pack.dissolved) return;
    super.dissolve(pack);
    pack.bundle = null;
    unname(pack);
    pack.members.length = pack.waiting.length = 0;
    this.free.push(pack.at);
  }

  /** Something `pack` names was destroyed: it is recorded again without the draws that read it, or dissolved. */
  private repair(pack: Pack): void {
    const ended = (m: Recorded): boolean => m.names.some((n) => pack.ended.has(n));
    for (const m of pack.waiting.filter(ended)) {
      this.members.delete(m.object);
      pack.waiting.splice(pack.waiting.indexOf(m), 1);
    }
    for (const m of [...pack.members]) if (m !== null && ended(m)) this.leave(m);
    if (!pack.dissolved) this.encode(pack);
  }

  /**
   * Draws the map took nothing of for a while give their places up, and those of batches that are gone. As a level comes
   * in, all of it is drawn here until it is known to stand, and a recording executes every draw in it, if only to find that it
   * has no copies: what is left of thin packs is recorded together.
   */
  private sweep(): void {
    for (const m of [...this.members.values()]) if (m.among !== null && (this.frame - m.wanted > FORGET_FRAMES || passCastersOf(m.object) !== m.cast)) this.leave(m);
    const thin: Pack[] = [];
    for (const pack of [...this.packs]) {
      if (pack.gone * 2 <= pack.members.length) continue;
      const into = thin.find((p) => alike(p, pack.k, pack.part) && drawsOf(p) + drawsOf(pack) <= PACK_DRAWS);
      if (into === undefined) {
        thin.push(pack);
        continue;
      }
      into.waiting.push(...this.all(pack));
      pack.members.length = pack.waiting.length = 0;
      this.dissolve(pack);
    }
    for (const pack of thin) this.encode(pack);
  }

  override dispose(): void {
    super.dispose();
    this.numbersBuffer.destroy();
  }
}
