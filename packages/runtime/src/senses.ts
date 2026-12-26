/**
 * Those of the running game who notice others by themselves (`senses`), and
 * what a step does with them.
 *
 * - **Whom they see.** The players and who has one of their tags, as they
 *   stood at the end of the last step: near enough, in front of them, and
 *   with nothing in between (`sight.ts`) that hides all of their body
 *   (`seen-figures.ts`). How sure they grow, and how they forget again, is
 *   `sense-mind.ts`.
 * - **What they hear** is what scripts say is to be heard.
 * - **What it costs.** Each looks ten times a second, not all of them in the
 *   same step, and where no player is near four times less often. All of
 *   them together have so many rays a step: when that is not enough, those
 *   who have waited longest look first, and everybody looks less often. How
 *   long it takes to notice somebody is the same then.
 *
 * Everything goes by id, so a run repeats itself.
 */
import { sensesOf, type SensesSettings } from '@thirdlight/project-model';
import { isPlainObject, threadProfiler } from '@thirdlight/shared';

import type { CharacterBodySystem } from './character-bodies';
import { finiteVec, rotate3 } from './geometry3';
import type { ModelFacers } from './model-facers';
import type { NearPlayers } from './near-players';
import { isUnder } from './parent-frame';
import type { PhysicsVec3 } from './ports';
import { Figures, isPoint, SPOTS, spotOf, type Figure, type FiguresHost } from './seen-figures';
import type { BehaviorSenses, HeardEventRecord, NoticeEventRecord, SensedOther } from './sense-api';
import { Mind, secondsToNotice } from './sense-mind';
import type { Sight } from './sight';
import { STEP_SPAN } from './step-spans';
import type { BehaviorTagQuery } from './types-behavior-world';
import type { TransformState } from './types-simulation';
import { worldTransformOf } from './world-transform';

/** Looks a second, and how many times less often where no player is near. */
const LOOKS = 10;
const SELDOM = 4;
/** Rays a second for all of them together: with a wall in between a ray is some microseconds. */
const RAYS = 4000;
/** So many others one looks at at once: with more of them about, those are looked at first who have waited longest. */
const AT_A_LOOK = 8;
/** Eyes are so high up a body, and what one aims at (shares of its height). */
const EYES = 0.93;
const CHEST = 0.7;
/** Whom one sees one sees a little further, and further to the side: nobody comes and goes at the edge. */
const KEEPS = 1.1;
/** The turn of the head to look at a point (radians). */
const NECK = (75 * Math.PI) / 180;
/** Of the way a noise carries, walls leave so much. */
const WALLS = 0.5;
/** s: the same noise of the same maker is not told again sooner. */
const AGAIN = 0.25;
/** How sure one is of somebody one heard. */
const HEARD = 0.5;
/** Noises of which it is not known yet what is in between: past it another one is heard no further than through walls. */
const NOISES = 1024;
const NAME_MAX = 64;
const EASE_MAX = 10;
const HEIGHT_MAX = 100;

type Vec3 = readonly [number, number, number];

export interface SensesHost extends FiguresHost {
  readonly hz: number;
  readonly sight: Sight;
  readonly people: CharacterBodySystem;
  readonly nearby: NearPlayers;
  /** The tags of the objects in the game (null: not read yet). */
  readonly tags: BehaviorTagQuery | null;
  inactive(): ReadonlySet<string>;
  suspended(id: string): boolean;
  /** Another machine of an online game decides the object: it looks about there. */
  elsewhere(id: string): boolean;
  stepIndex(): number;
  /** The models that turn to where their objects go (null: there are none yet). */
  facers(): ModelFacers | null;
  tell(e: NoticeEventRecord | HeardEventRecord): void;
  warn(message: string): void;
}

/** One who notices others. */
interface Watcher {
  readonly id: string;
  readonly settings: SensesSettings;
  /** The tags it looks out for (null: not looked up yet). */
  mask: number | null;
  readonly minds: Map<string, Mind>;
  /** What it was told to look at (null: ahead). */
  at: Vec3 | null;
  /** The step it looked in last, and whether its turn has come and it waits for rays. */
  looked: number;
  waits: boolean;
  /** The last noise it heard, or did not, and when. */
  heard: { readonly key: string; readonly step: number; readonly there: boolean } | null;
  /** What it tells the other machines of an online game (null: to be told anew). */
  told: { readonly mark: string; readonly what: readonly SensedTold[] } | null;
}

interface Noise {
  readonly at: PhysicsVec3;
  readonly reach: number;
  readonly name: string;
  readonly from: string;
}

/** Somebody one may see: how far away, and how far to the side (0 ahead, 1 at the edge of what one sees; null: right beside one). */
interface View {
  readonly mind: Mind;
  readonly figure: Figure;
  readonly far: number;
  readonly off: number | null;
}

/** What a save keeps of somebody one knows of: who, how sure, where, how tall they were, how long ago that is (s), and how one came to know. */
export interface SavedSensed {
  readonly other: string;
  readonly sure: number;
  readonly at: readonly number[];
  readonly height: number;
  readonly since: number;
  readonly by: SensedOther['by'];
}
/** What a save keeps of all of them, and of how tall and how easy to notice somebody is just now. */
export interface SensesSave {
  readonly minds?: Readonly<Record<string, readonly SavedSensed[]>>;
  readonly tall?: Readonly<Record<string, number>>;
  readonly ease?: Readonly<Record<string, number>>;
}

/** What one knows of somebody, for the machines of an online game that only show it: as a save keeps it, and whether it sees them now. */
export type SensedTold = SavedSensed & { readonly seen: boolean };
/** How tall an object is just now (null: as its body), and how easy to notice (1: as anybody). */
export type SeenAs = readonly [tall: number | null, ease: number];

const eye: PhysicsVec3 = { x: 0, y: 0, z: 0 };
const spot: PhysicsVec3 = { x: 0, y: 0, z: 0 };

export class SensesSystem {
  readonly api: BehaviorSenses;
  private readonly all = new Map<string, Watcher>();
  /** Those switched on, by id (null: to be listed again). */
  private here: readonly Watcher[] | null = null;
  /** Those whose turn it is, who has waited longest first. */
  private readonly turns: Watcher[] = [];
  /** Noises, and who may hear them once it is known what is in between. */
  private noises: { readonly noise: Noise; readonly who: Watcher }[] = [];
  private readonly figures: Figures;
  /** Those with tags, as the masks name them, in this step. */
  private readonly tagged = new Map<number, readonly Figure[]>();
  /** How tall somebody is just now, and how easy to notice, where a script says so. */
  private readonly tall = new Map<string, number>();
  private readonly ease = new Map<string, number>();
  /** A loaded save's, for those who are not in the game yet. */
  private awaited = new Map<string, readonly SavedSensed[]>();
  private readonly every: number;
  private readonly unknown = new Set<string>();
  /** The steps since the run started: every run is as the first. */
  private now = 0;
  /** The number of the last look about. */
  private turn = 0;

  constructor(private readonly host: SensesHost) {
    this.every = Math.max(1, Math.round(host.hz / LOOKS));
    this.figures = new Figures(host);
    this.api = this.control();
  }

  // ---- who is here -------------------------------------------------------------------------

  /** Objects came into the game. */
  track(entities: readonly { readonly id: string; readonly components?: unknown }[]): void {
    for (const { id, components } of entities) {
      const c = (components as { senses?: unknown } | undefined)?.senses;
      if (c === undefined) continue;
      const w: Watcher = { id, settings: sensesOf(c), mask: null, minds: new Map(), at: null, looked: this.now, waits: false, heard: null, told: null };
      this.all.set(id, w);
      this.here = null;
      const saved = this.awaited.get(id);
      if (saved !== undefined) this.recalls(w, saved);
    }
  }

  /** Objects left the game: nobody sees them any more. Who knew of them still does, until they forget. */
  forget(ids: Iterable<string>): void {
    for (const id of ids) {
      this.figures.forget(id);
      this.tall.delete(id);
      this.ease.delete(id);
      const w = this.all.get(id);
      if (w === undefined) continue;
      this.all.delete(id);
      this.here = null;
      if (w.waits) this.turns.splice(this.turns.indexOf(w), 1);
      this.noises = this.noises.filter((n) => n.who !== w);
    }
  }

  /** Objects were switched off or on. */
  activeChanged(): void {
    this.here = null;
  }

  /** A run starts: nobody knows of anybody. */
  startRun(): void {
    this.now = 0;
    for (const w of this.all.values()) this.empties(w);
    this.turns.length = 0;
    this.noises = [];
    this.tall.clear();
    this.ease.clear();
    this.awaited.clear();
    this.figures.next();
    this.here = null;
  }

  private empties(w: Watcher): void {
    w.minds.clear();
    w.at = w.heard = w.told = null;
    w.waits = false;
    w.looked = this.now;
  }

  private present(): readonly Watcher[] {
    if (this.here === null) {
      const off = this.host.inactive();
      this.here = [...this.all.values()].filter((w) => !off.has(w.id)).sort((a, b) => (a.id < b.id ? -1 : 1));
    }
    return this.here;
  }

  // ---- the step ----------------------------------------------------------------------------

  /** The start of a step, before the scripts run: those whose turn it is look about. */
  step(): void {
    this.now += 1;
    this.figures.next();
    if (this.tagged.size > 0) this.tagged.clear();
    if (this.all.size === 0) return;
    threadProfiler.begin(STEP_SPAN.noticing);
    const { host, now } = this;
    this.present().forEach((w, i) => {
      if (w.waits || (now + i) % this.every !== 0 || host.elsewhere(w.id)) return;
      if (now - w.looked < SELDOM * this.every && !this.isNear(w)) return;
      w.waits = true;
      this.turns.push(w);
    });
    const { sight } = host;
    const most = sight.rays + Math.ceil(RAYS / host.hz);
    // Noises first, but never all of it: who hears a battle still looks about.
    this.listen(sight.rays + Math.ceil(RAYS / host.hz / 2));
    let done = 0;
    while (done < this.turns.length && sight.rays < most) {
      const w = this.turns[done++]!;
      w.waits = false;
      if (!host.inactive().has(w.id) && !host.suspended(w.id)) this.looks(w, now);
      w.looked = now;
      w.told = null;
    }
    this.turns.splice(0, done);
    threadProfiler.end(STEP_SPAN.noticing);
  }

  private isNear(w: Watcher): boolean {
    const f = this.figures.of(w.id);
    return f !== null && this.host.nearby.has(f.shape.x, f.shape.z);
  }

  /** Somebody looks about. */
  private looks(w: Watcher, now: number): void {
    const { host, figures } = this;
    const ahead = this.eyesOf(w);
    if (ahead === null) return;
    const views: View[] = [];
    const turn = (this.turn += 1);
    const consider = (figure: Figure): void => {
      const mind = w.minds.get(figure.id);
      if (mind?.turn === turn) return;
      const view = this.inView(w, figure, mind, ahead);
      if (view === null) {
        if (mind !== undefined) out(mind, figure);
        return;
      }
      view.mind.turn = turn;
      views.push(view);
    };
    /** They are where one cannot see them at all. */
    const out = (mind: Mind, figure: Figure | null): void => {
      const dt = (now - mind.looked) / host.hz;
      mind.turn = turn;
      mind.hides();
      mind.looked = now;
      this.misses(w, mind, figure, now, dt);
    };
    if (w.settings.players) for (const f of figures.playersNow()) consider(f);
    const mask = this.maskOf(w);
    if (mask !== 0) for (const f of this.withTags(mask)) consider(f);
    // Those one knows of only because one was told of them, and those who are gone.
    for (const mind of w.minds.values()) {
      if (mind.turn === turn) continue;
      const figure = host.inactive().has(mind.other) ? null : figures.of(mind.other);
      if (figure === null) out(mind, null);
      else consider(figure);
    }
    if (views.length > AT_A_LOOK) views.sort((a, b) => a.mind.looked - b.mind.looked || a.far - b.far);
    views.forEach((v, i) => {
      if (i < AT_A_LOOK) this.looksAt(w, v, now);
    });
  }

  /** Whether somebody is where one may see them (null: they are not). */
  private inView(w: Watcher, figure: Figure, mind: Mind | undefined, ahead: Vec3): View | null {
    const { settings: s } = w;
    if (figure.id === w.id || this.ease.get(figure.id) === 0) return null;
    const { shape } = figure;
    const tall = this.tallOf(figure);
    const keeps = mind?.seen === true ? KEEPS : 1;
    const reach = s.sight * keeps;
    const dx = shape.x - eye.x;
    const dy = shape.low + tall / 2 - eye.y;
    const dz = shape.z - eye.z;
    // Most of a crowd is ruled out here: nothing is made for them.
    const flat = dx * dx + dz * dz;
    const beside = flat <= s.near * s.near && Math.abs(dy) <= s.near + tall / 2;
    const far = Math.sqrt(flat + dy * dy);
    if (!beside && far > reach) return null;
    const along = dx * ahead[0] + dy * ahead[1] + dz * ahead[2];
    const wide = (s.angle * Math.PI) / 360;
    if (!beside && s.angle < 360 && along < far * Math.cos(Math.min(Math.PI, wide * keeps))) return null;
    const off = far === 0 ? 0 : Math.acos(clamp(-1, along / far, 1)) / wide;
    const parentOf = (id: string): string | null | undefined => this.host.parentOf(id);
    if (isUnder(figure.id, w.id, parentOf) || isUnder(w.id, figure.id, parentOf)) return null;
    // Right beside one they are noticed whichever way one looks.
    return { mind: mind ?? this.mindOf(w, figure.id, this.now - this.every), figure, far, off: beside ? null : Math.min(1, off) };
  }

  /** One looks whether anything of somebody shows. */
  private looksAt(w: Watcher, { mind, figure, far, off }: View, now: number): void {
    const { hz, sight } = this.host;
    const { shape } = figure;
    const tall = this.tallOf(figure);
    const from = { ...eye };
    const dt = (now - mind.looked) / hz;
    mind.look(isPoint(shape) ? 1 : SPOTS, (i) => sight.clear(from, spotOf(shape, tall, i, from.x, from.z, spot), w.id, figure.id));
    if (mind.seen) {
      mind.far = far;
      mind.follows(now, hz, shape.x, shape.low, shape.z, tall);
      const p = spotOf(shape, tall, mind.spot, from.x, from.z, spot);
      mind.point.splice(0, 3, p.x - shape.x, p.y - shape.low, p.z - shape.z);
      const seconds = off === null ? 0 : secondsToNotice(w.settings, far, off, mind.share) / (this.ease.get(figure.id) ?? 1);
      if (mind.sees(now, dt, seconds)) this.tells('noticed', w, mind);
    } else if (mind.sure > 0) this.misses(w, mind, figure, now, dt);
    mind.looked = now;
  }

  /** One does not see somebody one knows of. */
  private misses(w: Watcher, mind: Mind, figure: Figure | null, now: number, dt: number): void {
    if (figure !== null && mind.knows(now, this.host.hz)) mind.at.splice(0, 3, figure.shape.x, figure.shape.low, figure.shape.z);
    const becomes = mind.misses(now, this.host.hz, dt, w.settings.remembers);
    if (becomes === null) return;
    if (becomes !== 'lost') w.minds.delete(mind.other);
    if (becomes !== 'gone') this.tells(becomes, w, mind);
  }

  private tells(type: NoticeEventRecord['type'], w: Watcher, mind: Mind): void {
    this.host.tell({ type, entity: w.id, other: mind.other, at: frozen(mind.at), stepIndex: this.host.stepIndex() });
  }

  // ---- eyes and whom they look out for -------------------------------------------------------

  /** Where somebody looks from (into `eye`) and which way (null: it is not in the game). */
  private eyesOf(w: Watcher): Vec3 | null {
    const { host } = this;
    const t = worldTransformOf(w.id, host.curr(), (id) => host.parentOf(id));
    if (t === undefined) return null;
    const body = host.people.of(w.id);
    const shape = body?.shape;
    const height = shape === undefined ? 0 : shape.high - shape.low;
    const tall = this.tall.get(w.id) ?? height;
    const own = w.settings.eyes;
    if (own !== null) {
      // Crouching brings them down with the rest of the body.
      const [x, y, z] = rotate3(t.rotation, [own[0], height > 0 ? (own[1] * tall) / height : own[1], own[2]]);
      eye.x = t.position[0] + x;
      eye.y = t.position[1] + y;
      eye.z = t.position[2] + z;
    } else if (shape !== undefined) {
      eye.x = shape.x + shape.half * shape.ax;
      eye.y = shape.low + EYES * tall;
      eye.z = shape.z + shape.half * shape.az;
    } else {
      eye.x = t.position[0];
      eye.y = t.position[1];
      eye.z = t.position[2];
    }
    const yaw = host.facers()?.facingOf(w.id) ?? null;
    const ahead: Vec3 = yaw === null ? rotate3(t.rotation, [0, 0, 1]) : [Math.sin(yaw), 0, Math.cos(yaw)];
    return w.at === null ? ahead : turnedTo(ahead, [w.at[0] - eye.x, w.at[1] - eye.y, w.at[2] - eye.z]);
  }

  private tallOf(f: Figure): number {
    return this.tall.get(f.id) ?? f.shape.high - f.shape.low;
  }

  private maskOf(w: Watcher): number {
    const { tags } = this.host;
    if (w.mask === null && tags !== null) {
      w.mask = 0;
      for (const name of w.settings.tags) {
        try {
          w.mask = (w.mask | tags.mask(name)) >>> 0;
        } catch {
          if (!this.unknown.has(name)) this.host.warn(`senses: the project has no tag "${name}", so nobody with it is looked out for`);
          this.unknown.add(name);
        }
      }
    }
    return w.mask ?? 0;
  }

  private withTags(mask: number): readonly Figure[] {
    let some = this.tagged.get(mask);
    if (some === undefined) {
      const off = this.host.inactive();
      some = this.host.tags!.query(mask).filter((id) => !off.has(id)).map((id) => this.figures.of(id)).filter((f): f is Figure => f !== null);
      this.tagged.set(mask, some);
    }
    return some;
  }

  /** Whether one looks out for somebody. */
  private minds(w: Watcher, other: string): boolean {
    return w.minds.has(other) || (w.settings.players && this.figures.playersNow().some((p) => p.id === other)) || ((this.host.tags?.of(other) ?? 0) & this.maskOf(w)) !== 0;
  }

  // ---- noises ----------------------------------------------------------------------------------

  /** Everybody who is near enough hears a noise, or will once it is known whether a wall is in between. */
  private makes(noise: Noise): void {
    const { now } = this;
    const parentOf = (id: string): string | null | undefined => this.host.parentOf(id);
    for (const w of this.present()) {
      const reach = noise.reach * w.settings.hearing;
      const f = reach > 0 ? this.figures.of(w.id) : null;
      if (f === null || this.host.suspended(w.id) || this.host.elsewhere(w.id) || (noise.from !== '' && isUnder(noise.from, w.id, parentOf))) continue;
      const far = Math.hypot(noise.at.x - f.shape.x, noise.at.y - f.shape.low, noise.at.z - f.shape.z);
      if (far > reach) continue;
      const key = `${noise.from}\n${noise.name}`;
      if (w.heard?.key === key && now - w.heard.step < AGAIN * this.host.hz) {
        // The next shot of the same gun: heard as the last one was.
        if (w.heard.there) this.hears(w, noise, false);
        continue;
      }
      if (far <= reach * WALLS) this.hearsOf(w, noise, key, true);
      else if (this.noises.length < NOISES) this.noises.push({ noise, who: w });
    }
  }

  /** Whether walls are between a noise and those who may hear it, as far as the rays go. */
  private listen(most: number): void {
    let done = 0;
    const { sight } = this.host;
    while (done < this.noises.length && sight.rays < most) {
      const { noise, who } = this.noises[done++]!;
      if (this.eyesOf(who) !== null) this.hearsOf(who, noise, `${noise.from}\n${noise.name}`, sight.clear({ ...eye }, noise.at, who.id, noise.from === '' ? undefined : noise.from));
    }
    if (done > 0) this.noises.splice(0, done);
  }

  private hearsOf(w: Watcher, noise: Noise, key: string, there: boolean): void {
    w.heard = { key, step: this.now, there };
    if (there) this.hears(w, noise, true);
  }

  private hears(w: Watcher, { at, name, from }: Noise, tells: boolean): void {
    if (from !== '' && this.minds(w, from)) this.mindOf(w, from).learns(this.now, 'hearing', at.x, at.y, at.z, HEARD);
    w.told = null;
    if (tells) this.host.tell({ type: 'heard', entity: w.id, other: from, at: frozen([at.x, at.y, at.z]), name, stepIndex: this.host.stepIndex() });
  }

  private mindOf(w: Watcher, other: string, since = this.now): Mind {
    let mind = w.minds.get(other);
    if (mind === undefined) {
      mind = new Mind(other, since);
      w.minds.set(other, mind);
    }
    return mind;
  }

  // ---- what scripts ask ----------------------------------------------------------------------

  private control(): BehaviorSenses {
    const { host } = this;
    const of = (id: unknown): Watcher | null => (typeof id === 'string' ? (this.all.get(id) ?? null) : null);
    const there = (id: unknown): id is string => typeof id === 'string' && host.curr().has(id);
    /** A number of an object, or its own again. */
    const says = (what: Map<string, number>, id: unknown, value: unknown, most: number, own: number | null): boolean => {
      if (!there(id) || (value !== own && !(typeof value === 'number' && value >= 0 && value <= most))) return false;
      if (value === own) what.delete(id);
      else what.set(id, value as number);
      return true;
    };
    return Object.freeze({
      best: (id: string) => {
        const w = of(id);
        const first = w === null ? undefined : this.inOrder(w)[0];
        return first === undefined ? null : this.told(first);
      },
      of: (id: string, other: string) => {
        const mind = of(id)?.minds.get(other);
        return mind === undefined || mind.sure === 0 ? null : this.told(mind);
      },
      all: (id: string) => {
        const w = of(id);
        return w === null ? NOBODY : Object.freeze(this.inOrder(w).map((m) => this.told(m)));
      },
      noise: (at: Vec3, reach: number, name = '', from = '') => {
        if (!finiteVec(at, 3) || !finiteVec([reach], 1) || reach <= 0 || typeof name !== 'string' || name.length > NAME_MAX || typeof from !== 'string') return false;
        this.makes({ at: { x: at[0]!, y: at[1]!, z: at[2]! }, reach, name, from });
        return true;
      },
      tell: (id: string, other: string, at?: Vec3 | null, sure = 1) => {
        const w = of(id);
        if (w === null || !there(other) || other === id || (at != null && !finiteVec(at, 3)) || !(typeof sure === 'number' && sure > 0 && sure <= 1)) return false;
        const s = this.figures.of(other)?.shape;
        const p = at ?? (s === undefined ? null : [s.x, s.low, s.z]);
        if (p === null) return false;
        this.mindOf(w, other).learns(this.now, 'told', p[0]!, p[1]!, p[2]!, sure);
        w.told = null;
        return true;
      },
      forget: (id: string, other?: string) => {
        const w = of(id);
        if (w === null) return false;
        if (other === undefined) w.minds.clear();
        else w.minds.delete(other);
        w.told = null;
        return true;
      },
      look: (id: string, at?: Vec3 | null) => {
        const w = of(id);
        if (w === null || (at != null && !finiteVec(at, 3))) return false;
        w.at = at == null ? null : [at[0]!, at[1]!, at[2]!];
        return true;
      },
      crouch: (id: string, height?: number | null) => says(this.tall, id, height ?? null, HEIGHT_MAX, null),
      visible: (id: string, ease: number) => says(this.ease, id, ease, EASE_MAX, 1),
    });
  }

  /** Whom one has on one's mind, most first. */
  private inOrder(w: Watcher): Mind[] {
    const rank = (m: Mind): number => (!m.noticed ? 2 : m.seen ? 0 : 1);
    return known(w).sort((a, b) => {
      const r = rank(a);
      if (r !== rank(b)) return r - rank(b);
      const by = r === 0 ? a.far - b.far : r === 1 ? b.news - a.news : b.sure - a.sure;
      return by || (a.other < b.other ? -1 : 1);
    });
  }

  /** What one knows of somebody, as they are now if one sees them. */
  private told(m: Mind): SensedOther {
    const f = m.seen ? this.figures.of(m.other) : null;
    const at = f === null ? m.at : ([f.shape.x, f.shape.low, f.shape.z] as const);
    return Object.freeze({
      other: m.other, seen: m.seen, sure: m.sure, at: frozen(at), height: m.height, point: frozen(m.point.map((n, k) => n + at[k]!)),
      velocity: frozen(m.velocity), since: this.since(m), by: m.by, share: m.share,
    });
  }

  /** s: how long ago the last news of somebody is. */
  private since(m: Mind): number {
    return m.seen ? 0 : (this.now - m.news) / this.host.hz;
  }

  // ---- an online game --------------------------------------------------------------------------

  has(id: string): boolean {
    return this.all.has(id);
  }

  /**
   * What one tells of those it knows of, most on its mind first, and a mark that is another one when it changed: the
   * players and whom it thinks of first. Of a crowd it knows, that is all anybody else asks about.
   */
  knows(id: string): { readonly mark: string; readonly what: readonly SensedTold[] } {
    const w = this.all.get(id);
    if (w === undefined || w.minds.size === 0) return NOTHING_TOLD;
    if (w.told === null) {
      const what = this.inOrder(w)
        .filter((m, i) => i === 0 || this.figures.playersNow().some((p) => p.id === m.other))
        .map((m): SensedTold => ({ ...this.saves(m), sure: Math.max(0.05, Math.floor(m.sure * 10) / 10), seen: m.seen }));
      // Whom it sees everybody else sees as well, where they are now.
      w.told = { mark: what.map((s) => [s.other, s.seen, s.sure, s.by, ...(s.seen ? [] : s.at)].join()).join(';'), what };
    }
    return w.told;
  }

  /** The machine that decides one says what it knows. */
  follow(id: string, told: readonly SensedTold[]): void {
    const w = this.all.get(id);
    if (w === undefined) return;
    w.minds.clear();
    w.told = null;
    this.recalls(w, told);
    told.forEach((s, i) => {
      const mind = w.minds.get(s.other)!;
      mind.shown(s.seen);
      // They stay in the order they were told in.
      mind.far = i;
    });
  }

  /** How tall an object is just now (null: as its body) and how easy to notice, where a script said so. */
  seenAs(id: string): SeenAs {
    return [this.tall.get(id) ?? null, this.ease.get(id) ?? 1];
  }

  followSeenAs(id: string, [tall, ease]: SeenAs): void {
    this.api.crouch(id, tall);
    this.api.visible(id, ease);
  }

  // ---- saves -----------------------------------------------------------------------------------

  /** Whom everybody knows of, and how tall and how easy to notice somebody is (null: nothing to keep). */
  saveState(): SensesSave | null {
    const minds = new Map(this.awaited);
    for (const w of this.all.values()) {
      const some = known(w).map((m) => this.saves(m));
      if (some.length > 0) minds.set(w.id, some);
    }
    const out: SensesSave = { ...(minds.size > 0 ? { minds: inOrderOfIds(minds) } : {}), ...(this.tall.size > 0 ? { tall: inOrderOfIds(this.tall) } : {}), ...(this.ease.size > 0 ? { ease: inOrderOfIds(this.ease) } : {}) };
    return Object.keys(out).length > 0 ? out : null;
  }

  /** Everybody knows what they knew when it was saved (checked with `sensesSaveProblem`). */
  restoreState(saved: SensesSave | undefined): void {
    for (const w of this.all.values()) this.empties(w);
    this.turns.length = 0;
    this.noises = [];
    this.awaited = new Map(Object.entries(saved?.minds ?? {}));
    for (const [to, from] of [[this.tall, saved?.tall], [this.ease, saved?.ease]] as const) {
      to.clear();
      for (const [id, n] of Object.entries(from ?? {})) to.set(id, n);
    }
    for (const w of this.all.values()) {
      const some = this.awaited.get(w.id);
      if (some !== undefined) this.recalls(w, some);
    }
  }

  private saves(m: Mind): SavedSensed {
    return { other: m.other, sure: m.sure, at: [...m.at], height: m.height, since: this.since(m), by: m.by };
  }

  private recalls(w: Watcher, saved: readonly SavedSensed[]): void {
    this.awaited.delete(w.id);
    for (const s of saved) {
      const mind = this.mindOf(w, s.other);
      mind.learns(this.now, 'told', s.at[0]!, s.at[1]!, s.at[2]!, s.sure);
      mind.by = s.by;
      mind.news -= Math.round(s.since * this.host.hz);
      mind.height = s.height;
      mind.point[1] = CHEST * s.height;
    }
  }
}

const NOBODY: readonly SensedOther[] = Object.freeze([]);
const NOTHING_TOLD = Object.freeze({ mark: '', what: Object.freeze([]) });
/** Those one knows of: of whoever is only in front of one behind something, nothing has shown yet. */
const known = (w: Watcher): Mind[] => [...w.minds.values()].filter((m) => m.sure > 0);
const clamp = (min: number, v: number, max: number): number => Math.max(min, Math.min(max, v));
const frozen = (v: ArrayLike<number>): Vec3 => Object.freeze([v[0]!, v[1]!, v[2]!] as const);
const inOrderOfIds = <T>(m: ReadonlyMap<string, T>): Record<string, T> => Object.fromEntries([...m].sort(([a], [b]) => (a < b ? -1 : 1)));

/** The way (unit) one looks who faces `ahead` (unit) and turns their head toward `to`. */
function turnedTo(ahead: Vec3, to: Vec3): Vec3 {
  const far = Math.hypot(...to);
  if (far === 0) return ahead;
  const way = to.map((n) => n / far) as unknown as Vec3;
  const straight = way[0] * ahead[0] + way[1] * ahead[1] + way[2] * ahead[2];
  if (straight >= Math.cos(NECK)) return way;
  // As far round toward it as the neck goes.
  const aside = way.map((n, k) => n - straight * ahead[k]!) as unknown as Vec3;
  const long = Math.hypot(...aside);
  if (long < 1e-9) return ahead;
  return ahead.map((n, k) => n * Math.cos(NECK) + (aside[k]! / long) * Math.sin(NECK)) as unknown as Vec3;
}

/** Why a save's senses cannot be read (null: they can). */
export function sensesSaveProblem(v: unknown): string | null {
  if (!isPlainObject(v)) return 'the senses of a save are { minds?, tall?, ease? }';
  const { minds, tall, ease } = v;
  for (const [name, of] of [['tall', tall], ['ease', ease]] as const) {
    if (of !== undefined && !(isPlainObject(of) && Object.values(of).every((n) => finiteVec([n], 1) && (n as number) >= 0))) return `the senses of a save: ${name} maps objects to numbers from 0 on`;
  }
  if (minds === undefined) return null;
  if (!isPlainObject(minds)) return 'the senses of a save: minds maps objects to whom they know of';
  for (const [id, some] of Object.entries(minds)) {
    if (!Array.isArray(some) || !some.every(isSaved)) return `whom "${id.slice(0, 64)}" knows of is a list of { other, sure (0-1), at: [x, y, z], height, since, by: sight | hearing | told }`;
  }
  return null;
}

export const isSensedTold = (v: unknown): boolean => Array.isArray(v) && v.every((s) => isSaved(s) && typeof (s as { seen?: unknown }).seen === 'boolean');

function isSaved(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  const { other, sure, at, height, since, by } = v;
  return typeof other === 'string' && finiteVec([sure, since, height], 3) && (sure as number) > 0 && (sure as number) <= 1 && (since as number) >= 0 && (height as number) >= 0 && finiteVec(at, 3) && (by === 'sight' || by === 'hearing' || by === 'told');
}
