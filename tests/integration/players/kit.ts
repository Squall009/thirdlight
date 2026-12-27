/**
 * A small level for tests of several players: a floor, a character placed
 * for the first player and one for the second, and a prefab character the
 * others play as, run through the production game host with a recorded
 * input that says who joins, leaves and presses what.
 */
import { physics3DConfigOf, type ActionFrame, type PlayerInput, type PointerSample, type RosterEntry, type UiEventRecord } from '@thirdlight/runtime';

import { MODULES_3D } from '../3d/character-kit';
import { behaviorModule, startHarness, type Harness, type Mode } from '../m22-worker/harness';

export type Any = any;
export const HZ = 120;
export const DT = 1 / HZ;
export const SETTINGS = { gravity_y: -20, run_speed: 4, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
export const T = (position: number[]): Any => ({ position, rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
/** The capsule origin's height standing on y = 0. */
export const STAND_Y = 0.91;

export function box(id: string, c: number[], h: number[]): Any {
  return { id, components: { transform: T(c), collider: { shape: { type: 'box', hx: h[0], hy: h[1], hz: h[2] } } } };
}

/** The first player's character at x 0 and the second's far to the right, on a wide floor. */
export function level(more: readonly Any[] = []): Any[] {
  return [
    { id: 'hero-1', components: { transform: T([0, STAND_Y, 0]), controller: {} } },
    { id: 'hero-2', components: { transform: T([12, STAND_Y, 0]), controller: { player: 2 } } },
    box('floor-1', [0, -0.5, 0], [40, 0.5, 40]),
    ...more,
  ];
}

/** The character of a player without a placed one. */
export const FRIEND = { prefabId: 'friend', displayName: 'Friend', createdRevision: 1, entityCount: 1, depth: 1, entities: [{ localId: 'root', components: { transform: T([0, 0, 0]), controller: {} } }] };

/** A stick held (x reads as across, y as ahead). */
export const stick = (x: number, y = 0): Any => ({ v: x, x, y, p: 'none' });
export const pressed: Any = { v: 1, p: 'pressed' };

export const join = (slot: number, name = ''): RosterEntry => ({ op: 'join', slot, id: `local-${slot}`, name, local: true });
export const leave = (slot: number): RosterEntry => ({ op: 'leave', slot });

/** What happens in one step of the recording. */
export interface Happens {
  readonly roster?: readonly RosterEntry[];
  /** The first local player's actions. */
  readonly own?: Record<string, Any>;
  /** Their mouse. */
  readonly pointer?: PointerSample;
  /** The other players' actions, by slot. */
  readonly others?: Record<string, Record<string, Any>>;
  /** What the UI's buttons and the like said. */
  readonly ui?: readonly UiEventRecord[];
}

/** `steps` recorded frames, `at(step)` saying what each holds. */
export function recording(steps: number, at: (step: number) => Happens): ActionFrame[] {
  return Array.from({ length: steps + 200 }, (_, s) => {
    const h = at(s);
    const players: Record<string, PlayerInput> = Object.fromEntries(Object.entries(h.others ?? {}).map(([slot, actions]) => [slot, { actions }]));
    return { stepIndex: s, actions: h.own ?? {}, ...(h.pointer !== undefined ? { pointer: h.pointer } : {}), ...(Object.keys(players).length > 0 ? { players } : {}), ...(h.roster !== undefined ? { roster: h.roster } : {}), ...(h.ui !== undefined ? { ui: h.ui } : {}) } as ActionFrame;
  });
}

export interface Played {
  readonly h: Harness;
  readonly digests: readonly string[];
  /** What scripts noted (`note(ctx, key, value)`), in order. */
  readonly notes: Record<string, Any[]>;
  readonly errors: Any[];
}

/** Script text: `note(ctx, key, value)` keeps values under a save key, and `spot(ctx, id)` is where an object is. */
export const NOTES = `
const note = (ctx, key, value) => { const list = ctx.save.get(key) ?? []; list.push(value); ctx.save.set(key, list); };
const spot = (ctx, id) => { const t = ctx.world.transform(id); return t === undefined ? null : t.position.map((v) => Math.round(v * 1000) / 1000); };
`;

export interface Level {
  readonly entities: readonly Any[];
  readonly players: Any;
  /** Script text by behavior id. */
  readonly scripts?: Record<string, string>;
  readonly prefabs?: readonly Any[];
  readonly snapshot?: Any;
  readonly harness?: Any;
}

export function start(mode: Mode, l: Level, replay?: readonly ActionFrame[]): Promise<Harness> {
  const entities = [...l.entities];
  return startHarness(mode, {
    snapshot: {
      snapshotId: 'players@r1',
      projectId: 'players',
      revision: 1,
      scene: { schemaVersion: 4, sceneId: 'scene-main', revision: 1, entities },
      scenes: [{ sceneId: 'scene-main', start: true, entityIds: entities.map((e) => e.id) }],
      prefabs: l.prefabs ?? [FRIEND],
      ...(l.players !== null ? { players: l.players } : {}),
      ...(l.snapshot ?? {}),
    },
    settings: SETTINGS,
    physics: physics3DConfigOf(entities, SETTINGS, { required: true, ...(l.players !== null ? { players: l.players } : {}) }),
    storage: true,
    digestSteps: true,
    modules: MODULES_3D,
    behaviors: Object.entries(l.scripts ?? {}).map(([id, text]) => behaviorModule(id, NOTES + text)),
    ...(replay !== undefined ? { replay } : {}),
    ...(l.harness ?? {}),
  });
}

/** The step count scripts read as `ctx.stepIndex` (the steps a start settles in count). */
export const stepOf = (h: Harness): number => {
  const d = (h.rt as Any).getDiagnostics();
  return d.ok ? (d.diagnostics.stepIndex as number) : 0;
};

/** Play a recording up to step `steps`, then read what the scripts noted (`look`: after every step). */
export async function play(mode: Mode, l: Level, steps: number, at: (step: number) => Happens, look?: (h: Harness, step: number) => void): Promise<Played> {
  const h = await start(mode, l, recording(steps, at));
  try {
    let now = 10;
    while (stepOf(h) < steps) {
      now += DT;
      await h.tick(now);
      look?.(h, stepOf(h));
    }
    const digests = [...h.digests];
    const d = (h.rt as Any).getDiagnostics();
    return { h, digests, notes: (await h.storage()) as Record<string, Any[]>, errors: d.ok ? d.diagnostics.errors.filter((e: Any) => e.code !== 'behavior_log') : [d] };
  } finally {
    await h.dispose();
  }
}
