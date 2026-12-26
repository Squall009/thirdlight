/**
 * What the climbing and parkour tests share: a scene of blocks with a player
 * on a floor (the character kit's), played with a script of inputs in the
 * page or the simulation worker, and what the character did, step by step.
 *
 * Input: `x` to the right (+X) and `y` forward (−Z), as the move action with
 * the camera behind the character; a press of jump lasts one step, then it
 * is held for as long as the script says so.
 */
import type { ActionFrame } from '@thirdlight/runtime';

import { stepDigest } from '@thirdlight/game-host';

import { behaviorModule, startHarness, type Mode } from '../m22-worker/harness';
import { block, DT, MODULES_3D, SETTINGS, T, sceneOf, type Any } from '../3d/character-kit';

export { block, T, sceneOf, SETTINGS, HZ, STAND_Y, tiltZ, type Any } from '../3d/character-kit';

/** What is pressed in a step. */
export interface Pressed {
  readonly x?: number;
  readonly y?: number;
  readonly jump?: boolean;
  /** Further actions by name: a button (true), or an axis pair. */
  readonly actions?: Readonly<Record<string, boolean | readonly [number, number]>>;
}

/** One step of the player: its origin, whether it is on the ground, the way it faces (degrees), what its hands do, and how tall it is. */
export interface Step {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly grounded: boolean;
  readonly facing: number;
  readonly move: string | null;
  readonly object: string | null;
  readonly progress: number;
  readonly along: number;
  readonly up: number;
  /** How tall its capsule is. */
  readonly height: number;
}

export interface Played {
  /** Every step (page mode only). */
  readonly steps: Step[];
  readonly digests: string[];
  readonly errors: Any[];
  /** What the scripts saved (with `storage: true` in the extra config). */
  readonly saved: Record<string, any>;
}

/** An object of a scene, marked. */
export const marked = (e: Any, climbable: Any = {}): Any => ({ ...e, components: { ...e.components, climbable } });

function framesOf(script: (s: number) => Pressed, steps: number): ActionFrame[] {
  const out: ActionFrame[] = [];
  const was = new Map<string, boolean>();
  const phase = (name: string, on: boolean): 'none' | 'pressed' | 'held' | 'released' => {
    const before = was.get(name) === true;
    was.set(name, on);
    return on ? (before ? 'held' : 'pressed') : before ? 'released' : 'none';
  };
  for (let s = 0; s < steps + 60; s += 1) {
    const p = script(s);
    const actions: Any = { move: { v: p.x ?? 0, x: p.x ?? 0, y: p.y ?? 0, p: 'none' }, jump: { v: p.jump === true ? 1 : 0, p: phase('jump', p.jump === true) } };
    for (const [name, v] of Object.entries(p.actions ?? {})) actions[name] = typeof v === 'boolean' ? { v: v ? 1 : 0, p: phase(name, v) } : { v: v[0], x: v[0], y: v[1], p: 'none' };
    out.push({ stepIndex: s, actions } as unknown as ActionFrame);
  }
  return out;
}

/**
 * Plays `steps` steps of a scene and watches the player `who`; `eye`: the way
 * the camera looks (rad) as the character's step says (absent: along −Z);
 * `also`: what else is read of the game after a step (both page mode only).
 */
export async function play(mode: Mode, scene: { snapshot: Any; physics: Any }, script: (s: number) => Pressed, steps: number, extra: Any = {}, who = 'player-0001', eye?: (s: Step) => number, also?: (rt: Any) => void): Promise<Played> {
  const h = await startHarness(mode, { snapshot: scene.snapshot, settings: SETTINGS, physics: scene.physics, digestSteps: true, replay: framesOf(script, steps), modules: MODULES_3D, host: { buildId: 'b' }, ...extra });
  const out: Step[] = [];
  if (mode === 'single') {
    const rt = h.rt as Any;
    // By the runtime's step, which the script's frames are for (a few steps ran before the first one watched: they read as it does).
    rt.setStepWatcher?.((step: number) => {
      h.digests.push(stepDigest(rt));
      const c = rt.controllers.characterState(who);
      if (eye !== undefined && out.length > 0) rt.cameraYawSource = () => eye(out[out.length - 1]!);
      while (c !== undefined && out.length < step) {
        also?.(rt);
        out.push({ x: c.position.x, y: c.position.y, z: c.position.z, grounded: c.grounded, facing: c.facing, move: c.parkour?.move ?? null, object: c.parkour?.object ?? null, progress: c.parkour?.progress ?? 0, along: c.parkour?.along ?? 0, up: c.parkour?.up ?? 0, height: c.height });
      }
      return false;
    });
  }
  try {
    let now = 10;
    while (h.digests.length < steps) {
      now += DT;
      await h.tick(now);
    }
    const d = h.rt.getDiagnostics();
    return { steps: out.slice(0, steps), digests: h.digests.slice(0, steps), errors: d.ok ? d.diagnostics.errors : [d], saved: extra.storage === true ? await h.storage() : {} };
  } finally {
    await h.dispose();
  }
}

/** The moves in the order they came, each with the steps it lasted. */
export function movesOf(steps: readonly Step[]): string[] {
  const out: string[] = [];
  let last: string | null = null;
  for (const s of steps) {
    if (s.move !== last && s.move !== null) out.push(s.move);
    last = s.move;
  }
  return out;
}

/** The first step from `from` on in which the character does `move`. */
export const firstOf = (steps: readonly Step[], move: string, from = 0): number => steps.findIndex((s, i) => i >= from && s.move === move);

export { behaviorModule, T as transformOf, type Mode };
