/**
 * Pipelines precompiled ahead of a present: no frame builds programs while it
 * is drawn. Before the first present, after a scene attached, after a change
 * of the shading (a light switched on or off) and with a new renderer, the
 * scene is compiled as the frame would draw it (`compileAsync`); frames are
 * skipped meanwhile, so the last picture stays.
 *
 * A compile that runs too long (PRECOMPILE_WAIT_MS) or stops moving
 * (PRECOMPILE_STALL_MS: a device that never answers, a pipeline that failed)
 * is given up on: the frame draws and builds what is left itself.
 *
 * Draws held for their programs (program-warmer.ts) come as groups of
 * objects: each group is its own compile of those objects alone, one a
 * frame, the present held until the last; the groups wanted together share
 * the one wait (PRECOMPILE_WAIT_MS from the first group's start), past which
 * the rest are given up on and build at their first draw.
 *
 * Kept out of `adapter.ts`: the adapter asks for one when something changed
 * the programs, asks every frame whether it holds the present, and reports
 * the settled ones with the next drawn frame.
 */
import type * as THREE from 'three';

import { PRECOMPILE_STALL_MS, PRECOMPILE_WAIT_MS } from './adapter-types';
import type { Precompile } from './environment-nodes';

/** Why a precompile is wanted: the first present, a scene (or the shading) that changed since, or a group of held draws. */
export type PrecompileReason = 'start' | 'scene' | 'group';

export interface PrecompileStats {
  runs: number;
  failed: number;
  gaveUp: number;
  lastMs: number;
  /** Group compiles started (each a `compileAsync` of a group of held draws alone). */
  groups: number;
}

/** A compile of the scene as the frame would draw it, or (`objects`) of those objects alone. */
export type PrecompileStart = (objects?: readonly THREE.Object3D[]) => Precompile;

export class PrecompileGate {
  /** Wanted before the next present: the first one, and after a scene attached (or a new renderer). */
  private wanted: PrecompileReason | null = 'start';
  /** The precompile running (frames are skipped until it settles, stops moving, or the wait passed). */
  private run: { readonly startedAt: number; readonly reason: PrecompileReason; readonly job: Precompile } | null = null;
  /** The last precompile that settled, reported with the next drawn frame. */
  private settled: { readonly startedAt: number; readonly ms: number } | null = null;
  /** Since when the first present waits for the start scenes' content. */
  private startHeldSince: number | null = null;
  /** The start's compile settled before the first present: that present still waits for content arriving meanwhile. */
  private startCompiled = false;
  /** Groups of held draws still to compile, one a run, and when the first of the current ones started (null: none yet). */
  private groups: (readonly THREE.Object3D[])[] = [];
  private groupsSince: number | null = null;
  private readonly counts: PrecompileStats = { runs: 0, failed: 0, gaveUp: 0, lastMs: 0, groups: 0 };

  /** @param disposed whether the adapter is gone (a compile settling after that counts nothing). */
  constructor(private readonly disposed: () => boolean) {}

  /** Something changed the programs: compile before the next present (the first present's wait stays the first's). */
  want(): void {
    this.wanted ??= 'scene';
  }

  /** Compile these groups of objects, each alone, before the next present (after any compile wanted of the scene). */
  wantGroups(groups: readonly (readonly THREE.Object3D[])[]): void {
    // A new batch of groups waits its own wait (none of the last batch is left or running).
    if (this.groups.length === 0 && this.run?.reason !== 'group') this.groupsSince = null;
    for (const g of groups) if (g.length > 0) this.groups.push(g);
  }

  /** A new renderer (a lost device): what ran is let go and its first present waits as the first one did. */
  restart(): void {
    this.startCompiled = false;
    this.run?.job.release();
    this.run = null;
    this.wanted = 'start';
  }

  /** Nothing wanted, no group waiting and nothing running. */
  idle(): boolean {
    return this.wanted === null && this.run === null && this.groups.length === 0;
  }

  /** A precompile runs now (frames that are not captures are skipped). */
  active(): boolean {
    return this.run !== null;
  }

  /** The running compile, whose `aside` a capture draws through (null: none). */
  job(): Precompile | null {
    return this.run?.job ?? null;
  }

  /** A precompile runs and is still waited for at `now` (one past its wait or stalled is given up here). */
  running(now: number): boolean {
    if (this.run === null) return false;
    if (now - this.run.startedAt < PRECOMPILE_WAIT_MS && now - this.run.job.lastProgressAt() < PRECOMPILE_STALL_MS) return true;
    this.run.job.release();
    this.run = null;
    this.counts.gaveUp += 1;
    return false;
  }

  /**
   * Whether this frame waits for a precompile, starting one when it is wanted.
   * `startHeld`: the first present still waits for the start scenes' content (at most PRECOMPILE_WAIT_MS);
   * `compile`: the scene as the frame would draw it, or a group's objects alone, compiled (null: no camera yet,
   * nothing to compile).
   */
  holds(startHeld: () => boolean, compile: PrecompileStart | null): boolean {
    const now = performance.now();
    if (this.running(now)) return true;
    // Content can come after the start's compile began (a decal clipped on a worker): the first present waits for it
    // all the same, within the start's wait.
    if (this.startCompiled) {
      if (startHeld() && now - (this.startHeldSince ??= now) < PRECOMPILE_WAIT_MS) return true;
      this.startCompiled = false;
    }
    if ((this.wanted === null && this.groups.length === 0) || compile === null) return false;
    if (this.wanted === 'start' && startHeld()) {
      this.startHeldSince ??= now;
      if (now - this.startHeldSince < PRECOMPILE_WAIT_MS) return true;
    }
    let reason: PrecompileReason;
    let group: readonly THREE.Object3D[] | undefined;
    if (this.wanted !== null) {
      reason = this.wanted;
      this.wanted = null;
    } else {
      // The groups wanted together share one wait: past it, what is left builds at its first draw.
      if (this.groupsSince !== null && now - this.groupsSince >= PRECOMPILE_WAIT_MS) {
        this.groups = [];
        this.groupsSince = null;
        this.counts.gaveUp += 1;
        return false;
      }
      this.groupsSince ??= now;
      reason = 'group';
      group = this.groups.shift()!;
      this.counts.groups += 1;
    }
    let job: Precompile;
    try {
      job = group !== undefined ? compile(group) : compile();
    } catch {
      this.counts.failed += 1;
      return false;
    }
    const run = { startedAt: now, reason, job };
    this.run = run;
    const settle = (failed: boolean): void => {
      if (this.run !== run) return;
      this.run = null;
      if (this.disposed()) return;
      const ms = performance.now() - run.startedAt;
      this.counts.runs += 1;
      if (failed) this.counts.failed += 1;
      this.counts.lastMs = Math.round(ms);
      this.settled = { startedAt: run.startedAt, ms };
      if (run.reason === 'start') this.startCompiled = true;
      if (this.groups.length === 0) this.groupsSince = null;
    };
    job.done.then(
      () => settle(false),
      () => settle(true),
    );
    return true;
  }

  /** The precompile that settled since the last drawn frame (once; null: none). */
  takeSettled(): { readonly startedAt: number; readonly ms: number } | null {
    const s = this.settled;
    this.settled = null;
    return s;
  }

  /** The counts for diagnostics (null before any precompile ran). */
  diagnostics(): (PrecompileStats & { running: boolean }) | null {
    const c = this.counts;
    if (this.run === null && c.runs + c.failed + c.gaveUp === 0) return null;
    return { ...c, running: this.run !== null };
  }
}
