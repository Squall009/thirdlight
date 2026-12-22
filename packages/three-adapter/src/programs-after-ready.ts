/**
 * Programs built after the scene was ready: a drawn frame that builds a node
 * program (not a precompile) once the host said its scenes are ready (no
 * transition waiting, none loading) is a hitch the warm-up missed. Each is
 * counted by the material it drew and the pass it was built for, so a
 * reading names what to warm, not only how many; the aim is none.
 *
 * Fed by the renderer's build marks (node-builds.ts `listenFrameBuilds`),
 * followed onto each new renderer (a lost device makes another).
 */
import { listenFrameBuilds, type FrameBuild } from './node-builds';

/** The most (material, pass) entries a reading lists (the rest are in the total). */
export const PROGRAMS_AFTER_READY_LISTED = 32;

/** What diagnostics read: every program built in a frame after ready, and the most common by material and pass. */
export interface ProgramsAfterReadyReading {
  readonly total: number;
  /** The drawn frames those builds fell in (a frame building several is one hitch). */
  readonly frames: number;
  readonly programs: readonly { readonly material: string; readonly pass: string; readonly count: number }[];
}

export class ProgramsAfterReady {
  private ready = false;
  private total = 0;
  private frames = 0;
  private lastFrame = -1;
  private readonly byKey = new Map<string, { material: string; pass: string; count: number }>();
  private renderer: object | null = null;
  private off: (() => void) | null = null;

  /** Hear the builds of `renderer` (the one drawing now; a new one after a lost device). */
  follow(renderer: object | null): void {
    if (renderer === this.renderer) return;
    this.off?.();
    this.renderer = renderer;
    this.off = renderer === null ? null : listenFrameBuilds(renderer, (b) => this.built(b));
  }

  /** Whether the host's scenes are ready now: builds count only while they are. */
  setReady(ready: boolean): void {
    this.ready = ready;
  }

  /** Whether the host said its scenes are ready now. */
  get scenesReady(): boolean {
    return this.ready;
  }

  /** A drawn frame built a program. */
  built(b: FrameBuild): void {
    if (!this.ready) return;
    this.total += 1;
    const frame = (this.renderer as { info?: { render?: { frame?: number } } } | null)?.info?.render?.frame ?? -1;
    if (frame !== this.lastFrame || frame === -1) this.frames += 1;
    this.lastFrame = frame;
    const key = `${b.material}|${b.pass}`;
    const e = this.byKey.get(key);
    if (e !== undefined) e.count += 1;
    else this.byKey.set(key, { material: b.material, pass: b.pass, count: 1 });
  }

  reading(): ProgramsAfterReadyReading {
    const programs = [...this.byKey.values()].sort((a, b) => b.count - a.count || a.material.localeCompare(b.material) || a.pass.localeCompare(b.pass)).slice(0, PROGRAMS_AFTER_READY_LISTED).map((e) => ({ ...e }));
    return { total: this.total, frames: this.frames, programs };
  }

  dispose(): void {
    this.off?.();
    this.off = null;
    this.renderer = null;
  }
}
