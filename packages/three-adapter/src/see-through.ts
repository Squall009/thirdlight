/**
 * See-through on the renderer (the settings and their defaults are
 * project-model `see-through.ts`): what stands between the view's camera and
 * a subject thins to the shared dither (`dither-fade.ts`) in a soft circle
 * round the subject.
 *
 * The mask joins every lit or unlit node material's fragment stage where
 * three builds it (`setupDiffuseColor`, beside the material's own mask), for
 * the renderers a view armed: a view arms its renderer by putting itself in
 * `renderer.contextNode` (three merges that context into every build, and
 * its version is part of every draw's program key, so arming builds each
 * program again once, as a fog change would). That reaches every material
 * kind (standard, trim, layered surface, graph, terrain, skinned, instanced,
 * decals, classic materials three converts itself) with no copy mesh, no
 * extra draw and one program per material as before. An unarmed renderer
 * builds exactly what it built without see-through. The shadow pass draws
 * with its own material, which never takes the mask: a faded wall casts its
 * whole shadow. So do colourless draws (depth-only stand-ins) and draws over
 * everything (no depth test): they hide nothing.
 *
 * Only true occluders fade (`see-through-occluders.ts`): per subject, the
 * CPU finds what stands in the volume from the camera to its body (again only
 * when the camera or the subject moved): placed
 * models by their bounds (a merged or instanced draw by its members'). Each
 * occluder eases in and out over the fade time. A pixel fades for a subject
 * when its draw is an occluder as a whole, or its point (moved a quarter cell
 * against its face's normal) is inside one of the subject's boxes; when it is
 * inside the subject's circle; above half its height; nearer the camera
 * along its own view ray than the body (the closest point of the ray to the
 * body's axis) by the depth margin; and no farther past the subject across
 * the ground (along the eye's ground direction) than the body's radius. So a
 * wall or a prop behind or beside the subject never fades, under any camera
 * pitch. A voxel world's cells are chosen per cell as standing between the
 * eye and the body, every layer of them, and take no depth margin.
 *
 * Per picture (render-group uniforms written once per render, for the camera
 * of the picture drawn; any other camera — a bake, a thumbnail — sees no
 * subject): a fixed array of subjects (`SEE_THROUGH_SUBJECTS`), each its
 * circle's centre and radii in view space at its depth, the plane half its
 * height above its feet, its axis, the depth margin and its fade; and each
 * subject's boxes (`SEE_THROUGH_OCCLUDERS`, merged when more are found, never
 * dropped). A split screen has a picture for each player at the machine
 * (`see-through-picture.ts` is one picture's part of all this): the programs
 * and the texture of the worlds' cells are one for them all, and what is
 * written for a render is its own picture's.
 *
 * Per drawn object (uniforms written per draw, like light layers): as bits,
 * the subjects it is an occluder of as a whole and the boxes its bounds
 * reach, and its own fade as each subject's occluder. An object with
 * `seeThrough: false` has none (no program of its own); a draw with no bit
 * skips the mask. A subject and everything under it in the entity hierarchy
 * (its model, a held item) drop their own subject's bits, so a subject never
 * fades itself, yet still fades for another subject it stands in front of. A
 * subject is an entity, drawn or not: a controller root whose model is a
 * child entity is sized by its capsule, else by what its descendants draw.
 *
 * A host that may turn see-through on in the middle of a run (a game whose
 * project setting is on: its scripts can turn it off and on) arms ahead
 * (`prebuild`): the programs are built with the mask before the first
 * present and skip it while nothing fades (one branch on a per-draw
 * uniform), so the switch rebuilds nothing. A project with the setting off
 * builds without it and pays nothing.
 *
 * Voxel worlds (`SeeThroughRooms`): the view sends where each subject stands,
 * the eye and the circle's size, and the world answers the cells between them
 * (`@thirdlight/voxel` see-through-cells.ts, read from its open regions: the
 * cells hiding the body and the faces run on from them inside the circle) and,
 * in cut-away (a camera's occlusion `cutAway`, or `?seethrough=cutaway`), the
 * columns from the subject's head up over its room, to any height
 * (`see-through-cell-mask.ts` holds both). The world's draws and their kit
 * pieces (`SEE_THROUGH_ROOM_DRAW_KEY`) thin only in those cells, never as a
 * whole, through the same circle and in-front steps; the cut columns' pixels of
 * any draw they reach (the world's, and placed models: a door's prop, a bed or
 * a lamp on a storey above) are discarded once eased in, anywhere on screen, so
 * a roof still casts its whole shadow and the cached shadow map is never drawn
 * again for it.
 *
 * Because the bits are per draw, a subject is drawn on its own while it is
 * one ({@link SUBJECT_DRAW_KEY}; a sprite through a batch to itself): a batch
 * or a merged cell is one draw for many objects and would fade the subject
 * with its neighbours. Subjects are few and usually move (static batching
 * leaves them out in other engines too), so this costs a draw or two, where
 * telling instances or merged vertices apart would cost every batch an
 * attribute and its program.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import type { SeeThroughFocus } from '@thirdlight/voxel';
import { SEE_THROUGH_DEFAULTS, SEE_THROUGH_OCCLUDERS, SEE_THROUGH_SUBJECTS, seeThroughSettingsOf, type SeeThroughSettings } from '@thirdlight/project-model';

import { ditherKeep } from './dither-fade';
import type { N } from './effects-tsl';
import { addRefreshRule, watched, type NeedsRefresh } from './observer-refresh';
import { SeeThroughCellMask } from './see-through-cell-mask';
import { BOX_BIT0, boxSteps, fadeSteps, PACK_VEC4S, SEE_THROUGH_CELL_BIT, SEE_THROUGH_CUT_CELL_BIT, slotBits, TSL_OPS, type Four, type SubjectPack } from './see-through-fade';
import { MemberDraws } from './see-through-occluders';
import { PictureSeeThrough, type SeeThroughAbout, type SeeThroughShared } from './see-through-picture';
import { withPointSubjects } from './see-through-points';
import type { SeeThroughRooms } from './see-through-room-shell';
import { viewSubjects, type SeeThroughEntities } from './see-through-subject';

export { circleRect, emptyPack, mayFade, packSubject, SEE_THROUGH_CELL_BIT, SEE_THROUGH_CUT_CELL_BIT, seeThroughBoxBit, seeThroughFadeAt, type SeeThroughDrawInputs, type SubjectPack } from './see-through-fade';
export type { SeeThroughScripted } from './see-through-picture';
export { SEE_THROUGH_ROOM_DRAW_KEY, type SeeThroughRoom, type SeeThroughRooms } from './see-through-room-shell';
export { seeThroughEntitiesOf, subjectExtent, type SeeThroughEntities, type SubjectExtent, type ViewTargets } from './see-through-subject';
import { dropMark } from './user-marks';
export { viewSubjects };

/** TSL untyped: three's typings lag the node API used here. */
const TSL: N = TSLTyped;
const { Fn, If, cameraWorldMatrix, float, int, max, mix, normalViewGeometry, positionView, renderGroup, uniform, uniformArray, vec3, vec4 } = TSL;

/** `object.userData[SEE_THROUGH_KEY] === false`: the drawable never fades (absent: it takes part). */
export const SEE_THROUGH_KEY = '__tlSeeThrough';
/** `mesh.userData[SUBJECT_DRAW_KEY] === true`: its object is a see-through subject now, which shares its draw with no other. */
export const SUBJECT_DRAW_KEY = '__tlSeeThroughSubject';

/** The key a view arms a renderer's context with. */
const CONTEXT_KEY = 'tlSeeThrough';

/** Whether a drawable takes part (`seeThrough: false` opts out). */
export function objectSeeThrough(o: THREE.Object3D): boolean {
  return o.userData[SEE_THROUGH_KEY] !== false;
}

/** Put the flag on every mesh under `root`. Returns whether any mesh's flag changed (its batch must follow). */
export function applyObjectSeeThrough(root: THREE.Object3D, on: boolean): boolean {
  let changed = false;
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh !== true || objectSeeThrough(o) === on) return;
    changed = true;
    if (on) dropMark(o.userData, SEE_THROUGH_KEY);
    else o.userData[SEE_THROUGH_KEY] = false;
  });
  return changed;
}

/** Whether an entity's drawables take part: its box, model, instance set, block layer or terrain `seeThrough` (absent: true). */
export function seeThroughOfComponents(components: unknown): boolean {
  const c = components as Record<string, { seeThrough?: unknown } | undefined> | undefined;
  const part = c?.['box'] ?? c?.['model'] ?? c?.['instances'] ?? c?.['terrain'];
  return part?.seeThrough !== false;
}

/** Diagnostics of see-through. */
export interface SeeThroughDiagnostics {
  readonly enabled: boolean;
  /** Whether the renderer builds the mask. */
  readonly armed: boolean;
  /** The subjects in each picture's slots (`picture`: absent for the first), how far each has faded in (0 … 1, before the max fade) and its occluder boxes (found, fading out too). */
  readonly subjects: readonly { readonly id: string; readonly picture?: number; readonly slot: number; readonly fade: number; readonly occluders: number; readonly inRoom?: true; readonly cells?: { readonly see: number; readonly cut: number; readonly cutFade: number; readonly truncated?: true } }[];
  /** The worlds' answers whose selection stopped at its read bound (some thinned cells left out; the cut never is), since the view began. */
  readonly cellsTruncated: number;
  /** Subjects asked for past a picture's slots, last frame (the farthest left out). */
  readonly leftOut: number;
  /** Main-thread milliseconds the occluder search took last frame (0: nothing moved). */
  readonly searchMs: number;
}

/**
 * What a host changes: the settings, and the subjects (entity ids; null: the
 * camera's target; an empty list: none, nothing fades — a script's empty list
 * is turned into null, the camera's target, before it gets here).
 */
export interface SeeThroughPatch extends Partial<SeeThroughSettings> {
  readonly subjects?: readonly string[] | null;
  /**
   * Cut-away on or off as the host says, where no pin does (null: as the camera says, its `cutAway`): an editor's
   * Cut-away preview. Absent: unchanged.
   */
  readonly cutAway?: boolean | null;
  /**
   * Subjects that are points (world metres) under ids of the host's own, each measured as a character standing
   * there (see-through-points.ts), from now on (every point the host still wants). Absent: unchanged.
   */
  readonly points?: Readonly<Record<string, readonly [number, number, number]>>;
}

/** A view's see-through, for its host (the project settings, a game's script, the editor's preview). */
export interface SeeThroughControl {
  set(patch: SeeThroughPatch): void;
  settings(): Readonly<SeeThroughSettings>;
  subjects(): readonly string[] | null;
  diagnostics(): SeeThroughDiagnostics;
}

/** What a view of the scene asks of its host. What the game says of the first picture's view is asked here too; a further one's, of {@link further}. */
export interface SeeThroughDeps extends SeeThroughEntities, SeeThroughAbout {
  /** An entity's components (a controller's capsule sizes a character). */
  components(id: string): unknown;
  /** What the game says of the view of picture `slot` (1 and up). */
  further?(slot: number): SeeThroughAbout;
  /** On or off whatever the host or a script says (absent: as they say). */
  readonly pinned?: boolean;
  /**
   * Arm the renderer from the first frame, while off too: its programs are built with the mask (skipped
   * per draw while nothing fades) before the first present, so turning see-through on later changes only
   * uniforms and never rebuilds a program in the middle of a game (a game page: when the project's setting
   * is on). Absent: armed when first turned on, every program built again then (a script doing that is
   * reported, `see_through_rebuild`).
   */
  readonly prebuild?: boolean;
  /** Programs will be built again (the renderer armed): build them ahead of the next present. */
  requestPrecompile?(): void;
  /** A fade still eases: a host drawing on demand draws again. */
  onChange?(): void;
  /** More subjects than the arrays hold (once until it fits again). */
  onProblem?(code: string, message: string): void;
  /** The meshes under `root` became or stopped being a subject's: group them again (the batcher's `touch`). */
  regroup?(root: THREE.Object3D): void;
  /** What draws a mesh of a subject in its place (a sprite's batch, which is its alone; null: the mesh itself). */
  drawOf?(mesh: THREE.Mesh): THREE.Object3D | null;
  /** The rooms the subjects stand in (a page's voxel worlds; absent: none). */
  rooms?(): SeeThroughRooms | null;
  /** Cut-away on or off whatever the camera says (absent: the camera's `cutAway`; the page's `?seethrough=cutaway`). */
  readonly pinnedCut?: boolean;
}

interface ArmedRenderer {
  contextNode: { value: Record<string, unknown>; needsUpdate: boolean };
}

/** A picture that is seen: its number (0: the first) and the camera it is seen through. */
export interface SeenPicture {
  readonly slot: number;
  readonly camera: THREE.Camera;
}

/** A draw that is no subject's occluder as a whole. */
const NO_FADES = new THREE.Vector4();

/** The same objects in the same order. */
const sameList = (a: readonly THREE.Object3D[], b: readonly THREE.Object3D[]): boolean => a.length === b.length && a.every((o, i) => o === b[i]);

/** See-through in the pictures of one scene: each picture's subjects, and what its renderer's programs read of them. */
export class SeeThroughView implements SeeThroughControl {
  private readonly d: SeeThroughDeps;
  /** What the pictures have in common. */
  private readonly o: SeeThroughShared;
  /** Each picture by its number; and those seen now, each with its camera. */
  private readonly pictures: PictureSeeThrough[] = [];
  private readonly seen: PictureSeeThrough[] = [];
  /** The host's point subjects by id (world metres: where each stands). */
  private readonly points = new Map<string, THREE.Vector3>();
  /** Each slot's cells from the voxel worlds (thinned and cut). */
  private readonly mask = new SeeThroughCellMask();
  /** Draws of many members seen lately (their members are searched). */
  private readonly members = new MemberDraws();
  /** Where every picture's subjects stand and how its eye sees them, as the voxel worlds are asked for their cells. */
  private readonly foci: (SeeThroughFocus | null)[] = [];
  /** The time the search took last frame (ms, main thread). */
  private searchMs = 0;
  private armed: ArmedRenderer | null = null;
  private readonly ahead: boolean;
  /** Some picture fades something for a subject now. */
  private live = false;
  private at: number | null = null;
  private nodes: { mask: N } | null = null;
  /** The slots' subjects whose drawn objects are marked to draw on their own, and those objects. */
  private readonly alone = new Map<string, readonly THREE.Object3D[]>();
  /** The bits and whole-draw fades each draw (render object) was last refreshed with, and the cells' texture it bound then. */
  private readonly uploaded = new WeakMap<object, { bits: number; revision: number; whole: THREE.Vector4 }>();

  constructor(d: SeeThroughDeps, settings?: Partial<SeeThroughSettings>) {
    this.d = withPointSubjects(d, this.points);
    this.ahead = d.prebuild === true;
    this.o = { d: this.d, mask: this.mask, members: this.members, base: seeThroughSettingsOf(settings ?? {}, SEE_THROUGH_DEFAULTS), named: null, cut: null, frame: 0 };
    this.picture(0);
  }

  /** The picture of this number, made when it is first seen (with room for its slots in the cells' texture). */
  private picture(slot: number): PictureSeeThrough {
    while (this.pictures.length <= slot) {
      const n = this.pictures.length;
      this.mask.grow((n + 1) * SEE_THROUGH_SUBJECTS);
      this.pictures.push(new PictureSeeThrough(this.o, n, n === 0 ? this.d : (this.d.further?.(n) ?? this.d)));
    }
    return this.pictures[slot]!;
  }

  private get first(): PictureSeeThrough {
    return this.pictures[0]!;
  }

  /** The picture drawn through `camera` (null: none is, a bake or a thumbnail). */
  private of(camera: THREE.Camera): PictureSeeThrough | null {
    for (const q of this.seen) if (q.camera === camera) return q;
    return null;
  }

  /** The pictures seen from now on (one camera: the first picture's); one no more seen lets go of what it holds. */
  private look(at: THREE.Camera | readonly SeenPicture[]): readonly PictureSeeThrough[] {
    const { seen } = this;
    seen.length = 0;
    const put = (slot: number, camera: THREE.Camera): void => {
      const q = this.picture(slot);
      q.camera = camera;
      seen.push(q);
    };
    if ('isCamera' in at) put(0, at);
    else for (const p of at) put(p.slot, p.camera);
    for (const q of this.pictures) if (!seen.includes(q)) q.leave();
    return seen;
  }

  set(patch: SeeThroughPatch): void {
    const { o } = this;
    o.base = seeThroughSettingsOf(patch, o.base);
    if (patch.subjects !== undefined) o.named = patch.subjects === null ? null : [...patch.subjects];
    if (patch.cutAway !== undefined) o.cut = patch.cutAway;
    if (patch.points !== undefined) {
      this.points.clear();
      for (const [id, p] of Object.entries(patch.points)) this.points.set(id, new THREE.Vector3(p[0], p[1], p[2]));
    }
    for (const q of this.pictures) q.resolve();
    this.d.onChange?.();
  }

  settings(): Readonly<SeeThroughSettings> {
    return this.first.s;
  }

  subjects(): readonly string[] | null {
    return this.first.named;
  }

  /** Whom the further pictures seen are about (the first's: whom its view is about, or {@link subjects}). */
  beside(): readonly string[] {
    return this.seen.flatMap((q) => (q.slot === 0 ? [] : viewSubjects(q.about, q.named)));
  }

  diagnostics(): SeeThroughDiagnostics {
    const subjects: SeeThroughDiagnostics['subjects'][number][] = [];
    for (const q of this.pictures)
      q.slots.forEach((sl, i) => {
        if (sl === null) return;
        // A subject's room and its cells only where it has them (what a bench reads of a cut).
        const cells = this.mask.counts(q.first + i);
        subjects.push({ id: sl.id, ...(q.slot > 0 ? { picture: q.slot } : {}), slot: i, fade: sl.fade, occluders: sl.boxes.size, ...(sl.room !== null ? { inRoom: true as const } : {}), ...(cells.see + cells.cut > 0 || cells.truncated ? { cells: { see: cells.see, cut: cells.cut, cutFade: Math.round(sl.cutFade * 100) / 100, ...(cells.truncated ? { truncated: true as const } : {}) } } : {}) });
      });
    return { enabled: this.first.s.enabled, armed: this.armed !== null, subjects, leftOut: this.pictures.reduce((n, q) => n + q.leftOut, 0), searchMs: this.searchMs, cellsTruncated: this.mask.truncated };
  }

  /**
   * Before the frame's batches are grouped (the entities' world matrices
   * composed): the subjects asked for go into the slots of each picture seen
   * (`at`; absent: as last), the nearest kept, and what the slots' subjects
   * draw (those fading out too) draws on its own, the rest goes back. Only a
   * subject that holds a slot leaves its batch. Every mesh is checked, so one
   * loaded under a subject later follows.
   */
  beforeBatch(at?: THREE.Camera | readonly SeenPicture[]): void {
    if (at !== undefined) this.look(at);
    for (const q of this.seen.length > 0 ? this.seen : [this.first]) {
      q.followScript();
      if (q.works) q.choose();
    }
    const want = new Map<string, readonly THREE.Object3D[]>();
    for (const q of this.pictures) for (const sl of q.slots) if (sl !== null && !want.has(sl.id)) want.set(sl.id, this.d.drawn(sl.id));
    for (const [id, objects] of this.alone) {
      const now = want.get(id);
      if (now !== undefined && sameList(now, objects)) continue;
      for (const o of objects) this.drawAlone(o, false);
      this.alone.delete(id);
    }
    for (const [id, objects] of want) {
      for (const o of objects) this.drawAlone(o, true);
      this.alone.set(id, objects);
    }
  }

  private drawAlone(root: THREE.Object3D, on: boolean): void {
    let changed = false;
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh !== true || (o.userData[SUBJECT_DRAW_KEY] === true) === on) return;
      changed = true;
      if (on) o.userData[SUBJECT_DRAW_KEY] = true;
      else dropMark(o.userData, SUBJECT_DRAW_KEY);
    });
    if (changed) this.d.regroup?.(root);
  }

  /**
   * Before the frame's draws (world matrices current): arm the renderer once
   * see-through is on in some picture seen (`at`: they, or the first's
   * camera), measure the subjects and ease their fades. Off and never on:
   * nothing at all.
   */
  update(renderer: unknown, at: THREE.Camera | readonly SeenPicture[], now: number = performance.now()): void {
    const r = renderer as Partial<ArmedRenderer>;
    const seen = this.look(at);
    for (const q of seen) q.followScript();
    const on = seen.some((q) => q.s.enabled);
    const ahead = (this.ahead || seen.some((q) => q.about.cameraLoaded?.() === true)) && this.d.pinned !== false;
    if (!on && this.armed === null && !ahead) {
      this.members.forget();
      return;
    }
    if ((on || ahead) && this.armed !== r && r.contextNode !== undefined) {
      // A script turned it on in a page that did not build the mask ahead: every program is built again now.
      if (!ahead && this.armed === null && seen.some((q) => q.scriptedOn) && this.d.pinned === undefined) {
        this.d.onProblem?.('see_through_rebuild', 'A script turned see-through on while the project\'s Rendering → See-through setting is off, so every shader was built again in the middle of the game (the picture holds until they are ready). Give the cameras that want it Occlusion: See through (the mask is then built when their scene loads), or turn on Rendering → See-through so it is built at load.');
      }
      this.arm(r as ArmedRenderer);
    }
    const dt = this.at === null ? 0 : Math.min(0.1, Math.max(0, (now - this.at) / 1000));
    this.at = now;
    // Off with nothing fading out: no subject is followed (an armed renderer's programs skip the mask).
    if (seen.every((q) => !q.works)) {
      for (const q of seen) q.rests();
      this.live = false;
      this.members.forget();
      return;
    }
    this.o.frame += 1;
    const t0 = performance.now();
    this.members.begin(this.o.frame);
    const { foci } = this;
    for (let k = 0; k < this.pictures.length * SEE_THROUGH_SUBJECTS; k++) foci[k] = null;
    for (const q of seen) {
      if (q.works) q.advance(dt, foci);
      else q.rests();
    }
    // What the slots' cells changed goes to the GPU as the boxes it touched.
    this.mask.upload(renderer);
    this.d.rooms?.()?.focus(foci);
    this.members.changed = false;
    this.live = seen.some((q) => q.live !== 0);
    this.searchMs = seen.some((q) => q.searched) ? performance.now() - t0 : 0;
    if (seen.some((q) => q.easing)) this.d.onChange?.();
  }

  /**
   * A draw's bits this frame (see `seeThroughBoxBit`), for the picture
   * `camera` is of: for each slot whose subject is not its own, whether it is
   * that subject's occluder as a whole (its bounds meet the subject's volume:
   * a draw of block pieces or of many members never is), and the slot's boxes
   * its bounds reach. A draw left with none skips the mask, so a draw pays
   * only for the occluders near it. A draw three does not cull by bounds is
   * every live slot's occluder as a whole (the depth guard still keeps what is
   * behind). Any other camera, or none: every live slot of the first picture
   * whose subject is not its own.
   */
  bitsFor(object: THREE.Object3D, camera?: THREE.Camera): number {
    const own = camera === undefined ? null : this.of(camera);
    const q = own ?? this.first;
    if (q.live === 0 || !objectSeeThrough(object)) return 0;
    return q.bitsFor(object, own !== null);
  }

  /** Moves when the texture of the mask's cells is another one. */
  get maskRevision(): number {
    return this.mask.revision;
  }

  /** Whether some subject may be seen through a draw now ({@link bitsFor} is 0 for every one otherwise). */
  get fading(): boolean {
    return this.live;
  }

  /** A draw's fade as each slot's occluder as a whole (its bits worked out first). */
  wholeFadesFor(object: THREE.Object3D, camera: THREE.Camera): THREE.Vector4 {
    if (this.bitsFor(object, camera) === 0) return NO_FADES;
    return (this.of(camera) ?? this.first).wholeOf(object) ?? NO_FADES;
  }

  /** Whether what a draw (one render object: an object for a camera) binds and reads differs from what it was last refreshed with: its bits, its whole-draw fades, the cells' texture. */
  bitsChanged(draw: object, object: THREE.Object3D, camera: THREE.Camera): boolean {
    const bits = this.bitsFor(object, camera);
    const w = bits === 0 ? NO_FADES : this.wholeFadesFor(object, camera);
    const { revision } = this.mask;
    let up = this.uploaded.get(draw);
    if (up !== undefined && up.bits === bits && up.revision === revision && up.whole.equals(w)) return false;
    if (up === undefined) this.uploaded.set(draw, (up = { bits, revision, whole: new THREE.Vector4() }));
    up.bits = bits;
    up.revision = revision;
    up.whole.copy(w);
    return true;
  }

  /** A picture's boxes as packed for the shader (tests run them through the CPU reference). */
  packedBoxes(slot = 0): readonly THREE.Vector4[] {
    return this.pictures[slot]!.boxes;
  }

  /** A picture's cells and each slot's cut fade (tests run them through the CPU reference). */
  packedCells(slot = 0): { readonly mask: SeeThroughCellMask; readonly first: number; readonly cutFades: readonly number[] } {
    const q = this.pictures[slot]!;
    return { mask: this.mask, first: q.first, cutFades: q.cutFades.toArray() };
  }

  /** Fill the packs for a render's camera; the number of slots in use (0 for a camera no picture is seen through). */
  fill(camera: THREE.Camera): number {
    return this.of(camera)?.fill() ?? 0;
  }

  /** A picture's packs as filled last (tests read them against the CPU reference). */
  packed(slot = 0): readonly SubjectPack[] {
    return this.pictures[slot]!.packs;
  }

  /** The keep test the renderer's programs AND into their mask (made once: every picture's render reads its own numbers through it). */
  keep(): N {
    if (this.nodes !== null) return this.nodes.mask;
    // Each render-group uniform fills the packs for the render's camera when it is updated, whichever updates first,
    // and reads the numbers of the picture that camera is of.
    type Frame = { camera: THREE.Camera };
    const drawn = ({ camera }: Frame): PictureSeeThrough | null => {
      const q = this.of(camera);
      q?.ensureFilled();
      return q;
    };
    // One array (each subject's centre, shape, plane and body in turn, then every slot's boxes): one uniform buffer bound per draw.
    const packed = uniformArray(this.first.packed, 'vec4')
      .setGroup(renderGroup)
      .onRenderUpdate((f: Frame, self: { array: readonly THREE.Vector4[] }) => {
        const q = drawn(f);
        if (q !== null) self.array = q.packed;
      });
    const boxAt = SEE_THROUGH_SUBJECTS * PACK_VEC4S;
    const originsAt = boxAt + SEE_THROUGH_SUBJECTS * SEE_THROUGH_OCCLUDERS * 2;
    const cutOriginsAt = originsAt + SEE_THROUGH_SUBJECTS;
    const cutFadesAt = cutOriginsAt + SEE_THROUGH_SUBJECTS;
    const count = uniform(0, 'int').setGroup(renderGroup).onRenderUpdate((f: Frame) => drawn(f)?.ensureFilled() ?? 0);
    const rect = uniform(this.first.rect, 'vec4').setGroup(renderGroup).onRenderUpdate((f: Frame) => (drawn(f) ?? this.first).rect);
    const perspective = uniform(0).setGroup(renderGroup).onRenderUpdate((f: Frame) => (drawn(f) ?? this.first).perspective);
    // The picture's slots in the cells' texture begin here.
    const first = uniform(0).setGroup(renderGroup).onRenderUpdate((f: Frame) => this.of(f.camera)?.first ?? 0);
    const cellsOf = this.mask;
    const bits = uniform(0, 'int').onObjectUpdate(({ object, camera }: { object: THREE.Object3D; camera: THREE.Camera }) => this.bitsFor(object, camera));
    const whole = uniform(new THREE.Vector4()).onObjectUpdate(({ object, camera }: { object: THREE.Object3D; camera: THREE.Camera }) => this.wholeFadesFor(object, camera));
    const vec = (v: N): Four<N> => [v.x, v.y, v.z, v.w];
    const at = (k: number): N => int(k);
    // One slot's boxes as one shader function (built once per program, called per slot with the slot's boxes).
    // Everything it reads comes in as arguments: a uniform named inside a function's own build need not match the program's.
    const boxInputs = [{ name: 'taken', type: 'int' }, { name: 'pv', type: 'vec3' }, { name: 'face', type: 'vec3' }, { name: 'cw', type: 'mat4' }, { name: 'persp', type: 'float' }, ...Array.from({ length: SEE_THROUGH_OCCLUDERS * 2 }, (_, k) => ({ name: `b${k}`, type: 'vec4' }))];
    const slotBoxesFn = Fn(([taken, pv, face, cw, persp, ...b]: N[]) => {
      const out = float(0).toVar('seeThroughBoxFade');
      // The pixel in the world and its face's normal turned toward the camera (along the view ray: from the origin
      // in a perspective view, along −z in an orthographic one).
      const nv = face.toVar('seeThroughNormal');
      nv.assign(nv.div(max(nv.length(), float(1e-12))).mul(nv.dot(mix(vec3(0, 0, -1), pv, persp)).sign().negate()));
      const wp = cw.mul(vec4(pv, 1)).xyz.toVar('seeThroughWorld');
      const wn = cw.mul(vec4(nv, 0)).xyz.toVar('seeThroughWorldNormal');
      boxSteps(
        TSL_OPS,
        {
          world: [wp.x, wp.y, wp.z],
          normal: [wn.x, wn.y, wn.z],
          taken: (j) => taken.bitAnd(int(1 << j)).notEqual(int(0)),
          box: (j) => ({ lo: vec(b[j * 2]!), hi: vec(b[j * 2 + 1]!) }),
        },
        { read: () => out, write: (v) => void out.assign(v) },
      );
      return out;
    }).setLayout({ name: 'seeThroughBoxes', type: 'float', inputs: boxInputs });
    const slotBoxes = (k: number, pv: N, face: N): N =>
      slotBoxesFn(bits.shiftRight(int(BOX_BIT0 + k * SEE_THROUGH_OCCLUDERS)), pv, face, cameraWorldMatrix, perspective, ...Array.from({ length: SEE_THROUGH_OCCLUDERS * 2 }, (_, e) => packed.element(at(boxAt + k * SEE_THROUGH_OCCLUDERS * 2 + e))));
    // Built inside each program's build (a loop and a branch need the build's stack).
    const mask = Fn((builder: { geometry?: { hasAttribute?(name: string): boolean } | null; isFlatShading(): boolean }) => {
      // Kept unless a subject fades it: a draw without a subject's bit never reads the dither.
      const keep = TSL.bool(true).toVar('seeThroughKeep');
      // The face's normal (view space, toward either side): the geometry's own where it has one. three keeps that in
      // a shader variable its lighting reads too, set where it is first used: here, before the branch, or every
      // pixel of a draw outside the branch would be lit with a zero normal.
      const own = builder.geometry?.hasAttribute?.('normal') === true && !builder.isFlatShading();
      const geometryNormal = own ? normalViewGeometry.toVar('seeThroughNormalView') : null;
      If(bits.notEqual(int(0)), () => {
        const p = positionView;
        // Else the cross of the view position's screen derivatives, taken here, in control flow uniform per draw, as
        // derivatives must be. Everything else about the face is worked out only inside the boxes.
        const faceNormal = geometryNormal ?? p.dFdx().cross(p.dFdy()).toVar('seeThroughFace');
        // A draw reads the slots' cells at the pixel: its point in the world and its face's normal toward the camera,
        // worked out only where a read is made.
        const cellRead = (k: number, name: string, cut: boolean): N => {
          const nv = faceNormal.div(max(faceNormal.length(), float(1e-12))).mul(faceNormal.dot(mix(vec3(0, 0, -1), p, perspective)).sign().negate());
          const wp = cameraWorldMatrix.mul(vec4(p, 1)).xyz.toVar(`seeThroughCellWorld${name}`);
          const wn = cameraWorldMatrix.mul(vec4(nv, 0)).xyz.toVar(`seeThroughCellNormal${name}`);
          const slot = first.add(k);
          return cut ? cellsOf.cutNode(k, slot, packed.element(at(cutOriginsAt + k)), wp, wn) : cellsOf.thinNode(k, slot, packed.element(at(originsAt + k)), wp, wn);
        };
        // Cut columns, anywhere on screen, by each slot's cut fade (only a draw some slot's cut reaches).
        const cut = float(0).toVar('seeThroughCut');
        If(bits.bitAnd(int(SEE_THROUGH_CUT_CELL_BIT)).notEqual(int(0)), () => {
          const fades = packed.element(at(cutFadesAt));
          for (let k = 0; k < SEE_THROUGH_SUBJECTS; k++) If(count.greaterThan(int(k)), () => void cut.assign(max(cut, cellRead(k, `Cut${k}`, true).mul([fades.x, fades.y, fades.z, fades.w][k]!))));
        });
        keep.assign(ditherKeep(cut));
        // Thinned cells: read inside the slot's circle only (the steps call it there).
        const cells = (k: number): N => {
          const b = float(0).toVar(`seeThroughCells${k}`);
          If(bits.bitAnd(int(SEE_THROUGH_CELL_BIT)).notEqual(int(0)), () => void b.assign(cellRead(k, `Thin${k}`, false)));
          return b;
        };
        const words = [whole.x, whole.y, whole.z, whole.w];
        fadeSteps(
          TSL_OPS,
          {
            p: [p.x, p.y, p.z],
            rect: vec(rect),
            perspective,
            taken: (k) => bits.bitAnd(int(slotBits(k))).notEqual(int(0)).and(count.greaterThan(int(k))),
            slot: (k) => ({ c: vec(packed.element(at(k * PACK_VEC4S))), s: vec(packed.element(at(k * PACK_VEC4S + 1))), pl: vec(packed.element(at(k * PACK_VEC4S + 2))), body: vec(packed.element(at(k * PACK_VEC4S + 3))) }),
            whole: (k) => bits.bitAnd(int(1 << k)).notEqual(int(0)),
            wholeFade: (k) => words[k]!,
            boxes: (k) => slotBoxes(k, p, faceNormal),
            cells,
          },
          (fade) => keep.assign(ditherKeep(max(fade, cut))),
        );
      });
      return keep;
    });
    this.nodes = { mask: mask() };
    return this.nodes.mask;
  }

  private arm(r: ArmedRenderer): void {
    this.disarm();
    installSeeThroughStep();
    r.contextNode.value[CONTEXT_KEY] = this;
    // Its version is part of every draw's program key: each program is built again once, with the mask.
    r.contextNode.needsUpdate = true;
    this.armed = r;
    this.d.requestPrecompile?.();
  }

  private disarm(): void {
    const r = this.armed;
    if (r === null) return;
    this.armed = null;
    if (r.contextNode.value[CONTEXT_KEY] !== this) return;
    delete r.contextNode.value[CONTEXT_KEY];
    r.contextNode.needsUpdate = true;
  }

  /** The view goes (its renderer, if alive, builds without the mask again). */
  dispose(): void {
    this.disarm();
    for (const objects of this.alone.values()) for (const o of objects) this.drawAlone(o, false);
    this.alone.clear();
    for (const q of this.pictures) {
      q.rests();
      q.slots.fill(null);
    }
    this.members.forget();
    this.live = false;
    this.mask.dispose();
  }
}

/** The page flag that turns see-through on or off over the project's setting (`?seethrough=on`: its look and cost, by comparison; `cutaway`: on, cutting rooms away). */
export const SEE_THROUGH_URL_PARAM = 'seethrough';

/** A page's see-through over the project's (true: on, false: off, null: as the project says). */
export function seeThroughFromUrl(search: string): boolean | null {
  const v = new URLSearchParams(search).get(SEE_THROUGH_URL_PARAM);
  if (v === null) return null;
  return v === 'on' || v === '1' || v === 'true' || v === 'cutaway';
}

/** A page's cut-away over the camera's (true: `?seethrough=cutaway`, false: another value of the flag, null: no flag). */
export function seeThroughCutFromUrl(search: string): boolean | null {
  const v = new URLSearchParams(search).get(SEE_THROUGH_URL_PARAM);
  return v === null ? null : v === 'cutaway';
}

/** Whether a material's draws can hide a subject: colour written, depth tested, not the shadow pass's. */
function takesPart(m: THREE.Material): boolean {
  return (m as { isShadowPassMaterial?: boolean }).isShadowPassMaterial !== true && m.colorWrite !== false && m.depthTest !== false;
}

let installed = false;

/** Put the mask step on three's node materials (once per page; it adds nothing to a build whose renderer no view armed). */
export function installSeeThroughStep(): void {
  if (installed) return;
  installed = true;
  type Builder = { context: Record<string, unknown> };
  type Step = (this: THREE.NodeMaterial, builder: Builder) => unknown;
  const proto = THREE.NodeMaterial.prototype as unknown as { setupDiffuseColor: Step };
  const diffuse = proto.setupDiffuseColor;
  proto.setupDiffuseColor = function setupDiffuseColorWithSeeThrough(builder) {
    const view = builder.context[CONTEXT_KEY] as SeeThroughView | undefined;
    // Beside the material's own mask (three discards on it next): a pixel goes when either says so.
    if (view !== undefined && takesPart(this)) view.keep().not().discard();
    return diffuse.call(this, builder);
  };
  // A draw's subject bits change while its object, material and lights stay as they are, and three refreshes such
  // an unchanged draw's own uniforms only when its material has nodes of its own (a classic material three
  // converts has none): such a draw is refreshed in the frames its bits change, not every frame. A three without the
  // observer step keeps the mask, refreshed only when three refreshes the draw for its own reasons.
  addRefreshRule('see-through', (needs, builder, material) => {
    const view = (builder as unknown as Builder).context[CONTEXT_KEY] as SeeThroughView | undefined;
    if (view === undefined || !takesPart(material)) return null;
    const refreshed: NeedsRefresh = (renderObject, frame) => {
      const kind = needs(renderObject, frame);
      if (kind === THREE.RenderObjectRefreshType.FULL) return kind;
      return view.bitsChanged(renderObject, renderObject.object, renderObject.camera) ? THREE.RenderObjectRefreshType.FULL : kind;
    };
    return watched(refreshed, {
      shared: () => view.maskRevision,
      // (One seen through is asked every time: its fades change from frame to frame.)
      own: (d) => () => view.bitsFor(d.object, d.camera) === 0,
    });
  });
}
