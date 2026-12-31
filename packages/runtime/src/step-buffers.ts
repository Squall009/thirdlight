/**
 * Reusable per-step buffers of the fixed-step loop, so a steady
 * step allocates nothing per entity and looks nothing up by id.
 *
 * - `TransformMirror` holds a copy of a transform map (the step's backup, the
 *   committed state) in objects it owns and overwrites in place. It keeps the
 *   source's key order exactly and remembers the source's objects by index,
 *   so a steady copy is one pass over two arrays. When the source map, its size
 *   or its shape number (bumped by the runtime whenever it adds or removes
 *   transforms) changed, the source is walked through anew: what was there
 *   before keeps its copy, only what is new gets one. (A game in which
 *   something appears or goes several times a second would else leave a copy
 *   of its whole world behind each time.)
 */
import type { TransformState } from './types';

function cloneTransform(t: TransformState): TransformState {
  return {
    position: [t.position[0], t.position[1], t.position[2]],
    rotation: [t.rotation[0], t.rotation[1], t.rotation[2], t.rotation[3]],
    scale: [t.scale[0], t.scale[1], t.scale[2]],
  };
}

/** From this many on what goes is not looked for one by one: the source is walked through. */
const MANY_GONE = 64;

/** Copy `src` into `dst` element by element (both own their arrays). */
function copyTransform(dst: TransformState, src: TransformState): void {
  const dp = dst.position;
  const sp = src.position;
  dp[0] = sp[0];
  dp[1] = sp[1];
  dp[2] = sp[2];
  const dr = dst.rotation;
  const sr = src.rotation;
  dr[0] = sr[0];
  dr[1] = sr[1];
  dr[2] = sr[2];
  dr[3] = sr[3];
  const ds = dst.scale;
  const ss = src.scale;
  ds[0] = ss[0];
  ds[1] = ss[1];
  ds[2] = ss[2];
}

export class TransformMirror {
  /** The copy. Its objects belong to the mirror (others may add or delete keys as they do in the source, before the next copy of its new shape). */
  readonly map = new Map<string, TransformState>();
  /** Aligned by index, in the source's order: the ids, the source's objects, the mirror's objects. */
  readonly ids: string[] = [];
  readonly src: TransformState[] = [];
  readonly dst: TransformState[] = [];
  /** Bumped at every rebuild (index-aligned caches of others key on it). */
  generation = 0;
  private source: ReadonlyMap<string, TransformState> | null = null;
  private shape = -1;
  /** A walk over a changed source: the ids there were, how many of them it is past, and the entries it has met. */
  private had = 0;
  private passed = 0;
  private met = 0;
  /**
   * The next entry of the source. A map keeps its keys in the order they came, so of the ids there were those before
   * its own have gone; once all of them are passed it is new, or came back, and goes to the end here as it did there.
   * (What is written lies before what is still to be read.)
   */
  private readonly visit = (t: TransformState, id: string): void => {
    const { ids, src, dst, map, had } = this;
    while (this.passed < had && ids[this.passed] !== id) map.delete(ids[this.passed++]!);
    let copy: TransformState;
    if (this.passed < had) {
      copy = dst[this.passed++]!;
      copyTransform(copy, t);
      // (The last one gone and come again: whoever told the copy of it put an object of theirs there.)
      if (map.get(id) !== copy) map.set(id, copy);
    } else {
      copy = cloneTransform(t);
      map.delete(id);
      map.set(id, copy);
    }
    ids[this.met] = id;
    src[this.met] = t;
    dst[this.met] = copy;
    this.met += 1;
  };

  /**
   * Make `map` an exact copy of `src` (same keys in the same order, equal
   * values, own objects). `shape` is the source's shape number: while it,
   * the source and its size are unchanged, its keys and objects are too.
   */
  copyFrom(src: ReadonlyMap<string, TransformState>, shape: number): void {
    if (src === this.source && shape === this.shape && src.size === this.src.length) {
      const s = this.src;
      const d = this.dst;
      for (let i = 0; i < s.length; i += 1) copyTransform(d[i]!, s[i]!);
      return;
    }
    this.walk(src, this.ids.length);
    // Somebody took or added a key the source has or has not: from the start.
    if (this.map.size !== src.size) {
      this.map.clear();
      this.walk(src, 0);
    }
    this.source = src;
    this.shape = shape;
    this.generation += 1;
  }

  /** Whether this is a copy of `src` as it was at `shape` (so what comes or goes can be told it alone). */
  private follows(src: ReadonlyMap<string, TransformState>, shape: number): boolean {
    return src === this.source && shape === this.shape;
  }

  /** Entries the source just got at its end, before which it had shape `before` and with which it has `shape`: they are here too. */
  came(src: ReadonlyMap<string, TransformState>, ids: readonly string[], before: number, shape: number): void {
    if (!this.follows(src, before)) return;
    for (const id of ids) {
      const t = src.get(id)!;
      const copy = cloneTransform(t);
      // (Whoever told the copy of it put an object of theirs there.)
      this.map.delete(id);
      this.map.set(id, copy);
      this.ids.push(id);
      this.src.push(t);
      this.dst.push(copy);
    }
    this.shape = shape;
    this.generation += 1;
  }

  /** Entries the source just lost: they are gone here too. What comes and goes is mostly among the last that came, so they are looked for from the end. */
  went(src: ReadonlyMap<string, TransformState>, gone: ReadonlySet<string>, before: number, shape: number): void {
    if (!this.follows(src, before) || gone.size > MANY_GONE) return;
    for (let i = this.ids.length - 1, left = gone.size; i >= 0 && left > 0; i -= 1) {
      const id = this.ids[i]!;
      if (!gone.has(id)) continue;
      this.map.delete(id);
      this.ids.splice(i, 1);
      this.src.splice(i, 1);
      this.dst.splice(i, 1);
      left -= 1;
    }
    this.shape = shape;
    this.generation += 1;
  }

  /** Copy a source whose keys changed, the first `had` of the entries kept being those of the copy before. */
  private walk(src: ReadonlyMap<string, TransformState>, had: number): void {
    this.had = had;
    this.passed = 0;
    this.met = 0;
    src.forEach(this.visit);
    // What is left of them has gone.
    while (this.passed < had) this.map.delete(this.ids[this.passed++]!);
    this.ids.length = this.src.length = this.dst.length = this.met;
  }
}
