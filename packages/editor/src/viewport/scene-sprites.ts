/**
 * The sprites of the Scene view, played by the game's own animators and
 * sprites with nothing else of a game round them (no script, no player).
 *
 * - At rest each shows what a game shows first: what its component says, or
 *   the entry state of its animator.
 * - Playing (the Gizmos menu), they go on in real time.
 * - While a timeline is looked at, the figures it moves or cues are those of
 *   its playhead. It is stepped from its start to there as a game steps it,
 *   so what plays, the step it shows and the side it is seen from are Play's.
 *   A later time goes on from there, an earlier one starts over.
 *
 * Pure: the clock is handed in.
 */
import type { EntityV3, SpriteComponent, SpriteSheet, TimelineAsset } from '@thirdlight/project-model';
import { spriteTimings } from '@thirdlight/project-model/sprite-sheet-edit';
import { cueAnimator, evaluateTimelineAt, previewFrameSeconds, timelineBindings, type AnimatorControllerLike, type AnimatorSystem, type SpritePicture, type TimelinePreview } from '@thirdlight/runtime';
import { mat4, type Mat4 } from '@thirdlight/shared';

import { createFigures, FIGURE_HZ } from './figures';

const UNTURNED: [number, number, number, number] = [0, 0, 0, 1];
const UNSCALED: [number, number, number] = [1, 1, 1];

/** An object of the scenes, as the view draws it. */
export interface SceneObject {
  readonly id: string;
  readonly parentId?: string;
  readonly components: Readonly<Record<string, unknown>>;
}

/** What the sprites read of the view's scenes. */
export interface SceneSpritesHost {
  /** A sheet as last edited (undefined: there is none of that name, or it is being read). */
  sheet(sheetId: string): SpriteSheet | undefined;
  /** Switched-off objects: their sprites hold their picture. */
  hidden(): ReadonlySet<string>;
  object(id: string): SceneObject | undefined;
  /** Where an object is drawn (false: it is not in the view). */
  worldMatrix(id: string, out: Mat4): boolean;
}

interface Cue {
  readonly step: number;
  run(): void;
}

/** The figures a timeline moves or cues, stepped through it from its start. */
class TimelineFigures {
  private readonly figures: AnimatorSystem;
  /** What its keys have the figures play, in the order a game takes them, and how many were taken. */
  private readonly cues: readonly Cue[];
  private taken = 0;
  /** The step it goes through next. */
  private at = 0;
  /** The object whose track moves each figure: its own, or one it hangs under. */
  private readonly movedBy = new Map<string, string>();
  /** The tracks that move something, and where they have it at a step. */
  private readonly moves: TimelineAsset;
  private placed: { readonly step: number; readonly transforms: TimelinePreview['transforms'] } | null = null;
  private readonly parent = mat4();

  constructor(
    readonly timeline: TimelineAsset,
    all: Iterable<SceneObject>,
    controllers: readonly AnimatorControllerLike[],
    sheets: readonly SpriteSheet[],
    private readonly host: SceneSpritesHost,
  ) {
    const bindings = timelineBindings(timeline);
    const tracks = timeline.tracks.filter((t) => t.muted !== true && t.keys.length > 0);
    const moving = tracks.filter((t) => t.type === 'transform' || t.type === 'character');
    const cueing = tracks.filter((t) => t.type === 'sprite' || t.type === 'animator');
    const boundOf = (list: typeof tracks): Set<string> => new Set(list.flatMap((t) => bindings.get(t.target ?? '') ?? []));
    const moved = boundOf(moving);
    const cued = boundOf(cueing);
    this.moves = { ...timeline, tracks: moving };
    const characters = [...moved].filter((id) => host.object(id)?.components['controller'] !== undefined);
    this.figures = createFigures(controllers, sheets, {
      inactive: () => host.hidden(),
      characterIds: () => characters,
      transformOf: (id) => {
        const position = this.poseOf(id)?.position;
        return position === undefined ? undefined : { position, rotation: UNTURNED, scale: UNSCALED };
      },
      worldMatrix: (id, out) => this.wayOf(id, out),
    });
    for (const o of all) {
      const chain = this.chainTo(moved, o);
      if (chain === null && !cued.has(o.id)) continue;
      if (chain !== null) this.movedBy.set(o.id, chain.at(-1)!.id);
      // What it hangs under counts for whose steps it takes, and is itself no figure of this one.
      const above = (chain ?? []).filter((x) => x !== o).map(({ id, parentId }) => ({ id, ...(parentId !== undefined ? { parentId } : {}), components: {} }));
      this.figures.add([...above, o] as unknown as EntityV3[]);
    }
    const { sprites } = this.figures;
    const cues: Cue[] = [];
    for (const t of cueing) {
      const id = bindings.get(t.target ?? '');
      if (id === undefined) continue;
      for (const k of t.keys) {
        const run = (): void => {
          const animator = this.figures.machine(id);
          if (t.type === 'sprite') sprites.timelinePort.cue(id, k);
          else if (animator !== undefined) cueAnimator(animator, k);
        };
        cues.push({ step: Math.round(k.time * FIGURE_HZ), run });
      }
    }
    this.cues = cues.sort((a, b) => a.step - b.step);
  }

  get pictures(): ReadonlyMap<string, SpritePicture> {
    return this.figures.sprites.pictures;
  }

  /** It has been through more of the timeline than step `step`. */
  isPast(step: number): boolean {
    return this.at > step + 1;
  }

  /** Through step `step` of the timeline: in each the keys first, then the figures. */
  goTo(step: number): void {
    for (; this.at <= step; this.at += 1) {
      for (; this.taken < this.cues.length && this.cues[this.taken]!.step <= this.at; this.taken += 1) this.cues[this.taken]!.run();
      this.figures.step();
    }
  }

  /** From an object up to the first that is one of `ids` (null: none is). */
  private chainTo(ids: ReadonlySet<string>, from: SceneObject): SceneObject[] | null {
    const chain: SceneObject[] = [];
    for (let o: SceneObject | undefined = from; o !== undefined && !chain.includes(o); o = o.parentId === undefined ? undefined : this.host.object(o.parentId)) {
      chain.push(o);
      if (ids.has(o.id)) return chain;
    }
    return null;
  }

  private poseOf(id: string): { readonly position?: [number, number, number] } | undefined {
    if (this.placed?.step !== this.at) this.placed = { step: this.at, transforms: evaluateTimelineAt(this.moves, this.at / FIGURE_HZ).transforms };
    return this.placed.transforms.get(id);
  }

  /** Where a figure goes, for the way it faces: as the object does whose track moves it. */
  private wayOf(id: string, out: Mat4): boolean {
    const by = this.movedBy.get(id);
    const p = by === undefined ? undefined : this.poseOf(by)?.position;
    if (p === undefined) return false;
    const above = this.host.object(by!)?.parentId;
    const m = this.parent;
    const inWorld = above !== undefined && this.host.worldMatrix(above, m);
    for (let i = 0; i < 3; i += 1) out[12 + i] = inWorld ? m[i]! * p[0] + m[4 + i]! * p[1] + m[8 + i]! * p[2] + m[12 + i]! : p[i]!;
    return true;
  }
}

export class SceneSprites {
  /** The objects whose sprite has its sheet here, and what decides how each plays. */
  private readonly shown = new Map<string, { readonly object: SceneObject; readonly plays: string }>();
  private readonly sheets = new Map<string, SpriteSheet>();
  private controllers: readonly AnimatorControllerLike[] = [];
  private figures: AnimatorSystem;
  private playing = false;
  /** When the last frame was, while they play (null: they are about to), and the part of a step that is due since. */
  private last: number | null = null;
  private due = 0;
  /** The timeline that is looked at, and its playhead in steps. */
  private looked: { readonly timeline: TimelineAsset; readonly step: number } | null = null;
  private cast: TimelineFigures | null = null;

  constructor(private readonly host: SceneSpritesHost) {
    this.figures = this.start();
  }

  /** An object as it is from now on. */
  put(object: SceneObject): void {
    const { sprite, animator } = object.components as { sprite?: SpriteComponent; animator?: unknown };
    const sheet = sprite === undefined ? undefined : this.host.sheet(sprite.sheet);
    if (sprite === undefined || sheet === undefined) return this.drop(object.id);
    if (this.sheets.get(sheet.sheetId) !== sheet) {
      this.sheets.set(sheet.sheetId, sheet);
      this.figures.sprites.setSheet(spriteTimings([sheet])[0]!);
    }
    const { animation, frame, speed, direction, randomStart } = sprite;
    const plays = JSON.stringify([sheet.sheetId, animation, frame, speed, direction, randomStart, animator]);
    const before = this.shown.get(object.id);
    this.shown.set(object.id, { object, plays });
    this.cast = null;
    // Another colour is no reason to start over.
    if (before?.plays === plays) return;
    this.figures.remove(new Set([object.id]));
    this.figures.add([object as unknown as EntityV3]);
  }

  /** An object is not in the scenes any more. */
  drop(id: string): void {
    if (!this.shown.delete(id)) return;
    this.figures.remove(new Set([id]));
    this.cast = null;
  }

  /** Whether they play, and the project's animators. */
  set(playing: boolean, controllers: readonly AnimatorControllerLike[]): void {
    const over = controllers !== this.controllers || playing !== this.playing;
    this.playing = playing;
    this.controllers = controllers;
    if (over) this.figures = this.start();
  }

  /** Before a frame: the steps that are due by `now` (ms). True: something plays, so another frame is wanted. */
  step(now: number): boolean {
    if (!this.playing || this.shown.size === 0) return false;
    if (this.last !== null) this.due += previewFrameSeconds(now, this.last) * FIGURE_HZ;
    this.last = now;
    for (; this.due >= 1; this.due -= 1) this.figures.step();
    return true;
  }

  /** The figures of a timeline are those of `time` (s) of it from now on (null: no timeline is looked at). */
  look(timeline: TimelineAsset | null, time = 0): void {
    this.looked = timeline === null ? null : { timeline, step: Math.round(Math.min(Math.max(0, time), timeline.duration) * FIGURE_HZ) };
    if (timeline === null) this.cast = null;
  }

  /** What every sprite shows now. */
  pictures(): ReadonlyMap<string, SpritePicture> {
    const { pictures } = this.figures.sprites;
    if (this.looked === null) return pictures;
    const { timeline, step } = this.looked;
    if (this.cast === null || this.cast.timeline !== timeline || this.cast.isPast(step)) this.cast = new TimelineFigures(timeline, [...this.shown.values()].map((s) => s.object), this.controllers, [...this.sheets.values()], this.host);
    this.cast.goTo(step);
    return new Map([...pictures, ...this.cast.pictures]);
  }

  /** Every figure as a game starts it. */
  private start(): AnimatorSystem {
    const figures = createFigures(this.controllers, [...this.sheets.values()], { inactive: () => this.host.hidden() });
    figures.add([...this.shown.values()].map((s) => s.object as unknown as EntityV3));
    this.cast = null;
    this.last = null;
    this.due = 0;
    return figures;
  }
}
