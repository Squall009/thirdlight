/**
 * Which of a project's effects had a play made ahead of their first (effects-player.ts): every one is, one at a time,
 * since a script plays an effect by its id and nothing in a scene names it.
 */
import type { EffectDefLike } from './effects-player';
import { GPU_BATCH_PARTICLES } from './effects-gpu-batch';

export class EffectsAhead {
  /** The definitions one was made of, or tried to be (a changed definition is another one). */
  private readonly made = new WeakSet<EffectDefLike>();

  /** `make` the next of `defs` (true: it made one; false: it has its programs already, or cannot); false when every one was. */
  next(defs: Iterable<EffectDefLike>, make: (effectId: string) => boolean): boolean {
    for (const def of defs) {
      if (this.made.has(def)) continue;
      this.made.add(def);
      // One whose play fills a batch by itself holds megabytes: made when it plays, or when a scene names it.
      if (def.systems.reduce((n, s) => n + s.maxParticles, 0) > GPU_BATCH_PARTICLES) continue;
      if (make(def.effectId)) return true;
    }
    return false;
  }

  /** How many of `defs` were made or passed over. */
  progress(defs: ReadonlyMap<string, EffectDefLike>): { readonly done: number; readonly total: number } {
    let done = 0;
    for (const def of defs.values()) if (this.made.has(def)) done += 1;
    return { done, total: defs.size };
  }

  /** What was made is gone (a new renderer). */
  forget(defs: Iterable<EffectDefLike>): void {
    for (const def of defs) this.made.delete(def);
  }
}
