/**
 * The simulation worker's live input.
 *
 * The main thread owns the input devices. On every frame it samples the input
 * owner ONCE (an `ActionFrame`, the same call the runtime makes per step in
 * single-thread mode) and sends it with the frame's tick. The worker runs the
 * frame's fixed steps; this source turns the one sampled frame into one frame
 * per executed step:
 *
 * - the first step of the tick gets the sampled frame (edges included);
 * - further steps of the same tick get its continuation — a `pressed` button
 *   is `held`, a `released` one is `none`, a press (`anyPressed`) is gone, a finger on the touchpad rests (exactly
 *   what a second sample of the browser owner would return in the same frame: no new device events);
 * - a tick that runs no step (a display faster than the step rate, a paused
 *   game) keeps its frame for the next tick, merged with the next sample so
 *   no press or release is lost.
 *
 * Each player's input goes this way on its own: the frame's own fields (the
 * first local player's) and everybody's under `players`.
 *
 * Deterministic replays do not go through here: a recorded input (a replay,
 * the MCP input exercise) is per step and runs in the worker as recorded.
 */
import { clampActionValue } from '@thirdlight/project-model/input';
import { mergeInputStatus, upgradeActionFrameV1, type ActionFrame, type ActionSource, type ActionValue, type JumpPhase, type PlayerInput, type PointerSample, type TouchSample } from '@thirdlight/runtime';

/**
 * The pointer on a further step of the same tick — where it is
 * and what is held, without the sample's movement, wheel and edges (they
 * belong to the first step).
 */
export function continuePointer(p: PointerSample): PointerSample {
  if (p.dx === undefined && p.dy === undefined && p.wheel === undefined && p.pressed === undefined && p.released === undefined) return p;
  return { x: p.x, y: p.y, ...(p.buttons !== undefined ? { buttons: p.buttons } : {}), ...(p.over !== undefined ? { over: p.over } : {}), ...(p.locked !== undefined ? { locked: p.locked } : {}), ...(p.overUi !== undefined ? { overUi: p.overUi } : {}) };
}

const q4 = (v: number): number => {
  const r = Math.round(v * 1e4) / 1e4;
  return r === 0 ? 0 : r;
};

/** Two pointer samples with no step between them: the newer position and buttons, the movement and wheel added, the edges of both. */
export function mergePointer(a: PointerSample | undefined, b: PointerSample | undefined): PointerSample | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  const dx = q4(clampActionValue((a.dx ?? 0) + (b.dx ?? 0)));
  const dy = q4(clampActionValue((a.dy ?? 0) + (b.dy ?? 0)));
  const wheel = q4(clampActionValue((a.wheel ?? 0) + (b.wheel ?? 0)));
  const pressed = (a.pressed ?? 0) | (b.pressed ?? 0);
  const released = (a.released ?? 0) | (b.released ?? 0);
  return {
    x: b.x,
    y: b.y,
    ...(dx !== 0 ? { dx } : {}),
    ...(dy !== 0 ? { dy } : {}),
    ...(wheel !== 0 ? { wheel } : {}),
    ...(b.buttons !== undefined ? { buttons: b.buttons } : {}),
    ...(pressed !== 0 ? { pressed } : {}),
    ...(released !== 0 ? { released } : {}),
    ...(b.over !== undefined ? { over: b.over } : {}),
    ...(b.locked !== undefined ? { locked: b.locked } : {}),
    ...(b.overUi !== undefined ? { overUi: b.overUi } : {}),
  };
}

/** The fingers on the touchpad on a further step of the same tick: where they are, without the sample's movement. */
const continueTouches = (touches: readonly TouchSample[]): readonly TouchSample[] =>
  touches.every((t) => t.dx === undefined && t.dy === undefined) ? touches : touches.map(({ id, x, y }) => ({ id, x, y }));

/** Two samples of the touchpad with no step between them: the newer one's fingers, with what each moved in both. */
function mergeTouches(before: readonly TouchSample[] | undefined, next: readonly TouchSample[] | undefined): readonly TouchSample[] | undefined {
  if (before === undefined || next === undefined) return next;
  const share = (v: number): number => q4(Math.min(1, Math.max(-1, v)));
  return next.map((t) => {
    const was = before.find((b) => b.id === t.id);
    if (was === undefined) return t;
    const dx = share((was.dx ?? 0) + (t.dx ?? 0));
    const dy = share((was.dy ?? 0) + (t.dy ?? 0));
    return { id: t.id, x: t.x, y: t.y, ...(dx !== 0 ? { dx } : {}), ...(dy !== 0 ? { dy } : {}) };
  });
}

/** An action value that is an amount per sample (`i`) without its amount — what a further step of the same sample sees. */
function spent(a: ActionValue, p: JumpPhase): ActionValue {
  return { v: 0, ...(a.x !== undefined ? { x: 0 } : {}), ...(a.y !== undefined ? { y: 0 } : {}), p, i: a.i ?? 1 };
}

/** The phase a held input has on the next step when nothing new happened. */
export function continuePhase(p: JumpPhase): JumpPhase {
  return p === 'pressed' ? 'held' : p === 'released' ? 'none' : p;
}

/** One player's input on a further step in the same tick (no new device events). */
export function continueInput(input: PlayerInput): PlayerInput {
  const actions: Record<string, ActionValue> = {};
  for (const name of Object.keys(input.actions ?? {})) {
    const a = input.actions![name]!;
    const p = continuePhase(a.p);
    // A per-sample amount (pointer movement, wheel) is spent on the first step.
    if (a.i !== undefined) actions[name] = a.v === 0 && (a.x ?? 0) === 0 && (a.y ?? 0) === 0 && p === a.p ? a : spent(a, p);
    else actions[name] = p === a.p ? a : withPhase(a, p);
  }
  return { ...(input.actions !== undefined ? { actions } : {}), ...(input.pointer !== undefined ? { pointer: continuePointer(input.pointer) } : {}), ...(input.touch !== undefined ? { touch: continueTouches(input.touch) } : {}) };
}

/** An action value with another phase. */
function withPhase(a: ActionValue, p: JumpPhase): ActionValue {
  return { v: a.v, ...(a.x !== undefined ? { x: a.x } : {}), ...(a.y !== undefined ? { y: a.y } : {}), p, ...(a.i !== undefined ? { i: a.i } : {}) };
}

/** The frame's continuation for a further step in the same tick: only what the players hold goes on (frame version 2). */
export function continueFrame(f: ActionFrame): ActionFrame {
  return { stepIndex: f.stepIndex, ...continueInput(f), ...(f.players !== undefined ? { players: Object.fromEntries(Object.entries(f.players).map(([slot, input]) => [slot, continueInput(input)])) } : {}) };
}

/**
 * Two phases seen in a row with no step between them, as what the next step
 * should see now and what it should see after (null: nothing pending). An
 * edge (`pressed`, `released`) is never dropped.
 */
export function mergePhase(pending: JumpPhase, next: JumpPhase): { now: JumpPhase; then: JumpPhase | null } {
  if (pending === 'pressed') return next === 'released' || next === 'none' ? { now: 'pressed', then: 'released' } : { now: 'pressed', then: null };
  if (pending === 'released') return next === 'pressed' ? { now: 'released', then: 'pressed' } : { now: 'released', then: null };
  return { now: next, then: null };
}

/** Edges still owed to the next step after a merge, by action. */
type Owed = ReadonlyMap<string, JumpPhase>;
/** The owed edges of the frame's own input; everybody else's are under their slot. */
const OWN = '';

/** `next` with the amount of `before` added, both amounts of kind `i` ({@link ActionValue}'s) or `next` none. */
function addAmount(next: ActionValue, before: ActionValue, i: 1 | 2): ActionValue {
  const sum = (a: number, b: number): number => q4(clampActionValue(a + b, i));
  return { v: sum(next.v, before.v), ...(next.x !== undefined ? { x: sum(next.x, before.x ?? 0) } : {}), ...(next.y !== undefined ? { y: sum(next.y, before.y ?? 0) } : {}), p: next.p, i };
}

/** One player's input of two samples with no step between them, and the edges a further step still owes them (null: none). */
function mergeInput(before: PlayerInput | undefined, next: PlayerInput): { readonly input: PlayerInput; readonly owed: Owed | null } {
  if (before === undefined) return { input: next, owed: null };
  const actions: Record<string, ActionValue> = {};
  const owed = new Map<string, JumpPhase>();
  for (const name of Object.keys(next.actions ?? {})) {
    const a0 = next.actions![name]!;
    const prev = before.actions?.[name];
    // Per-sample amounts of two samples before one step add up. A pointer that rests by the newer sample has none (nor
    // the mark of one): the step is still owed what it moved before.
    const rests = a0.i === undefined && a0.v === 0 && (a0.x ?? 0) === 0 && (a0.y ?? 0) === 0;
    const a = prev?.i !== undefined && (rests || a0.i === prev.i) ? addAmount(a0, prev, prev.i) : a0;
    const m = prev !== undefined ? mergePhase(prev.p, a.p) : { now: a.p, then: null };
    actions[name] = m.now === a.p ? a : withPhase(a, m.now);
    if (m.then !== null) owed.set(name, m.then);
  }
  const pointer = mergePointer(before.pointer, next.pointer);
  // The first press of both samples (a second one before a step is not seen, as two presses in one sample).
  const press = before.press ?? next.press;
  const touch = mergeTouches(before.touch, next.touch);
  return {
    input: { ...(next.actions !== undefined || before.actions !== undefined ? { actions } : {}), ...(pointer !== undefined ? { pointer } : {}), ...(press !== undefined ? { press } : {}), ...(touch !== undefined ? { touch } : {}) },
    owed: owed.size > 0 ? owed : null,
  };
}

/** A continuation with the edges a merge still owes. */
function withOwed(input: PlayerInput, owed: Owed | undefined): PlayerInput {
  if (owed === undefined || input.actions === undefined) return input;
  const actions = { ...input.actions };
  for (const [name, p] of owed) if (actions[name] !== undefined) actions[name] = withPhase(actions[name], p);
  return { ...input, actions };
}

/**
 * The per-tick input of the worker (an `ActionSource` for the runtime).
 * `push` is called once per tick with the main thread's sample (or null:
 * no sample, e.g. input suspended); `sample` is the runtime's per-step call.
 */
export class TickInputSource implements ActionSource {
  private pending: ActionFrame | null = null;
  /** Edges still owed to the next steps after a merge, by player (`OWN`: the frame's own input). */
  private owed: Map<string, Owed> | null = null;
  private consumed = true;
  private readonly onReset: ((reason?: string) => void) | undefined;

  constructor(onReset?: (reason?: string) => void) {
    this.onReset = onReset;
  }

  push(sampled: ActionFrame | null): void {
    if (sampled === null) return;
    // A version 1 frame (an older input owner or recording) reads as version 2.
    const frame = upgradeActionFrameV1(sampled) as ActionFrame;
    if (this.consumed || this.pending === null) {
      this.pending = frame;
      this.owed = null;
      this.consumed = false;
      return;
    }
    // The previous tick ran no step: merge, keeping its edges.
    const p = this.pending;
    const owed = new Map<string, Owed>();
    const merge = (key: string, before: PlayerInput | undefined, next: PlayerInput): PlayerInput => {
      const m = mergeInput(before, next);
      if (m.owed !== null) owed.set(key, m.owed);
      return m.input;
    };
    // The host's input entries of both samples (the newer device and list, the events of both).
    const input = mergeInputStatus(p.input, frame.input);
    this.pending = {
      stepIndex: frame.stepIndex,
      ...merge(OWN, p, frame),
      ...(input !== undefined ? { input } : {}),
      // Who plays is the newer sample's: a player it does not list is gone.
      ...(frame.players !== undefined ? { players: Object.fromEntries(Object.entries(frame.players).map(([slot, next]) => [slot, merge(slot, p.players?.[slot], next)])) } : {}),
    };
    this.owed = owed.size > 0 ? owed : null;
  }

  sample(stepIndex: number): ActionFrame {
    const f = this.pending;
    if (f === null) return { stepIndex };
    // The next step of this tick sees the continuation (or the owed edge of a merge).
    let next = continueFrame(f);
    const { owed } = this;
    if (owed !== null) {
      const { players } = next;
      next = { ...next, ...withOwed(next, owed.get(OWN)), ...(players !== undefined ? { players: Object.fromEntries(Object.entries(players).map(([slot, input]) => [slot, withOwed(input, owed.get(slot))])) } : {}) };
      this.owed = null;
    }
    this.pending = next;
    this.consumed = true;
    return { ...f, stepIndex };
  }

  reset(reason?: string): void {
    this.pending = null;
    this.owed = null;
    this.consumed = true;
    this.onReset?.(reason);
  }
}
