/**
 * What the players at other machines do, for the scripts of a server: what
 * they press and what they click.
 *
 * A player's machine tells what changed since its last news: the values of
 * its players' actions, and every press and release in between. The server
 * plays those back one a step, so a script there sees `pressed` in exactly
 * one step, however many steps one piece of news covers. A pointer is about
 * the screen it is on and stays there, as does the text of a password.
 */
import { isPlainObject } from '@thirdlight/shared';

import type { ActionFrame } from '../actions';
import { MAX_FRAME_ACTIONS, validateActionValues, validateInputPress, type ActionValue, type InputPress, type JumpPhase } from '../input-values';
import type { PlayerInput } from '../player-input';
import { validateUiEvent, type HeardUiEvent, type UiEventKind, type UiEventRecord } from '../ui';

/** Values are told to a hundredth: a stick at rest never is quite still. */
const FINENESS = 100;
const told = (v: number): number => Math.round(v * FINENESS) / FINENESS;
/** Presses and releases of one action that may wait for their step. */
const EDGES_MAX = 16;

/** How an action went on: down, up, or (without a press or release a script would see) held, at rest. */
type Edge = 'd' | 'u' | 'h' | 'n';
const PHASE: Readonly<Record<Edge, JumpPhase>> = Object.freeze({ d: 'pressed', u: 'released', h: 'held', n: 'none' });

/** The interface's events that only are about the machine they happen on, or that the engine itself answers. */
const OWN_EVENTS: ReadonlySet<UiEventKind> = new Set<UiEventKind>(['focus', 'show', 'hide', 'toggle', 'mode', 'restart', 'scene', 'reload', 'load', 'unload', 'hold']);

/** A player's actions as they travel: how each went on, and its value. */
type ActionNews = Readonly<Record<string, readonly [string, number, number?, number?]>>;

// ---- A player's machine --------------------------------------------------------

interface Known {
  value: ActionValue | null;
  down: boolean;
  edges: string;
  /** What the server was told last. */
  v: number;
  x: number;
  y: number;
}

const REST: ActionValue = Object.freeze({ v: 0, p: 'none' });

/** What a player's machine tells of what its players press. */
export class InputsTold {
  private readonly players = new Map<number, { readonly actions: Map<string, Known>; seen: PlayerInput['actions']; press: InputPress | null; changed: boolean }>();

  /** Nothing was told yet. */
  clear(): void {
    this.players.clear();
  }

  /** A step of a player here: their input in it. */
  step(slot: number, input: Pick<ActionFrame, 'actions' | 'press'>): void {
    let p = this.players.get(slot);
    if (p === undefined) this.players.set(slot, (p = { actions: new Map(), seen: undefined, press: null, changed: false }));
    if (input.press !== undefined) {
      p.press = input.press;
      p.changed = true;
    }
    const { actions } = input;
    if (actions === p.seen) return;
    p.seen = actions;
    p.changed = true;
    for (const name in actions) this.look(p.actions, name, actions[name]!);
    for (const [name, k] of p.actions) if (k.value !== REST && actions?.[name] === undefined) this.look(p.actions, name, REST);
  }

  private look(known: Map<string, Known>, name: string, a: ActionValue): void {
    // An amount (how far a mouse moved) is about its own screen.
    if (a.i !== undefined) return;
    let k = known.get(name);
    if (k === undefined) known.set(name, (k = { value: null, down: false, edges: '', v: 0, x: 0, y: 0 }));
    if (k.value === a) return;
    k.value = a;
    const down = a.p === 'pressed' || a.p === 'held';
    if (a.p === 'pressed') k.edges += 'd';
    else if (a.p === 'released') k.edges += 'u';
    else if (down !== k.down) k.edges += down ? 'h' : 'n';
    k.down = down;
  }

  /** What there is to tell of a player since the last time (null: nothing). */
  take(slot: number): readonly [number, ActionNews, InputPress | null] | null {
    const p = this.players.get(slot);
    if (p === undefined || !p.changed) return null;
    p.changed = false;
    const news: Record<string, readonly [string, number, number?, number?]> = {};
    let any = p.press !== null;
    for (const [name, k] of p.actions) {
      const a = k.value ?? REST;
      const [v, x, y] = [told(a.v), told(a.x ?? 0), told(a.y ?? 0)];
      if (k.edges === '' && v === k.v && x === k.x && y === k.y) continue;
      any = true;
      news[name] = a.x === undefined && a.y === undefined ? [k.edges, v] : [k.edges, v, x, y];
      Object.assign(k, { edges: '', v, x, y });
    }
    const { press } = p;
    p.press = null;
    return any ? [slot, news, press] : null;
  }

  /** The step's interface events the server's scripts may want, as they travel: who did it, and what (which it says again where it was in their own part of the screen). */
  static clicks(events: readonly HeardUiEvent[]): (readonly [number, UiEventRecord])[] {
    return events.filter((e) => !OWN_EVENTS.has(e.kind)).map(({ player, ...at }) => {
      const e: UiEventRecord = at.own === true ? { ...at, player } : at;
      if (e.secret === undefined) return [player, e];
      const { value, ...rest } = e;
      return [player, { ...rest, secret: typeof e.secret === 'number' ? e.secret : String(value ?? '').length }];
    });
  }
}

// ---- The server --------------------------------------------------------------------

interface Heard {
  readonly actions: Map<string, { value: ActionValue; v: number; x: number | undefined; y: number | undefined; down: boolean; edges: string }>;
  press: InputPress | null;
  input: PlayerInput;
  /** Its next step is another one than this. */
  busy: boolean;
}

/** What the server heard of the players at the other machines. */
export class InputsHeard {
  private readonly players = new Map<number, Heard>();
  private made: Readonly<Record<string, PlayerInput>> | null = null;

  clear(): void {
    this.players.clear();
    this.made = null;
  }

  /** A player is gone: nothing is held down any more. */
  gone(slot: number): void {
    if (this.players.delete(slot)) this.made = null;
  }

  /** News of what a player of the machine that tells it presses (nonsense changes nothing). */
  heard(value: unknown, isTheirs: (slot: number) => boolean): void {
    if (!Array.isArray(value) || typeof value[0] !== 'number' || !isTheirs(value[0]) || !isPlainObject(value[1])) return;
    const slot = value[0];
    let p = this.players.get(slot);
    if (p === undefined) this.players.set(slot, (p = { actions: new Map(), press: null, input: Object.freeze({}), busy: false }));
    for (const [name, raw] of Object.entries(value[1])) {
      if (!Array.isArray(raw) || typeof raw[0] !== 'string' || !/^[duhn]*$/.test(raw[0])) continue;
      const [edges, v, x, y] = raw as [string, unknown, unknown, unknown];
      const checked = validateActionValues({ [name]: { v, p: 'none', ...(x !== undefined ? { x } : {}), ...(y !== undefined ? { y } : {}) } }, undefined);
      if (!checked.ok) continue;
      const a = checked.actions[name]!;
      const known = p.actions.get(name);
      if (known === undefined && p.actions.size >= MAX_FRAME_ACTIONS) continue;
      p.actions.set(name, { value: known?.value ?? REST, v: a.v, x: a.x, y: a.y, down: known?.down === true, edges: `${known?.edges ?? ''}${edges}`.slice(-EDGES_MAX) });
      p.busy = true;
    }
    const press = value[2] === null || value[2] === undefined ? null : validateInputPress(value[2]);
    if (press?.ok === true) {
      p.press = press.press;
      p.busy = true;
    }
  }

  /** The step's frame with what the players elsewhere do in it. */
  into(frame: ActionFrame): ActionFrame {
    for (const p of this.players.values()) if (p.busy) this.step(p);
    if (this.players.size === 0) return frame;
    this.made ??= Object.freeze(Object.fromEntries([...this.players].map(([slot, p]) => [slot, p.input])));
    return { ...frame, players: frame.players === undefined ? this.made : { ...this.made, ...frame.players } };
  }

  private step(p: Heard): void {
    p.busy = false;
    this.made = null;
    const actions: Record<string, ActionValue> = {};
    for (const [name, a] of p.actions) {
      const edge = a.edges[0] as Edge | undefined;
      if (edge !== undefined) {
        a.edges = a.edges.slice(1);
        a.down = edge === 'd' || edge === 'h';
        // The press after it, or the step in which it is only held (or at rest) again.
        p.busy = true;
      }
      const phase = edge !== undefined ? PHASE[edge] : a.down ? 'held' : 'none';
      // A tap can be over by the time its value is told.
      const v = a.down && a.v === 0 && a.x === undefined ? 1 : a.v;
      if (a.value.v !== v || a.value.p !== phase || a.value.x !== a.x || a.value.y !== a.y) a.value = Object.freeze({ v, ...(a.x !== undefined ? { x: a.x } : {}), ...(a.y !== undefined ? { y: a.y } : {}), p: phase });
      actions[name] = a.value;
    }
    const { press } = p;
    p.press = null;
    if (press !== null) p.busy = true;
    p.input = Object.freeze({ actions: Object.freeze(actions), ...(press !== null ? { press } : {}) });
  }

  /** A player's interface event as the server's scripts read it (null: nonsense). */
  static click(value: unknown, isTheirs: (slot: number) => boolean): { readonly slot: number; readonly event: UiEventRecord } | null {
    if (!Array.isArray(value) || typeof value[0] !== 'number' || !isTheirs(value[0])) return null;
    const checked = validateUiEvent(value[1]);
    if (!checked.ok || OWN_EVENTS.has(checked.event.kind)) return null;
    const { secret, ...event } = checked.event;
    return { slot: value[0], event: typeof secret === 'number' ? { ...event, value: '*'.repeat(secret), secret: true } : event };
  }
}
