/**
 * A far palette change's recolour, a step at a time: the brick nodes resident when the change was read back are
 * visited in order and baked again while the caller's slice lasts, at least one a step. A change that touches every
 * resident far node (a town's materials arriving) is many frames' work in one task; stepped, it moves on by the arbiter's
 * `farRecolour` slice a frame, and the far colours catch up over the frames after it. A node gone or replaced since
 * the list was taken is skipped by the visit (a node added after it is baked from the new palette when it arrives).
 * The nodes are visited nearest the eye first (the shared moving-focus queue's rings, a chunk wide), so what the player
 * looks at past the near field catches up first.
 */
import { FocusQueue } from '@thirdlight/shared';

/** The width of the recolour's rings of distance round the eye, in world cells: a chunk. */
const FAR_RECOLOUR_RING_CELLS = 32;

/** Each node's words, once each, by its samples' array (made once, never written). */
const distinct = new WeakMap<Uint16Array, Uint16Array>();
/** The words met by the node being read (a flag a word), cleared after each. */
const met = new Uint8Array(2 ** 16);

/**
 * Whether any of a node's `looks` (a word a sample, tens of thousands holding a handful of materials) is marked in
 * `changed`. The words are gathered once: while a town's materials arrive, every node is asked again for each few.
 */
export function holdsChangedLook(looks: Uint16Array, changed: ArrayLike<number>): boolean {
  let words = distinct.get(looks);
  if (words === undefined) {
    const found: number[] = [];
    for (let i = 0; i < looks.length; i++) {
      const w = looks[i]!;
      if (met[w] === 1) continue;
      met[w] = 1;
      found.push(w);
    }
    for (const w of found) met[w] = 0;
    distinct.set(looks, (words = Uint16Array.from(found)));
  }
  for (let i = 0; i < words.length; i++) if (changed[words[i]!] === 1) return true;
  return false;
}

export class FarRecolourQueue<K> {
  private queue: FocusQueue<K> | null = null;
  /** Steps taken and nodes visited since made. */
  steps = 0;
  visited = 0;
  /** Bricks baked again since made, and the ms the last change's took over its steps. */
  bricks = 0;
  lastMs = 0;
  /** Coarse bricks drawn now (the view's count): what a first palette bakes again. */
  coarse = 0;

  /** The eye of the last far draw (world cells; null: none drawn yet). */
  eye: readonly number[] | null = null;

  /** A new change's nodes replace whatever an earlier change left; by their `centre`s the nearest the eye first (no eye: as given). */
  start(keys: Iterable<K>, centre?: (key: K) => readonly number[]): void {
    const q = new FocusQueue<K>(centre ?? (() => []), FAR_RECOLOUR_RING_CELLS);
    if (centre !== undefined && this.eye !== null) q.setFocus(this.eye);
    for (const k of keys) q.add(k);
    this.queue = q;
  }

  /** Nodes still to visit. */
  get pending(): number {
    return this.queue?.size ?? 0;
  }

  /** Visits the next node, then more while `more()` is true; true once none is left. */
  step(more: () => boolean, visit: (key: K) => void): boolean {
    const q = this.queue;
    if (q === null || q.size === 0) return true;
    this.steps++;
    while (q.size > 0) {
      visit(q.take()!);
      this.visited++;
      if (!more()) break;
    }
    if (q.size > 0) return false;
    this.queue = null;
    return true;
  }

  /** Drops what is left (the view let go of its palette). */
  clear(): void {
    this.queue = null;
  }
}

/**
 * Where a far view's palette stands: `drawn` (current, nothing left to bake again), `stale` (the looks changed and no
 * far draw has started the redraw yet: only a far draw starts it), `working` (drawn and read back, or its nodes still
 * being baked again a step a frame).
 */
export type FarPaletteState = 'drawn' | 'stale' | 'working';

/**
 * Frames a settle waits for a stale palette's redraw to start: a page that draws nothing far (looking away, the far
 * field hidden) never starts it, and must not wait for ever.
 */
export const FAR_PALETTE_STALE_FRAMES = 30;

/**
 * Waits a frame at a time until the far palette is drawn and every node baked again (a picture or a bench reads the far
 * field's colours as they will stay): `working` waits without a bound (it moves on by at least a node a frame), `stale`
 * at most `staleFrames` frames in a row. The frames waited.
 */
export async function settleFarPalette(state: () => FarPaletteState, frame: () => Promise<void>, staleFrames = FAR_PALETTE_STALE_FRAMES): Promise<number> {
  let frames = 0;
  let stale = 0;
  for (;;) {
    const s = state();
    if (s === 'drawn') return frames;
    if (s === 'stale') {
      if (stale >= staleFrames) return frames;
      stale++;
    } else stale = 0;
    await frame();
    frames++;
  }
}
