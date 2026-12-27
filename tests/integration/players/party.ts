/**
 * Several players at one machine, for a game without a screen: each goes by
 * where everybody and everything is and presses what a person would.
 *
 * What a player does is written as a generator: each `yield` is what they
 * press in one step of the game. They wait for each other by looking.
 */
import type { ActionFrame, PlayerInput, RosterEntry, UiEventRecord } from '@thirdlight/runtime';

import { startHarness, type Harness } from '../m22-worker/harness';
import type { Any, Game } from '../shooter/kit';
import { join } from './kit';

const RATE = 120;

export type Vec3 = readonly [number, number, number];
/** One step: where the stick points (`x` to the right, `y` ahead), and the buttons down. */
export interface Press {
  readonly x?: number;
  readonly y?: number;
  readonly held?: readonly string[];
}
export type Doing = Generator<Press, void, void>;

export class Party {
  rt: Any = null;
  /** What was pressed, step by step. */
  readonly frames: ActionFrame[] = [];
  /** Why somebody could not go on. */
  failed: unknown = null;
  private readonly doing = new Map<number, Doing>();
  private readonly down = new Map<number, ReadonlySet<string>>();
  private roster: RosterEntry[] = [];
  private said: UiEventRecord[] = [];

  /** `first`: what the player who is there from the start does. */
  constructor(private readonly game: Game, first: (p: Party) => Doing) {
    this.doing.set(1, first(this));
  }

  // ---- what they know

  named(name: string, nth = 0): string {
    const found = this.game.objects.filter((e) => e.name === name)[nth];
    if (found === undefined) throw new Error(`the scene has no "${name}"`);
    return found.id;
  }

  /** Where an object is in the world. */
  where(name: string): Vec3 {
    const at = [0, 0, 0];
    if (this.rt.sim.worldTransformOf(this.named(name), at, [0, 0, 0, 1]) !== true) throw new Error(`"${name}" is not in the world`);
    return at as never;
  }

  characterOf(slot: number): string | null {
    return this.rt.players.view().find((p: Any) => p.slot === slot)?.entityId ?? null;
  }

  /** Where a player stands (nowhere: far below). */
  at(slot: number): Vec3 {
    const id = this.characterOf(slot);
    const state = id === null ? undefined : this.rt.controllers.characterState(id);
    return state === undefined ? [0, -1000, 0] : [state.position.x, state.position.y, state.position.z];
  }

  grounded(slot: number): boolean {
    return this.rt.controllers.characterState(this.characterOf(slot)).grounded as boolean;
  }

  /** What a player's part of the screen says at a path: what is theirs, else what is everybody's. */
  screen(slot: number, path: string): Any {
    const read = (model: Any): Any => path.split('.').reduce((o: Any, k) => o?.[k], model);
    const { model, players } = this.rt.uiView();
    return read(players?.find((p: Any) => p.slot === slot)?.model) ?? read(model);
  }

  /** The documents over everybody's screen. */
  get shown(): readonly string[] {
    return this.rt.uiView().shown.map((d: Any) => d.doc);
  }

  /** How far the picture is split (0: one for everybody, 1: one each). */
  get split(): number {
    return this.rt.readCameraView([0, 0, 0], [0, 0, 0, 1])?.open ?? 0;
  }

  // ---- what they do

  /** Somebody presses Start on another gamepad, and does this from then on. */
  comes(slot: number, does: (p: Party) => Doing): void {
    this.roster.push(join(slot));
    this.doing.set(slot, does(this));
  }

  /** Everybody lets go of everything. */
  rest(): void {
    for (const slot of this.doing.keys()) this.doing.set(slot, (function* nothing(): Doing {})());
  }

  /** Somebody presses a button of a document. */
  clicks(slot: number, doc: string, widget: string, name = widget): void {
    this.said.push({ kind: 'click', doc, widget, name, player: slot } as UiEventRecord);
  }

  *until(what: string, is: () => boolean, seconds = 20): Doing {
    for (let i = 0; !is(); i += 1) {
      if (i > seconds * RATE) throw new Error(`waited ${seconds} s for ${what}; they are at ${[...this.doing.keys()].map((s) => this.at(s).map((v) => v.toFixed(1)).join(', ')).join(' and ')}`);
      yield {};
    }
  }

  *wait(seconds: number): Doing {
    for (let i = 0; i < seconds * RATE; i += 1) yield {};
  }

  *tap(button: string): Doing {
    for (let i = 0; i < 8; i += 1) yield { held: [button] };
    yield {};
  }

  /** Walks to a place. The camera looks along -Z all the time, so ahead is there. */
  *walk(slot: number, x: number, z: number, held: readonly string[] = [], near = 0.15): Doing {
    for (let i = 0; ; i += 1) {
      const [px, , pz] = this.at(slot);
      const far = Math.hypot(x - px, z - pz);
      if (far < near) return;
      if (i > 12 * RATE) throw new Error(`player ${slot} is stuck at ${px.toFixed(2)}, ${pz.toFixed(2)} on the way to ${x}, ${z}`);
      const speed = Math.min(1, far / 0.3) / far;
      yield { x: (x - px) * speed, y: (pz - z) * speed, held };
    }
  }

  /** Jumps to a place and is there when it stands again. */
  *leap(slot: number, x: () => number, z: () => number): Doing {
    let up = false;
    for (let i = 0; i < 3 * RATE; i += 1) {
      const [px, , pz] = this.at(slot);
      const far = Math.hypot(x() - px, z() - pz);
      if (up && this.grounded(slot)) return;
      up ||= !this.grounded(slot);
      const speed = far < 0.05 ? 0 : Math.min(1, far / 0.3) / far;
      yield { x: (x() - px) * speed, y: (pz - z()) * speed, held: i < 30 ? ['jump'] : [] };
    }
    throw new Error(`player ${slot} did not come down again`);
  }

  // ---- the input the game asks for

  private pressed(slot: number): Record<string, Any> {
    let press: Press = {};
    try {
      press = this.rt === null || this.failed !== null ? {} : (this.doing.get(slot)?.next().value ?? {});
    } catch (e) {
      this.failed = e;
    }
    const was = this.down.get(slot) ?? new Set();
    const held = new Set(press.held ?? []);
    this.down.set(slot, held);
    const buttons = [...new Set([...held, ...was])].map((name) => [name, { v: held.has(name) ? 1 : 0, p: held.has(name) ? (was.has(name) ? 'held' : 'pressed') : 'released' }]);
    return { move: { v: press.x ?? 0, x: press.x ?? 0, y: press.y ?? 0, p: 'none' }, ...Object.fromEntries(buttons) };
  }

  readonly sample = (stepIndex: number): ActionFrame => {
    const roster = this.roster;
    const actions = this.pressed(1);
    const said = this.said;
    // Who comes in this step does something from the next one on.
    const players: Record<string, PlayerInput> = {};
    const coming = new Set(roster.map((r) => r.slot));
    for (const slot of this.doing.keys()) if (slot !== 1 && !coming.has(slot) && this.rt !== null && this.characterOf(slot) !== null) players[slot] = { actions: this.pressed(slot) };
    this.roster = this.roster.filter((r) => !roster.includes(r));
    this.said = this.said.filter((e) => !said.includes(e));
    const frame = { stepIndex, actions, ...(Object.keys(players).length > 0 ? { players } : {}), ...(roster.length > 0 ? { roster } : {}), ...(said.length > 0 ? { ui: said } : {}) } as ActionFrame;
    this.frames.push(frame);
    return frame;
  };

  readonly sampleMenu = (): { confirm: boolean; mute: boolean; confirmNeedsRelease: boolean } => ({ confirm: false, mute: false, confirmNeedsRelease: false });
  readonly markConfirmConsumed = (): void => undefined;
  readonly dispose = (): void => undefined;

  /** Play on until `done`, at most so many seconds. */
  async play(h: Harness, done: () => boolean, seconds: number): Promise<void> {
    const from = this.frames.length;
    while (this.rt === null || !done()) {
      if (this.frames.length - from > seconds * RATE) throw new Error(`not done after ${seconds} s: ${[...this.doing.keys()].map((s) => `player ${s} at ${this.at(s).map((v) => v.toFixed(1)).join(', ')}`).join('; ')}`);
      await h.tick((this.now += 1 / RATE));
      this.rt = h.rt;
      if (this.failed !== null) throw this.failed;
    }
  }
  private now = 10;
}

/** The game with its players in it, on the page. */
export const party = async (game: Game, first: (p: Party) => Doing): Promise<{ p: Party; h: Harness }> => {
  const p = new Party(game, first);
  return { p, h: await startHarness('single', { ...game.config, digestSteps: true, input: p }) };
};
