/**
 * The loaded objects' sprites: a playback for each object with a `sprite`
 * component, the way each figure faces, and the script API over them
 * (`ctx.sprite`).
 *
 * Stepped with the animators, once a fixed step. What the page needs to draw
 * is one small record a sprite (`pictures`), and a new one only when a
 * picture changed: a crowd that stands still costs the page nothing.
 *
 * The simulation knows of no view. It says where a figure faces in the world
 * (as its object is turned, or a heading), and the page picks the side each
 * view sees. A heading taken from movement needs a centimetre of it and stays
 * while the figure stands, so nobody turns by trembling on the spot.
 *
 * One hand at a time says what a sprite plays and how fast: its object's
 * animator when it has one ({@link SpriteSystem.stage}), else scripts and
 * timelines. Where it faces, its sheet and its look stay with scripts.
 *
 * Pure and deterministic (no clock, no `Math.random`).
 */
import { SPRITE_COMPONENT_LIMITS, SPRITE_DIRECTIONS, SPRITE_TURNS, type EntityV3, type SpriteComponent, type SpriteDirection, type SpriteTiming, type SpriteTurn } from '@thirdlight/project-model';
import { mat4, type Mat4 } from '@thirdlight/shared';

import type { AnimatorSpriteStage } from './animator';
import { seededUnit } from './random';
import { SpritePlayer, spritePlayStateProblem, type SpritePlayState } from './sprite-player';
import type { TimelineSpritePort } from './timeline';
import type { AnimatorEventRecord, BehaviorSpriteHandle } from './types-behavior-world';

/** How far a figure goes on the ground before its heading is taken again, metres. */
const HEADING_METRES = 0.01;
/** A longer way in one step is a change of place, not a walk. */
const PLACED_METRES = 2;
/** The parts of a turn headings are told apart by: finer than any side of a figure, so walking straight on changes nothing. */
const HEADINGS = 256;

/** What a sprite shows: all the page needs to pick its frame. */
export interface SpritePicture {
  readonly sheet: string;
  /** The animation (null: one frame shows, or the sheet has no animation). */
  readonly animation: string | null;
  readonly step: number;
  readonly frame: string | null;
  /** Where the figure faces: as its object is turned, one side to every view, or a heading in the world (radians about Y, 0 along +Z). */
  readonly direction: 'object' | SpriteDirection | number;
}

/** A sprite's record in a save (what is left out is as its component starts it). */
export interface SpriteSave extends SpritePlayState {
  readonly sheet?: string;
  readonly direction?: SpriteTurn | SpriteDirection | number;
  readonly heading?: number;
}
export type SpritesSave = Readonly<Record<string, SpriteSave>>;

/** What a sprite shows, for the one of another machine that shows the same (`starts`: how often an animation was started; absent: its animator says what plays). */
export interface SpriteTold extends SpriteSave {
  readonly starts?: number;
}

/** Why a sprite's record, a save's or another machine's, cannot be read (null: it can). */
export function spriteRecordProblem(row: unknown): string | null {
  const problem = spritePlayStateProblem(row);
  if (problem !== null) return problem;
  const { sheet, direction, heading, starts } = row as Record<string, unknown>;
  if (sheet !== undefined && typeof sheet !== 'string') return 'names its sheet by its id';
  if (direction !== undefined && !isDirection(direction) && !Number.isFinite(direction)) return 'faces a direction or a heading';
  if (heading !== undefined && !Number.isFinite(heading)) return 'has a heading in radians';
  return starts === undefined || Number.isSafeInteger(starts) ? null : 'counts its starts in whole numbers';
}

export interface SpriteSystemHost {
  readonly hz: number;
  readonly seed: number;
  inactive(): ReadonlySet<string>;
  stepIndex(): number;
  worldMatrix(entityId: string, out: Mat4): boolean;
  warn(message: string): void;
}

interface Playing {
  readonly id: string;
  readonly component: SpriteComponent;
  readonly player: SpritePlayer;
  sheet: string;
  direction: SpriteTurn | SpriteDirection | number;
  /** The heading of its last movement (null: it has not moved). */
  heading: number | null;
  /** Where that heading was taken (null before its first step). */
  readonly from: { x: number; z: number; known: boolean };
  /** Something other than its component has played it: a save keeps where it stands. */
  driven: boolean;
  /** How often a script changed its sheet or the way it faces. */
  turned: number;
  /** What the state of its object's animator has it play (null: no animator plays it). */
  state: { readonly animation: string; readonly loop: boolean; readonly lacking: boolean } | null;
  handle: BehaviorSpriteHandle | null;
}

const NOBODY: ReadonlySet<string> = new Set();
const DIRECTIONS: readonly unknown[] = [...SPRITE_TURNS, ...SPRITE_DIRECTIONS];
const isDirection = (v: unknown): v is SpriteTurn | SpriteDirection => DIRECTIONS.includes(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function headingOf(x: number, z: number): number {
  const part = Math.round((Math.atan2(x, z) / (2 * Math.PI)) * HEADINGS);
  return (((part + HEADINGS) % HEADINGS) / HEADINGS) * 2 * Math.PI;
}

export class SpriteSystem {
  private readonly timings: Map<string, SpriteTiming>;
  private readonly playing = new Map<string, Playing>();
  private readonly shown = new Map<string, SpritePicture>();
  /** Records of a restored save whose objects are not loaded yet. */
  private readonly waiting = new Map<string, SpriteSave>();
  private readonly warned = new Set<string>();
  private readonly world = mat4();
  /** What the timelines' sprite tracks drive. */
  readonly timelinePort: TimelineSpritePort = {
    cue: (id, key) => {
      const s = this.playing.get(id);
      if (s === undefined) return false;
      const h = this.handle(id)!;
      if (key.direction !== undefined) h.setDirection(key.direction);
      if (key.speed !== undefined) h.setSpeed(key.speed);
      if (key.animation !== undefined) h.play(key.animation, true);
      if (key.frame !== undefined) h.show(key.frame);
      this.show(s);
      return true;
    },
    pass: (id, steps) => {
      const s = this.playing.get(id);
      if (s === undefined || s.state !== null) return;
      s.player.pass(steps);
      this.show(s);
    },
  };

  constructor(
    sheets: readonly SpriteTiming[],
    private readonly host: SpriteSystemHost,
  ) {
    this.timings = new Map(sheets.map((s) => [s.sheetId, s]));
  }

  get size(): number {
    return this.playing.size;
  }

  /** A sheet as it is from now on (an editor's, changed while its sprites play): each goes on in the same place of it. */
  setSheet(timing: SpriteTiming): void {
    this.timings.set(timing.sheetId, timing);
    for (const s of this.playing.values()) {
      if (s.sheet !== timing.sheetId) continue;
      this.wear(s, timing);
      this.show(s);
    }
  }

  /** What every loaded sprite shows (a new record only where a picture changed). */
  get pictures(): ReadonlyMap<string, SpritePicture> {
    return this.shown;
  }

  /** `ctx.sprite(id)`: one handle an object. */
  handle(entityId: string): BehaviorSpriteHandle | null {
    const s = this.playing.get(entityId);
    if (s === undefined) return null;
    s.handle ??= this.handleOf(s);
    return s.handle;
  }

  add(entities: readonly EntityV3[]): void {
    for (const e of entities) {
      const c = (e.components as { sprite?: SpriteComponent }).sprite;
      if (c === undefined) continue;
      const timing = this.timings.get(c.sheet);
      if (timing === undefined) {
        this.warnOnce(`sprite "${e.id}": the sprite sheet "${c.sheet}" is not in the game`);
        continue;
      }
      const s: Playing = { id: e.id, component: c, player: new SpritePlayer(timing, this.host.hz), sheet: c.sheet, direction: 'object', heading: null, from: { x: 0, z: 0, known: false }, driven: false, turned: 0, state: null, handle: null };
      this.start(s);
      this.playing.set(e.id, s);
      this.show(s);
    }
  }

  /** An object's sprite, started over, for its animator, which alone says from now on what plays and how fast (null: the object has no sprite). */
  stage(id: string): AnimatorSpriteStage | null {
    const s = this.playing.get(id);
    if (s === undefined) return null;
    this.start(s);
    const { min, max } = SPRITE_COMPONENT_LIMITS.speed;
    const own = s.component.speed ?? 1;
    return {
      play: (animation, loop, start) => {
        // Its first state starts it, every later one moves it on.
        if (s.state !== null) s.driven = true;
        this.perform(s, animation, loop, start);
        this.show(s);
      },
      setRate: (rate) => s.player.setSpeed(Math.min(max, Math.max(min, Number.isFinite(rate) ? rate * own : 0))),
      // What cannot be shown is over at once: a state must not wait for its end.
      progress: () => (s.state?.lacking === true ? 1 : s.player.progress()),
      pass: (steps) => {
        s.player.pass(steps);
        this.show(s);
      },
    };
  }

  /** Play a state's animation; one the sheet lacks leaves the picture, held. */
  private perform(s: Playing, animation: string, loop: boolean, start: number): void {
    const lacking = !s.player.perform(animation, loop, start);
    s.state = { animation, loop, lacking };
    if (!lacking) return;
    this.lacks(s.id, s.sheet, animation);
    s.player.stop();
  }

  remove(ids: ReadonlySet<string>): void {
    for (const id of ids) {
      this.playing.delete(id);
      this.shown.delete(id);
    }
  }

  /** Back to how the components start them (a replay or a new run). */
  reset(): void {
    this.waiting.clear();
    for (const s of this.playing.values()) {
      this.start(s);
      this.show(s);
    }
  }

  /** One fixed step: the pictures move on, their events go to `fired`, and who walks turns. */
  step(fired: AnimatorEventRecord[]): void {
    const off = this.host.inactive();
    const stepIndex = this.host.stepIndex();
    for (const [id, s] of this.playing) {
      // A switched-off object holds its picture.
      if (off.size > 0 && off.has(id)) continue;
      for (const name of s.player.step()) fired.push(Object.freeze({ entityId: id, name, clip: s.player.animation() ?? '', stepIndex }));
      if (s.direction === 'movement') this.turn(s);
      this.show(s);
    }
  }

  // ---- one sprite ------------------------------------------------------------

  /** Everything as the component has it at the start. */
  private start(s: Playing): void {
    const { component: c, player: p } = s;
    p.setSheet(this.timings.get(c.sheet)!);
    p.restore({ ...(c.speed !== undefined ? { speed: c.speed } : {}) });
    if (c.frame !== undefined) p.show(c.frame);
    else if (c.animation !== undefined && !p.play(c.animation)) {
      // The first picture of the sheet's first, held: a figure that moves would hide that the name is wrong.
      this.lacks(s.id, c.sheet, c.animation);
      p.stop();
    } else if (c.randomStart === true) p.startAt(seededUnit(this.host.seed, 'sprite-start', s.id));
    s.sheet = c.sheet;
    s.direction = c.direction ?? 'object';
    s.heading = null;
    s.from.known = false;
    s.driven = false;
    s.state = null;
    p.starts = 0;
    s.turned = 0;
  }

  /** Note what a sprite shows now, when it is something else than before. */
  private show(s: Playing): void {
    const animation = s.player.animation();
    const step = s.player.shown();
    const frame = s.player.frame();
    const direction = s.direction === 'movement' ? (s.heading ?? 'object') : s.direction;
    const last = this.shown.get(s.id);
    if (last !== undefined && last.step === step && last.direction === direction && last.animation === animation && last.frame === frame && last.sheet === s.sheet) return;
    this.shown.set(s.id, Object.freeze({ sheet: s.sheet, animation, step, frame, direction }));
  }

  private turn(s: Playing): void {
    if (!this.host.worldMatrix(s.id, this.world)) return;
    const x = this.world[12]!;
    const z = this.world[14]!;
    const { from } = s;
    const way = Math.hypot(x - from.x, z - from.z);
    if (from.known && way < HEADING_METRES) return;
    if (from.known && way <= PLACED_METRES) s.heading = headingOf(x - from.x, z - from.z);
    from.x = x;
    from.z = z;
    from.known = true;
  }

  private warnOnce(message: string): void {
    if (this.warned.has(message) || this.warned.size > 256) return;
    this.warned.add(message);
    this.host.warn(message);
  }

  private lacks(id: string, sheet: string, animation: string): void {
    this.warnOnce(`sprite "${id}": its sprite sheet "${sheet}" has no animation "${animation.slice(0, 64)}"; its picture stays`);
  }

  private face(s: Playing, direction: Playing['direction']): void {
    if (direction !== s.direction) s.turned += 1;
    s.direction = direction;
  }

  /** Go on from another sheet. An animator's state whose animation the last sheet lacked, or this one does, starts here. */
  private wear(s: Playing, timing: SpriteTiming): void {
    if (s.sheet !== timing.sheetId) s.turned += 1;
    s.player.setSheet(timing);
    s.sheet = timing.sheetId;
    if (s.state !== null && (s.state.lacking || s.player.animation() !== s.state.animation)) this.perform(s, s.state.animation, s.state.loop, 0);
  }

  private handleOf(s: Playing): BehaviorSpriteHandle {
    const { id, player: p } = s;
    /** What a script asked for and got: from now on a save keeps this sprite. */
    const did = (ok: boolean): boolean => {
      if (ok) s.driven = true;
      return ok;
    };
    const free = (): boolean => {
      if (s.state === null) return true;
      this.warnOnce(`sprite "${id}": its animator says what it plays: set the animator's parameters or play one of its states`);
      return false;
    };
    const named = (name: unknown, ask: (name: string) => boolean): boolean => {
      if (!isText(name)) return false;
      const ok = ask(name);
      if (!ok) this.lacks(id, s.sheet, name);
      return did(ok);
    };
    return Object.freeze({
      play: (name?: string, restart?: boolean) => free() && (name === undefined || name === '' ? did(p.play(undefined, restart === true)) : named(name, (n) => p.play(n, restart === true))),
      queue: (name: string) => free() && named(name, (n) => p.queue(n)),
      stop: () => {
        if (!free()) return;
        did(true);
        p.stop();
      },
      show: (frame: string) => {
        if (!isText(frame) || !free()) return false;
        p.show(frame);
        return did(true);
      },
      setSpeed: (speed: number) => {
        const { min, max } = SPRITE_COMPONENT_LIMITS.speed;
        if (typeof speed !== 'number' || !(speed >= min && speed <= max) || !free()) return false;
        p.setSpeed(speed);
        return did(true);
      },
      speed: () => p.speed(),
      setDirection: (direction: string) => {
        if (!isDirection(direction)) return false;
        this.face(s, direction);
        return did(true);
      },
      face: (x: number, z: number) => {
        if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z) || (x === 0 && z === 0)) return false;
        this.face(s, headingOf(x, z));
        return did(true);
      },
      setSheet: (sheetId: string) => {
        const timing = this.timings.get(String(sheetId));
        if (timing === undefined) {
          this.warnOnce(`sprite "${id}": the sprite sheet "${String(sheetId).slice(0, 64)}" is not in the game; its picture stays`);
          return false;
        }
        this.wear(s, timing);
        return did(true);
      },
      sheet: () => s.sheet,
      animation: () => p.animation() ?? '',
      step: () => p.shown(),
      time: () => p.time(),
      playing: () => p.playing(),
    });
  }

  // ---- another machine's -------------------------------------------------------

  /** Another number whenever `told` may say something else (undefined: the object has no sprite). */
  changesOn(id: string): number | undefined {
    const s = this.playing.get(id);
    return s === undefined ? undefined : s.turned + s.player.changes;
  }

  /** Whether one that has just been started comes to where it is by itself (what its animator plays, that one tells). */
  asStarted(id: string): boolean {
    const s = this.playing.get(id);
    return s === undefined || (s.state !== null ? s.turned === 0 : !s.driven && !s.player.ends());
  }

  /** What a sprite shows, for the one of another machine. */
  told(id: string): SpriteTold {
    const s = this.playing.get(id)!;
    const c = s.component;
    return {
      ...(s.state === null ? { ...s.player.save(), starts: s.player.starts } : {}),
      ...(s.sheet !== c.sheet ? { sheet: s.sheet } : {}),
      ...(s.direction !== (c.direction ?? 'object') ? { direction: s.direction } : {}),
    };
  }

  /** Show what another machine's shows; it stood so `late` steps ago. */
  follow(id: string, v: SpriteTold, late: number): void {
    const s = this.playing.get(id);
    if (s === undefined) return;
    const timing = this.timings.get(v.sheet ?? s.component.sheet);
    if (timing !== undefined && timing.sheetId !== s.sheet) this.wear(s, timing);
    this.face(s, v.direction ?? s.component.direction ?? 'object');
    if (s.state === null && v.starts !== undefined) s.player.follow(v, v.starts, late);
    s.driven = true;
    this.show(s);
  }

  // ---- saves -------------------------------------------------------------------

  /** Whether a sprite stands elsewhere than its component alone would bring it: one that loops as authored does not. */
  private kept(s: Playing): boolean {
    return s.driven || s.heading !== null || s.player.ends();
  }

  /** `animated`: the objects whose animators the save keeps: their sprites stand where those say. */
  saveState(animated: { has(id: string): boolean } = NOBODY): SpritesSave {
    const out: Record<string, SpriteSave> = Object.fromEntries(this.waiting);
    for (const [id, s] of this.playing) {
      if (!this.kept(s) && !(s.state !== null && animated.has(id))) continue;
      const c = s.component;
      out[id] = {
        ...s.player.save(),
        ...(s.sheet !== c.sheet ? { sheet: s.sheet } : {}),
        ...(s.direction !== (c.direction ?? 'object') ? { direction: s.direction } : {}),
        ...(s.heading !== null ? { heading: s.heading } : {}),
      };
    }
    return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }

  /** Why saved sprites cannot be restored (null: they can). */
  checkState(v: unknown): string | null {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return "the components section's sprites map objects to where their sprites stood";
    for (const [id, row] of Object.entries(v as Record<string, unknown>)) {
      const problem = spriteRecordProblem(row);
      if (problem !== null) return `the sprite of "${id.slice(0, 64)}" ${problem}`;
    }
    return null;
  }

  /**
   * A save's sprites are to come back: every one starts over as its component
   * has it, and the records wait for {@link resume}. A sprite that an animator
   * plays is left to it.
   */
  restoreState(v: SpritesSave | undefined): void {
    this.waiting.clear();
    for (const [id, row] of Object.entries(v ?? {})) this.waiting.set(id, row);
    for (const s of this.playing.values()) {
      if (s.state !== null) continue;
      this.start(s);
      this.show(s);
    }
  }

  /** The loaded sprites of `ids` where the restored save left them. */
  resume(ids: Iterable<string>): void {
    if (this.waiting.size === 0) return;
    for (const id of ids) {
      const s = this.playing.get(id);
      const row = this.waiting.get(id);
      if (s === undefined || row === undefined) continue;
      this.waiting.delete(id);
      const timing = row.sheet === undefined ? undefined : this.timings.get(row.sheet);
      if (timing !== undefined) this.wear(s, timing);
      this.place(s, row);
      this.show(s);
    }
  }

  private place(s: Playing, row: SpriteSave): void {
    // An animator that has gone on to another state since the save plays that one: the animation's place is not its.
    if (s.state === null || (row.animation === s.state.animation && !s.state.lacking)) s.player.restore(row);
    if (row.direction !== undefined) s.direction = row.direction;
    s.heading = row.heading ?? null;
    s.driven = true;
  }
}
