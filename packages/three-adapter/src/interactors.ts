/**
 * The objects that press into the interaction field, gathered each frame
 * into its stamps (`interaction-field.ts`).
 *
 * Every object with an `interactor` component presses, however many there
 * are, and so does each of the view's subjects (the camera's target, or the
 * subjects a script names: see-through's list, whether see-through is on or
 * not; every picture's of a split screen) with the defaults when it has no
 * component. An object's stamp is its
 * body's footprint (a controller's capsule, else the bounds of what it
 * draws: `subjectExtent`) grown to its radius, swept from where it stood a
 * frame ago to where it stands now; its strength eases in over its recovery
 * time when it starts pressing, so nothing springs. One that stops pressing
 * leaves the field to stand up again over its recovery time; one that jumped
 * (a teleport) starts again where it lands, leaving no streak. One away from
 * every field presses into none: a crowd across the map costs neither its
 * measuring nor its stamps, which each texel of a field asks one by one.
 *
 * Particles that keep away from characters (an effect's Flee characters block)
 * read the same objects (`movers`), wherever they are, as they stood when the
 * last frame was drawn.
 *
 * On WebGL 2 (no compute, no field) the view's subjects alone bend the
 * foliage through the analytic push it drew before the field
 * (`subject-bend.ts`); objects that only carry the component do not.
 */
import * as THREE from 'three';
import type { EffectMover } from '@thirdlight/effects';
import { interactorOf, type InteractorOverride } from '@thirdlight/project-model';

import { INTERACTION_CELL_M, INTERACTION_TEXELS, STAMP_FLOATS, type InteractionField, type InteractionStamps } from './interaction-field';
import type { PerGroup } from './picture-groups';
import { subjectExtent, viewSubjects, type SeeThroughEntities, type SubjectExtent, type ViewTargets } from './see-through';
import { SubjectBendView } from './subject-bend';

/** An object that moved further than this in one frame jumped (a teleport): its sweep starts again where it is. */
export const INTERACTOR_JUMP_M = 8;

/** Where the view finds what presses. */
export interface InteractorDeps extends SeeThroughEntities, ViewTargets {
  components(id: string): unknown;
  /** The subjects named for the view (see-through's list: a host's or a script's; null: whom it is about, pressing with the defaults). */
  named(): readonly string[] | null;
  /** Whom the further pictures of the scene are about (absent: there is one picture). */
  beside?(): readonly string[];
  /** Every object with an `interactor` component now. */
  interactors(): Iterable<string>;
  /** The values a running game's scripts wrote over an object's component (undefined: none). */
  written?(id: string): InteractorOverride | undefined;
  /** The field still changes: a host drawing on demand draws again. */
  onChange?(): void;
}

/** How far to each side of its middle a field reaches (m; it stands on whole cells). */
const FIELD_HALF_M = (INTERACTION_TEXELS * INTERACTION_CELL_M) / 2 + INTERACTION_CELL_M;

interface Pressing {
  ease: number;
  x: number;
  z: number;
  /** How hard it pressed a frame ago. */
  strength: number;
  /** The frame it was last gathered in. */
  frame: number;
  /** Whether it was away from every field then: not measured, no stamp. */
  away: boolean;
  /** How far from its own place what it presses reached when it was last measured (m, along x or z; NaN: never), and its values then. */
  reach: number;
  radius: number;
  recovery: number;
  readonly ext: SubjectExtent;
}

/** The renderer the field runs its pass with. */
type FieldRenderer = Parameters<InteractionField['update']>[0];

const _m = new THREE.Matrix4();

/** One view's pressing objects: gathered, eased and stamped each frame. */
export class InteractorView {
  private readonly pressing = new Map<string, Pressing>();
  private packed = new Float32Array(16 * STAMP_FLOATS);
  private count = 0;
  private longest = 0;
  private frame = 0;
  private at: number | null = null;
  /** The middle of each field now. */
  private readonly middles: THREE.Vector3[] = [];
  /** Those away from every field, counted in this frame; the one of them measured in it all the same. */
  private away = 0;
  private turn = 0;
  /** What `movers` hands out, and the frame it was put together after. */
  private bodies: EffectMover[] = [];
  private bodiesAt = -1;
  /** WebGL 2's subjects (updated only there). */
  private readonly subjectBend: SubjectBendView;
  /** A GPU measurement hides the field: its pass is not run (foliage reads the field as it last was). */
  gpuHidden = false;

  constructor(
    readonly deps: InteractorDeps,
    /** The field round each group of pictures near each other (null: nothing reads one). */
    private readonly fields: PerGroup<InteractionField> | null,
  ) {
    this.subjectBend = new SubjectBendView(deps, fields?.first.subjects ?? null);
  }

  /** Whom the pictures are about now: those named for the first, else its own, and the further ones'. */
  subjects(): readonly string[] {
    return [...viewSubjects(this.deps, this.deps.named()), ...(this.deps.beside?.() ?? [])];
  }

  /** The objects pressing now, with their ease (diagnostics; on WebGL 2 the subjects bent round). */
  objects(): { id: string; ease: number }[] {
    return [...[...this.pressing.entries()].map(([id, p]) => ({ id, ease: p.ease })), ...this.subjectBend.subjects()];
  }

  /** Whether the field's pass runs (WebGPU, something read it). */
  fieldLive(): boolean {
    return this.fields?.first.isLive() === true;
  }

  /** This frame's stamps (after `update`). */
  stamps(): InteractionStamps {
    return { packed: this.packed, count: this.count, longestRecovery: this.longest };
  }

  /**
   * What presses now, as particles that keep away from it see it: the middle of each body, and how far it reaches from
   * there. (Those away from the fields are measured for it, once a frame at most.)
   */
  movers(): readonly EffectMover[] {
    if (this.bodiesAt === this.frame) return this.bodies;
    this.bodiesAt = this.frame;
    this.bodies = [];
    for (const [id, p] of this.pressing) {
      if (p.away && (!this.deps.matrix(id, _m) || (p.strength = this.measure(id, p) * p.ease) <= 0)) continue;
      const { centre, feet, height } = p.ext;
      if (p.strength > 0) this.bodies.push({ position: [centre.x, feet + height / 2, centre.z], radius: Math.max(p.radius, height / 2) });
    }
    return this.bodies;
  }

  /** Before the frame's draws (world matrices current; its pictures seen by `cameras`): gather the stamps and run the fields' passes. */
  update(renderer: FieldRenderer, cameras: readonly THREE.Camera[], now: number = performance.now()): void {
    const dt = this.at === null ? 0 : Math.min(0.1, Math.max(0, (now - this.at) / 1000));
    this.at = now;
    if (renderer.backend?.isWebGLBackend === true) {
      this.subjectBend.update(cameras[0]!, now);
      return;
    }
    const { fields, middles } = this;
    if (fields === null || this.gpuHidden) return this.gather(dt);
    fields.follow(cameras, fields.first.window.side / 2, 0, (field, from) => field.startFrom(renderer, from));
    middles.length = 0;
    fields.each((_field, { middle }) => void middles.push(middle));
    this.gather(dt, middles);
    let changing = false;
    fields.each((field, { middle }) => {
      if (field.update(renderer, this.stamps(), [middle.x, middle.y, middle.z], now / 1000, dt)) changing = true;
    });
    if (changing) this.deps.onChange?.();
  }

  /** The stamp of every object that presses into one of the fields round `middles` into `packed` (null: of every one, wherever it is). */
  gather(dt: number, middles: readonly THREE.Vector3[] | null = null): void {
    this.frame += 1;
    this.count = 0;
    this.longest = 0;
    this.turn = this.away === 0 ? 0 : this.frame % this.away;
    this.away = 0;
    const seen = new Set<string>();
    for (const id of this.subjects()) this.stamp(id, dt, seen, middles);
    for (const id of this.deps.interactors()) this.stamp(id, dt, seen, middles);
    // One that stopped pressing leaves its press to the field; it eases in again if it comes back.
    for (const [id, p] of this.pressing) if (p.frame !== this.frame) this.pressing.delete(id);
  }

  /** Whether what stands at `_m` presses into none of the fields round `middles`, by how far it reached when last measured. */
  private isAway(p: Pressing, middles: readonly THREE.Vector3[]): boolean {
    const far = FIELD_HALF_M + p.reach;
    const { elements: e } = _m;
    for (const m of middles) if (!(Math.abs(e[12]! - m.x) > far || Math.abs(e[14]! - m.z) > far)) return false;
    return true;
  }

  /** One of those away from the fields is measured in each frame all the same, in turns: a body may have grown. */
  private isItsTurn(): boolean {
    this.away += 1;
    return this.away - 1 === this.turn;
  }

  /** Its extent, how far it presses and for how long, as it stands at `_m`; returns its strength. */
  private measure(id: string, p: Pressing): number {
    const comps = this.deps.components(id);
    subjectExtent(_m, this.deps.drawn(id), comps, p.ext);
    const authored = (comps as { interactor?: object } | undefined)?.interactor;
    const written = this.deps.written?.(id);
    const v = interactorOf(written === undefined ? authored : { ...authored, ...written }, p.ext.radius);
    p.radius = v.radius;
    p.recovery = v.recovery;
    p.reach = Math.max(Math.abs(p.ext.centre.x - _m.elements[12]!), Math.abs(p.ext.centre.z - _m.elements[14]!)) + v.radius;
    return v.strength;
  }

  private stamp(id: string, dt: number, seen: Set<string>, middles: readonly THREE.Vector3[] | null): void {
    if (seen.has(id) || !this.deps.matrix(id, _m)) return;
    seen.add(id);
    let p = this.pressing.get(id);
    if (p === undefined) {
      p = { ease: 0, x: NaN, z: NaN, strength: 0, frame: 0, away: false, reach: NaN, radius: 0, recovery: 0, ext: { centre: new THREE.Vector3(), feet: 0, height: 0, radius: 0 } };
      this.pressing.set(id, p);
    }
    p.frame = this.frame;
    p.away = middles !== null && this.isAway(p, middles);
    let most = 0;
    if (!p.away || this.isItsTurn()) {
      most = this.measure(id, p);
      p.away = middles !== null && this.isAway(p, middles);
    }
    p.ease = p.recovery > 0 ? Math.min(1, p.ease + dt / p.recovery) : 1;
    if (p.away) {
      // Where it comes near a field it presses at once as hard as it would have here, and swept over nothing on its way.
      p.x = p.z = NaN;
      return;
    }
    const x = p.ext.centre.x;
    const z = p.ext.centre.z;
    const jumped = Number.isNaN(p.x) || Math.hypot(x - p.x, z - p.z) > INTERACTOR_JUMP_M;
    const fromX = jumped ? x : p.x;
    const fromZ = jumped ? z : p.z;
    const vx = jumped || dt <= 0 ? 0 : (x - p.x) / dt;
    const vz = jumped || dt <= 0 ? 0 : (z - p.z) / dt;
    p.x = x;
    p.z = z;
    const strength = most * p.ease;
    // Where it lands after a jump it pressed nothing before.
    const before = jumped ? 0 : p.strength;
    p.strength = strength;
    if (strength <= 0) return;
    if ((this.count + 1) * STAMP_FLOATS > this.packed.length) {
      const grown = new Float32Array(this.packed.length * 2);
      grown.set(this.packed);
      this.packed = grown;
    }
    const at = this.count * STAMP_FLOATS;
    const rate = p.recovery > 0 ? 1 / p.recovery : 1e4;
    this.packed.set([fromX, fromZ, x, z, p.ext.feet, p.ext.feet + p.ext.height, p.radius, strength, vx, vz, rate, before], at);
    this.count += 1;
    this.longest = Math.max(this.longest, p.recovery);
  }
}
