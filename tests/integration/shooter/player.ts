/**
 * A player for a first person game without a screen. It is told where to go
 * and what to shoot at in the way a person would do it: it looks about by
 * moving the mouse, walks with the stick, holds and taps buttons, and goes by
 * what it can see (where it is, where things are, what the screen says).
 *
 * What it does is written as generators: each `yield` is what it presses in
 * one step of the game.
 */
import { worldToScreen, type ActionFrame, type PadRequest, type PointerSample } from '@thirdlight/runtime';

import type { Any, Game } from './kit';

export type Vec3 = readonly [number, number, number];
/** One step: where to walk (`x` to the right, `y` ahead), how far the view turns (degrees to the right and down), which way to lean (−1 left, 1 right), and the buttons down. */
export interface Press {
  readonly walk?: readonly [x: number, y: number];
  readonly turn?: readonly [right: number, down: number];
  readonly lean?: number;
  readonly held?: readonly string[];
  /** Where the mouse points, in a game that shows it. */
  readonly pointer?: PointerSample;
}
export type Doing = Generator<Press, void, void>;

/** Degrees the view turns for a hundred pixels of mouse: the first person camera's own measure. */
const DEGREES = 6;
const deg = (rad: number): number => (rad * 180) / Math.PI;
/** An angle as the short way round. */
const short = (a: number): number => ((((a + 180) % 360) + 360) % 360) - 180;

export class Player {
  /** The running game (its page runtime), and its physics to look along. */
  rt: Any = null;
  port: Any = null;
  /** What it pressed, step by step. */
  readonly frames: ActionFrame[] = [];
  /** What its gamepad was made to do, one after the other. */
  readonly felt: string[] = [];
  private readonly down = new Set<string>();
  readonly id: string;

  constructor(private readonly game: Game, private readonly plan: (p: Player) => Doing) {
    this.id = this.named('Player');
    this.doing = plan(this);
  }
  private doing: Doing;
  done = false;
  /** Why it could not go on (a game that asks for input stops at an error in it without saying which). */
  failed: unknown = null;

  playPads(requests: readonly PadRequest[]): void {
    for (const r of requests) {
      if (r.op === 'rumble') this.felt.push(`shakes ${r.strong}`);
      else if (r.op === 'trigger') this.felt.push(`${r.side} trigger: ${r.effect === null ? 'free' : `${r.effect.kind} ${r.effect.strength}`}`);
    }
  }

  // ---- what it knows

  /** The object with a name (with `under`: the first below it that `is`). */
  named(name: string): string {
    const found = this.game.objects.find((e) => e.name === name);
    if (found === undefined) throw new Error(`the scene has no "${name}"`);
    return found.id;
  }

  /** Where it stands. */
  get at(): Vec3 {
    const { x, y, z } = this.rt.controllers.characterState(this.id).position;
    return [x, y, z];
  }

  get state(): Any {
    return this.rt.controllers.characterState(this.id);
  }

  /** Where its eyes are and which way they look: degrees to the left of −Z, and down. */
  get eyes(): { readonly at: Vec3; readonly yaw: number; readonly pitch: number } {
    const v = this.rt.cameraView();
    const [x, y, z, w] = v.rotation as [number, number, number, number];
    const ahead = [-2 * (x * z + w * y), -2 * (y * z - w * x), -(1 - 2 * (x * x + y * y))] as const;
    return { at: v.position, yaw: deg(Math.atan2(-ahead[0], -ahead[2])), pitch: -deg(Math.asin(ahead[1])) };
  }

  /** Where an object is in the world, and how it is turned. */
  private placeOf(id: string): { readonly at: Vec3; readonly turn: readonly [number, number, number, number] } {
    const [at, turn] = [[0, 0, 0], [0, 0, 0, 1]];
    if (this.rt.sim.worldTransformOf(id, at, turn) !== true) throw new Error(`"${id}" is not in the world`);
    return { at, turn } as never;
  }

  where(id: string): Vec3 {
    return this.placeOf(id).at;
  }

  /** How far an object is turned from upright (degrees). */
  tilt(id: string): number {
    const [x, , z] = this.placeOf(id).turn;
    return deg(Math.acos(Math.max(-1, Math.min(1, 1 - 2 * (x * x + z * z)))));
  }

  /** Whether nothing stands between its eyes and a point (`past`: what belongs to the thing at the point). */
  sees(point: Vec3, past: readonly string[] = []): boolean {
    const { at } = this.eyes;
    const line = [point[0] - at[0], point[1] - at[1], point[2] - at[2]];
    const far = Math.hypot(...line);
    const hit = this.port.raycast({ x: at[0], y: at[1], z: at[2] }, { x: line[0]! / far, y: line[1]! / far, z: line[2]! / far }, far - 0.1, { accept: (id: string) => !past.includes(id) });
    return hit === null;
  }

  /** An object and everything under it. */
  parts(id: string): string[] {
    return [id, ...this.game.objects.filter((e) => e.parentId === id).flatMap((e) => this.parts(e.id))];
  }

  /** What the screen says at a path. */
  screen(path: string): Any {
    return path.split('.').reduce((o: Any, k) => o?.[k], this.rt.uiView().model);
  }

  /** What its body shows (the player sees it by its shadow): how it stands, what its hands do, and the weapons in them. */
  get body(): readonly [stands: string, hands: string, holds: string] {
    const pose = this.rt.animatorPoses().get(this.id);
    const hidden: ReadonlySet<string> = this.rt.hiddenEntities();
    return [pose.state, pose.layers[0].state, ['Rifle', 'Pistol', 'Knife'].filter((name) => !hidden.has(this.named(`${name} on the body`))).join(', ')];
  }

  // ---- what it does

  *wait(seconds: number, held: readonly string[] = []): Doing {
    for (let i = 0; i < seconds * 120; i += 1) yield { held };
  }

  *tap(button: string, held: readonly string[] = []): Doing {
    for (let i = 0; i < 8; i += 1) yield { held: [...held, button] };
    yield { held };
  }

  /** How far the view is from a point: degrees to the right and down. */
  off(point: Vec3): readonly [number, number] {
    const { at, yaw, pitch } = this.eyes;
    const [x, y, z] = [point[0] - at[0], point[1] - at[1], point[2] - at[2]];
    return [-short(deg(Math.atan2(-x, -z)) - yaw), -deg(Math.atan2(y, Math.hypot(x, z))) - pitch];
  }

  /** The mouse on a point of the world, as the camera shows it. */
  onto([x, y, z]: Vec3): PointerSample {
    const at = worldToScreen(this.rt.cameraView(), 16 / 9, x, y, z);
    return { x: at.x, y: at.y, over: true };
  }

  /** Turns to a point as fast as a hand does. */
  *look(point: () => Vec3, held: readonly string[] = [], near = 0.15): Doing {
    for (;;) {
      const [right, down] = this.off(point());
      if (Math.hypot(right, down) < near) return;
      const share = Math.min(1, 5 / Math.hypot(right, down));
      yield { turn: [right * share, down * share], held };
    }
  }

  /** Walks to a place, looking where it goes. */
  *walk(x: number, z: number, o: { readonly held?: readonly string[]; readonly near?: number; readonly seconds?: number } = {}): Doing {
    for (let i = 0; ; i += 1) {
      const [px, , pz] = this.at;
      const far = Math.hypot(x - px, z - pz);
      if (far < (o.near ?? 0.12)) return;
      if (i > (o.seconds ?? 20) * 120) throw new Error(`stuck at ${px.toFixed(2)}, ${pz.toFixed(2)} on the way to ${x}, ${z}`);
      // By what the camera has before it, wherever it looks.
      const yaw = (this.eyes.yaw * Math.PI) / 180;
      const [dx, dz] = [(x - px) / far, (z - pz) / far];
      const speed = Math.min(1, far / 0.25);
      const [right, down] = far > 0.6 ? this.off([x, this.eyes.at[1], z]) : [0, 0];
      const share = Math.min(1, 4 / Math.max(1e-6, Math.hypot(right, down)));
      yield { walk: [(dx * Math.cos(yaw) - dz * Math.sin(yaw)) * speed, (-dx * Math.sin(yaw) - dz * Math.cos(yaw)) * speed], turn: [right * share, down * share], held: o.held ?? [] };
    }
  }

  private next(): IteratorResult<Press, void> {
    if (this.done || this.rt === null) return { done: true, value: undefined };
    try {
      const next = this.doing.next();
      this.done = next.done === true;
      return next;
    } catch (e) {
      this.failed = e;
      this.done = true;
      return { done: true, value: undefined };
    }
  }

  /** The next step's input. */
  readonly sample = (stepIndex: number): ActionFrame => {
    const next = this.next();
    const press: Press = next.value ?? {};
    const actions: Any = {
      move: { v: press.walk?.[0] ?? 0, x: press.walk?.[0] ?? 0, y: press.walk?.[1] ?? 0, p: 'none' },
      look: { v: (press.turn?.[0] ?? 0) / DEGREES, x: (press.turn?.[0] ?? 0) / DEGREES, y: -(press.turn?.[1] ?? 0) / DEGREES, p: 'none', i: 2 },
      lean: { v: press.lean ?? 0, x: press.lean ?? 0, p: 'none' },
    };
    const held = new Set(press.held ?? []);
    for (const name of new Set([...held, ...this.down])) actions[name] = { v: held.has(name) ? 1 : 0, p: held.has(name) ? (this.down.has(name) ? 'held' : 'pressed') : 'released' };
    this.down.clear();
    for (const name of held) this.down.add(name);
    const frame = { stepIndex, actions, ...(press.pointer !== undefined ? { pointer: press.pointer } : {}) } as ActionFrame;
    this.frames.push(frame);
    return frame;
  };

  // ---- the rest of what a game asks of its input

  readonly sampleMenu = (): { confirm: boolean; mute: boolean; confirmNeedsRelease: boolean } => ({ confirm: false, mute: false, confirmNeedsRelease: false });
  readonly markConfirmConsumed = (): void => undefined;
  readonly dispose = (): void => undefined;
}
