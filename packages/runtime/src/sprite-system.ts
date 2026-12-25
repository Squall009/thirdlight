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
 * Pure and deterministic (no clock, no `Math.random`).
 */
import { SPRITE_COMPONENT_LIMITS, SPRITE_DIRECTIONS, SPRITE_TURNS, type EntityV3, type SpriteComponent, type SpriteDirection, type SpriteTiming, type SpriteTurn } from '@thirdlight/project-model';
import { mat4, type Mat4 } from '@thirdlight/shared';

import { seededUnit } from './random';
import { SpritePlayer, spritePlayStateProblem, type SpritePlayState } from './sprite-player';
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
  handle: BehaviorSpriteHandle | null;
}

const DIRECTIONS: readonly unknown[] = [...SPRITE_TURNS, ...SPRITE_DIRECTIONS];
const isDirection = (v: unknown): v is SpriteTurn | SpriteDirection => DIRECTIONS.includes(v);
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function headingOf(x: number, z: number): number {
  const part = Math.round((Math.atan2(x, z) / (2 * Math.PI)) * HEADINGS);
  return (((part + HEADINGS) % HEADINGS) / HEADINGS) * 2 * Math.PI;
}

export class SpriteSystem {
  private readonly timings: ReadonlyMap<string, SpriteTiming>;
  private readonly playing = new Map<string, Playing>();
  private readonly shown = new Map<string, SpritePicture>();
  /** Records of a restored save whose objects are not loaded yet. */
  private readonly waiting = new Map<string, SpriteSave>();
  private readonly warned = new Set<string>();
  private readonly world = mat4();

  constructor(
    sheets: readonly SpriteTiming[],
    private readonly host: SpriteSystemHost,
  ) {
    this.timings = new Map(sheets.map((s) => [s.sheetId, s]));
  }

  get size(): number {
    return this.playing.size;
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
      const s: Playing = { id: e.id, component: c, player: new SpritePlayer(timing, this.host.hz), sheet: c.sheet, direction: 'object', heading: null, from: { x: 0, z: 0, known: false }, driven: false, handle: null };
      this.start(s);
      this.playing.set(e.id, s);
      const saved = this.waiting.get(e.id);
      if (saved !== undefined) {
        this.waiting.delete(e.id);
        this.resume(s, saved);
      }
      this.show(s);
    }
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

  private handleOf(s: Playing): BehaviorSpriteHandle {
    const { id, player: p } = s;
    /** What a script asked for and got: from now on a save keeps this sprite. */
    const did = (ok: boolean): boolean => {
      if (ok) s.driven = true;
      return ok;
    };
    const named = (name: unknown, ask: (name: string) => boolean): boolean => {
      if (!isText(name)) return false;
      const ok = ask(name);
      if (!ok) this.lacks(id, s.sheet, name);
      return did(ok);
    };
    return Object.freeze({
      play: (name?: string, restart?: boolean) => (name === undefined || name === '' ? did(p.play(undefined, restart === true)) : named(name, (n) => p.play(n, restart === true))),
      queue: (name: string) => named(name, (n) => p.queue(n)),
      stop: () => {
        did(true);
        p.stop();
      },
      show: (frame: string) => {
        if (!isText(frame)) return false;
        p.show(frame);
        return did(true);
      },
      setSpeed: (speed: number) => {
        const { min, max } = SPRITE_COMPONENT_LIMITS.speed;
        if (typeof speed !== 'number' || !(speed >= min && speed <= max)) return false;
        p.setSpeed(speed);
        return did(true);
      },
      speed: () => p.speed(),
      setDirection: (direction: string) => {
        if (!isDirection(direction)) return false;
        s.direction = direction;
        return did(true);
      },
      face: (x: number, z: number) => {
        if (typeof x !== 'number' || typeof z !== 'number' || !Number.isFinite(x) || !Number.isFinite(z) || (x === 0 && z === 0)) return false;
        s.direction = headingOf(x, z);
        return did(true);
      },
      setSheet: (sheetId: string) => {
        const timing = this.timings.get(String(sheetId));
        if (timing === undefined) {
          this.warnOnce(`sprite "${id}": the sprite sheet "${String(sheetId).slice(0, 64)}" is not in the game; its picture stays`);
          return false;
        }
        p.setSheet(timing);
        s.sheet = timing.sheetId;
        return did(true);
      },
      sheet: () => s.sheet,
      animation: () => p.animation() ?? '',
      step: () => p.shown(),
      time: () => p.time(),
      playing: () => p.playing(),
    });
  }

  // ---- saves -------------------------------------------------------------------

  /** Whether a sprite stands elsewhere than its component alone would bring it: one that loops as authored does not. */
  private kept(s: Playing): boolean {
    return s.driven || s.heading !== null || s.player.ends();
  }

  saveState(): SpritesSave {
    const out: Record<string, SpriteSave> = Object.fromEntries(this.waiting);
    for (const [id, s] of this.playing) {
      if (!this.kept(s)) continue;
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
      const bad = (what: string): string => `the sprite of "${id.slice(0, 64)}" ${what}`;
      const problem = spritePlayStateProblem(row);
      if (problem !== null) return bad(problem);
      const { sheet, direction, heading } = row as Record<string, unknown>;
      if (sheet !== undefined && typeof sheet !== 'string') return bad('names its sheet by its id');
      if (direction !== undefined && !isDirection(direction) && !Number.isFinite(direction)) return bad('faces a direction or a heading');
      if (heading !== undefined && !Number.isFinite(heading)) return bad('has a heading in radians');
    }
    return null;
  }

  /** Every sprite where the save left it; one it does not name as its component starts it. */
  restoreState(v: SpritesSave | undefined): void {
    const rows = new Map(Object.entries(v ?? {}));
    this.waiting.clear();
    for (const [id, s] of this.playing) {
      const row = rows.get(id);
      rows.delete(id);
      if (row === undefined && !this.kept(s)) continue;
      this.start(s);
      if (row !== undefined) this.resume(s, row);
      this.show(s);
    }
    for (const [id, row] of rows) this.waiting.set(id, row);
  }

  private resume(s: Playing, row: SpriteSave): void {
    const timing = row.sheet === undefined ? undefined : this.timings.get(row.sheet);
    if (timing !== undefined) {
      s.player.setSheet(timing);
      s.sheet = timing.sheetId;
    }
    s.player.restore(row);
    if (row.direction !== undefined) s.direction = row.direction;
    s.heading = row.heading ?? null;
    s.driven = true;
  }
}
