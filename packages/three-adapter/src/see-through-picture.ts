/**
 * See-through in one picture of the scene: the subjects its camera must keep in sight, what stands between, how far
 * each has faded, and what of it a draw carries while that camera draws it.
 *
 * A split screen draws the one scene once for every player at the machine, each through a camera of its own, and what
 * hides a player from one side hides nothing from another. So the slots, the circles, the boxes and a draw's bits are a
 * picture's own; the programs that read them, the draws of many members and the texture with the voxel worlds' cells
 * are one for all pictures (see-through.ts).
 */
import * as THREE from 'three/webgpu';
import type { SeeThroughFocus } from '@thirdlight/voxel';
import { SEE_THROUGH_FIELDS, SEE_THROUGH_OCCLUDERS, SEE_THROUGH_SUBJECTS, seeThroughSettingsOf, type SeeThroughSettings } from '@thirdlight/project-model';

import type { SeeThroughDeps } from './see-through';
import type { SeeThroughCellMask } from './see-through-cell-mask';
import { circleOuter, circleRect, emptyPack, mayFade, packSubject, SEE_THROUGH_CELL_BIT, SEE_THROUGH_CUT_CELL_BIT, seeThroughBoxBit, type SubjectPack } from './see-through-fade';
import { BOUNDS_MARGIN, drawSphere, mergeToFit, SEE_THROUGH_MEMBERS_KEY, sphereMeetsBox, SubjectVolume, type MemberDraws, type OccluderBox, type PackedBox } from './see-through-occluders';
import { SEE_THROUGH_ROOM_DRAW_KEY, type SeeThroughRoom } from './see-through-room-shell';
import { subjectExtent, viewSubjects, type SubjectExtent, type ViewTargets } from './see-through-subject';

const _m = new THREE.Matrix4();
const _eye = new THREE.Vector3();
const _forward = new THREE.Vector3();
const _v = new THREE.Vector3();
const _c = new THREE.Vector3();
const _lo = new THREE.Vector3();
const _hi = new THREE.Vector3();

/** Metres the eye or a subject must move (or a subject's size change) before its occluders are searched again. */
const SEARCH_GRAIN = 0.05;
/**
 * Metres the eye or a subject may move before every draw's bits are worked out again: a draw's bounds are tested
 * grown by it, so bits worked out a little earlier still hold every pixel that may fade (the mask tests each pixel).
 */
const DRAW_GRAIN = 0.1;
/** How far a column of the camera's rotation may change (about half a degree) before the draws' bits are worked out again. */
const TURN_GRAIN = 0.008;
/** The settings the draws' bits depend on. */
const SETTING_KEYS = ['radius', 'depthMargin', 'padding'] as const;

/** What the game's scripts set, as the runtime's view carries it (`ctx.camera.setSeeThrough`): whole settings and the subjects. */
export interface SeeThroughScripted {
  readonly settings: Readonly<SeeThroughSettings>;
  readonly subjects: readonly string[] | null;
  /** On or off as a script said, over the camera's choice (absent: the camera's). */
  readonly enabled?: boolean;
}

/** Whether two scripted states say the same (the worker's view arrives as a new object every step). */
function sameScripted(a: SeeThroughScripted | null, b: SeeThroughScripted | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a.enabled !== b.enabled || SEE_THROUGH_FIELDS.some((k) => a.settings[k] !== b.settings[k])) return false;
  if (a.subjects === null || b.subjects === null) return a.subjects === b.subjects;
  return a.subjects.length === b.subjects.length && a.subjects.every((id, i) => id === b.subjects![i]);
}

/** What the game says of a view: whom it is about, what its scripts set, and how its camera treats what stands between. */
export interface SeeThroughAbout extends ViewTargets {
  /** What the game's scripts set (null: nothing yet; the host's settings stand). */
  scripted?(): SeeThroughScripted | null;
  /** The occlusion mode of the camera on screen (null or absent: no camera's; the host's or a script's setting stands). */
  cameraOcclusion?(): string | null;
  /** A loaded camera chooses see-through: arm as `prebuild` does, from the scene load that brought it rather than when it goes live. */
  cameraLoaded?(): boolean;
}

/** What the pictures of a scene have in common. */
export interface SeeThroughShared {
  readonly d: SeeThroughDeps;
  readonly mask: SeeThroughCellMask;
  readonly members: MemberDraws;
  /** The host's settings (the project's, an editor preview's), the subjects it names (null: whom each view is about), and its cut-away over the cameras' (null: theirs). */
  base: SeeThroughSettings;
  named: readonly string[] | null;
  cut: boolean | null;
  /** The frames it worked in, counted. */
  frame: number;
}

/** A subject's occluder box as it eases in and out. */
interface TrackedBox extends PackedBox {
  /** Found by the last search. */
  wanted: boolean;
}

interface Slot {
  id: string;
  /** 0 … 1 eased in (times the max fade on the GPU). */
  fade: number;
  /** Whether it was asked for this frame. */
  wanted: boolean;
  readonly ext: SubjectExtent;
  /** The volume from the camera to its body, and what it was searched for last (the search runs again when that changes). */
  readonly vol: SubjectVolume;
  searched: string | null;
  /** Its occluder boxes by key. */
  readonly boxes: Map<string, TrackedBox>;
  /** A box eased last frame (its boxes are packed again while one does, or after a search). */
  easing: boolean;
  /** The room its subject stands in (null: none known). */
  room: SeeThroughRoom | null;
  /** Cut-away: how far its cut cells have faded in (0 … 1). */
  cutFade: number;
}

/** A draw's bits and its fade as each slot's occluder as a whole, worked out once a frame. */
interface DrawState {
  frame: number;
  bits: number;
  readonly whole: THREE.Vector4;
  /** What it was worked out from: the picture's inputs, the slots asked for and its world matrix; and whether a fade still eases. */
  inputs: number;
  slots: number;
  readonly matrix: THREE.Matrix4;
  geometry: unknown;
  easing: boolean;
}

export class PictureSeeThrough {
  /** The settings that draw: the host's, or a script's over them, with the pin over either. */
  s: SeeThroughSettings;
  /** The subjects named with them (null: whom the view is about). */
  named: readonly string[] | null = null;
  /** The camera it is seen through (null: not seen yet, or not any more). */
  camera: THREE.Camera | null = null;
  /** The first of the picture's slots in the cells' texture. */
  readonly first: number;
  readonly slots: (Slot | null)[] = new Array<Slot | null>(SEE_THROUGH_SUBJECTS).fill(null);
  readonly packs: readonly SubjectPack[] = Array.from({ length: SEE_THROUGH_SUBJECTS }, emptyPack);
  /** Each slot's boxes as packed for the shader (min xyz + nudge, max xyz + fade). */
  readonly boxes: readonly THREE.Vector4[] = Array.from({ length: SEE_THROUGH_SUBJECTS * SEE_THROUGH_OCCLUDERS * 2 }, () => new THREE.Vector4());
  /** Each slot's cut fade, one component a slot. */
  readonly cutFades = new THREE.Vector4();
  /** All of it as the shader reads it: the subjects' packs, their boxes, where their thinned cells and their cuts lie, the cut fades. */
  readonly packed: THREE.Vector4[];
  /** The box round the circles (`circleRect`) and whether the view is perspective (1) or not (0). */
  readonly rect = new THREE.Vector4();
  perspective = 1;
  /** Bits of the slots with a fade this frame, and how many slots are in use. */
  live = 0;
  count = 0;
  /** Subjects asked for past the slots there are, last frame. */
  leftOut = 0;
  /** This frame: a fade still eases, and some slot's occluders were searched again. */
  easing = false;
  searched = false;
  private script: SeeThroughScripted | null = null;
  /** The occlusion mode of the camera on screen, as last followed. */
  private cameraMode: string | null = null;
  /** Cut-away is on (the camera's `cutAway`, or pinned). */
  private cut = false;
  private readonly boxCount: number[] = new Array<number>(SEE_THROUGH_SUBJECTS).fill(0);
  /** The step a fade eases by this frame (0 … 1). */
  private step = 1;
  /** Each draw's bits and whole-draw fades this frame. */
  private readonly draws = new WeakMap<THREE.Object3D, DrawState>();
  /** What belongs to a subject this frame, and to which slots' (it never fades for them). Kept here, not on the object, so nothing of the view rides along when an object is cloned or saved. */
  private readonly self = new WeakMap<THREE.Object3D, { frame: number; bits: number }>();
  /** The frame the packs were last filled for. */
  private filled = -1;
  /** Bumped when what every draw's state is worked out from changed (the camera, the packs, the boxes, the slots in use), and those as they stood. */
  private inputs = 0;
  private readonly lastInputs = new Float64Array(9 + 16 + 2 + SETTING_KEYS.length + SEE_THROUGH_SUBJECTS * 7 + SEE_THROUGH_SUBJECTS * SEE_THROUGH_OCCLUDERS * 2 * 4 + 1 + 4).fill(NaN);
  /** The slots were chosen before this frame's batches were grouped. */
  private chosen = false;
  /** More subjects than slots, told once until they fit again. */
  private told = false;
  /** A further picture comes with its subjects in sight (a screen that splits shows it from one frame to the next); the first one's ease in. */
  private comesOpen: boolean;

  constructor(
    private readonly o: SeeThroughShared,
    /** The picture's number (0: the first). */
    readonly slot: number,
    readonly about: SeeThroughAbout,
  ) {
    this.first = slot * SEE_THROUGH_SUBJECTS;
    this.comesOpen = slot > 0;
    const mine = (all: readonly THREE.Vector4[]): THREE.Vector4[] => all.slice(this.first, this.first + SEE_THROUGH_SUBJECTS);
    this.packed = [...this.packs.flatMap((p) => [p.centre, p.shape, p.plane, p.body]), ...this.boxes, ...mine(o.mask.origins), ...mine(o.mask.cutOrigins), this.cutFades];
    this.s = this.resolved();
  }

  /** The host's settings changed. */
  resolve(): void {
    this.s = this.resolved();
  }

  /** The settings that draw, and the subjects named with them. */
  private resolved(): SeeThroughSettings {
    const { d, base, named, cut } = this.o;
    const sc = this.script;
    this.named = sc !== null ? sc.subjects : named;
    const s = sc !== null ? seeThroughSettingsOf(sc.settings) : { ...base };
    // On where the camera on screen chose see-through, unless a script said otherwise; without a camera, as set.
    if (sc?.enabled !== undefined) s.enabled = sc.enabled;
    else if (this.cameraMode !== null) s.enabled = this.cameraMode === 'seeThrough' || this.cameraMode === 'cutAway';
    if (d.pinned !== undefined) s.enabled = d.pinned;
    this.cut = s.enabled && (d.pinnedCut ?? cut ?? this.cameraMode === 'cutAway');
    return s;
  }

  /** Follow what the game's scripts set and the camera on screen (each change once). */
  followScript(): void {
    const sc = this.about.scripted?.() ?? null;
    const mode = this.about.cameraOcclusion?.() ?? null;
    if (sameScripted(sc, this.script) && mode === this.cameraMode) return;
    this.script = sc;
    this.cameraMode = mode;
    this.s = this.resolved();
  }

  /** A script turned it on. */
  get scriptedOn(): boolean {
    return this.script?.settings.enabled === true;
  }

  /** On, or something still fades out. */
  get works(): boolean {
    return this.s.enabled || this.slots.some((sl) => sl !== null);
  }

  /** Nobody sees the picture now: it lets go of its subjects and their cells. */
  leave(): void {
    if (this.camera === null) return;
    this.camera = null;
    this.rests();
    for (let i = 0; i < SEE_THROUGH_SUBJECTS; i++) this.drop(i);
    this.comesOpen = this.slot > 0;
  }

  /** Off, with nothing left that fades out: nobody is followed (an armed renderer's programs skip the mask). */
  rests(): void {
    this.live = 0;
    this.count = 0;
    this.easing = false;
    this.searched = false;
    this.chosen = false;
  }

  private drop(i: number): void {
    this.slots[i] = null;
    this.o.mask.write(this.first + i, null);
  }

  /** The subjects asked for this frame into slots (the nearest to the camera kept when there are more than slots). */
  choose(): void {
    this.chosen = true;
    for (const sl of this.slots) if (sl !== null) sl.wanted = false;
    if (!this.s.enabled) return;
    const { d } = this.o;
    const ids = viewSubjects(this.about, this.named);
    if (this.camera !== null) _eye.setFromMatrixPosition(this.camera.matrixWorld);
    else _eye.set(0, 0, 0);
    const found: { id: string; dist: number }[] = [];
    for (const id of new Set(ids)) {
      if (!d.matrix(id, _m)) continue;
      found.push({ id, dist: _v.setFromMatrixPosition(_m).distanceToSquared(_eye) });
    }
    this.leftOut = Math.max(0, found.length - this.slots.length);
    if (this.leftOut > 0) {
      found.sort((a, b) => a.dist - b.dist);
      found.length = this.slots.length;
      if (!this.told) {
        this.told = true;
        d.onProblem?.('see_through_subjects', `See-through fades round at most ${SEE_THROUGH_SUBJECTS} subjects per view; ${this.leftOut} more were asked for and the farthest from the camera are left out.`);
      }
    } else this.told = false;
    for (const f of found) {
      let sl = this.slots.find((x) => x !== null && x.id === f.id) ?? null;
      if (sl === null) {
        // A free slot, else the one fading out that has faded most.
        let at = this.slots.indexOf(null);
        if (at < 0) {
          let low = Infinity;
          this.slots.forEach((x, i) => {
            if (x !== null && !x.wanted && x.fade < low) {
              low = x.fade;
              at = i;
            }
          });
        }
        if (at < 0) continue;
        sl = { id: f.id, fade: this.comesOpen ? 1 : 0, wanted: false, ext: { centre: new THREE.Vector3(), feet: 0, height: 0, radius: 0 }, vol: new SubjectVolume(), searched: null, boxes: new Map(), easing: false, room: null, cutFade: 0 };
        this.slots[at] = sl;
      }
      sl.wanted = true;
    }
    this.comesOpen = false;
  }

  /**
   * One frame (`dt`: seconds since the last; world matrices current): the subjects measured where they stand, their
   * fades eased, their occluders found. `foci`: where they stand and how the eye sees them, for the voxel worlds (null
   * for a slot without one).
   */
  advance(dt: number, foci: (SeeThroughFocus | null)[]): void {
    const { camera } = this;
    if (camera === null) return;
    const { d, mask } = this.o;
    // A host that groups no batches (or a frame before its first) chooses the slots here.
    if (!this.chosen) this.choose();
    this.chosen = false;
    const step = (this.step = this.s.fadeTime > 0 ? dt / this.s.fadeTime : 1);
    this.easing = false;
    this.searched = false;
    this.live = 0;
    this.count = 0;
    _eye.setFromMatrixPosition(camera.matrixWorld);
    const rooms = d.rooms?.() ?? null;
    const perspective = (camera as THREE.OrthographicCamera).isOrthographicCamera !== true;
    const forward = camera.getWorldDirection(_forward);
    for (let i = 0; i < this.slots.length; i++) {
      const sl = this.slots[i];
      this.cutFades.setComponent(i, 0);
      if (sl === null || sl === undefined) {
        mask.write(this.first + i, null);
        continue;
      }
      const target = sl.wanted && this.s.enabled ? 1 : 0;
      sl.fade = target > sl.fade ? Math.min(target, sl.fade + step) : Math.max(target, sl.fade - step);
      if (sl.fade !== target) this.easing = true;
      if (sl.fade <= 0 && target === 0) {
        this.drop(i);
        continue;
      }
      if (sl.fade > 0) this.live |= 1 << i;
      this.count = i + 1;
      // Measured where it stands now (one gone keeps its last place while it fades out); it and everything under it never fade for it.
      const drawn = d.drawn(sl.id);
      if (d.matrix(sl.id, _m)) subjectExtent(_m, drawn, d.components(sl.id), sl.ext);
      for (const o of drawn) this.markSelf(o, i);
      const e = sl.ext;
      foci[this.first + i] = { eye: [_eye.x, _eye.y, _eye.z], centre: [e.centre.x, e.centre.y, e.centre.z], feet: e.feet, height: e.height, radius: e.radius, circle: circleOuter(camera, e, this.s), padding: this.s.padding, perspective, cut: this.cut, forward: [forward.x, forward.y, forward.z] };
      sl.room = rooms?.room(this.first + i) ?? null;
      mask.write(this.first + i, rooms?.cells(this.first + i) ?? null);
      const found = this.search(sl);
      if (found) this.searched = true;
      // Boxes neither found again nor easing pack as they stood.
      if ((found || sl.easing) && this.easeBoxes(sl, i, step)) this.easing = true;
      if (this.cutSlot(sl, i, step)) this.easing = true;
    }
  }

  /**
   * Find a slot's occluders again when the eye, its body, the padding or the draws of many members changed since the
   * last search (true: it ran). Boxes found keep their fade by their key; a box new where one of the slot's stood (a
   * piece found from another cell) starts at that one's fade, so nothing flickers.
   */
  private search(sl: Slot): boolean {
    const e = sl.ext;
    const key = `${this.s.padding}`;
    // Within the search's grain of where the last search stood (an animated body's bounds, a camera settling, a
    // subject bobbing): the same occluders.
    const v = sl.vol;
    const still = v.eye.distanceTo(_eye) <= SEARCH_GRAIN && v.centre.distanceTo(e.centre) <= SEARCH_GRAIN && Math.abs(v.height - e.height) <= SEARCH_GRAIN && Math.abs(v.radius - e.radius) <= SEARCH_GRAIN;
    if (still && key === sl.searched && !this.o.members.changed) return false;
    const fresh = sl.searched === null;
    sl.searched = key;
    const found: OccluderBox[] = [];
    this.o.members.find(sl.vol.set(_eye, e, this.s.padding), this.o.frame, found);
    for (const b of sl.boxes.values()) b.wanted = false;
    for (const f of found) {
      const had = sl.boxes.get(f.key);
      if (had !== undefined) {
        had.wanted = true;
        continue;
      }
      // A slot's first boxes come in with the slot's own fade; a box where others stand starts at theirs.
      let start = fresh ? 1 : 0;
      for (const b of sl.boxes.values()) if (b.fade > start && f.min.x <= b.max.x && f.max.x >= b.min.x && f.min.y <= b.max.y && f.max.y >= b.min.y && f.min.z <= b.max.z && f.max.z >= b.min.z) start = b.fade;
      sl.boxes.set(f.key, { min: f.min, max: f.max, nudge: f.nudge, fade: start, wanted: true });
    }
    return true;
  }

  /** Ease a slot's boxes toward found or gone and pack them for the shader (merged when more than fit); true while one eases. */
  private easeBoxes(sl: Slot, k: number, step: number): boolean {
    let easing = false;
    const live: PackedBox[] = [];
    for (const [key, b] of sl.boxes) {
      const target = b.wanted ? 1 : 0;
      b.fade = target > b.fade ? Math.min(target, b.fade + step) : Math.max(target, b.fade - step);
      if (b.fade !== target) easing = true;
      if (b.fade <= 0 && !b.wanted) {
        sl.boxes.delete(key);
        continue;
      }
      if (b.fade > 0) live.push({ min: b.min.clone(), max: b.max.clone(), nudge: b.nudge, fade: b.fade });
    }
    mergeToFit(live, SEE_THROUGH_OCCLUDERS);
    for (let j = 0; j < SEE_THROUGH_OCCLUDERS; j++) {
      const lo = this.boxes[(k * SEE_THROUGH_OCCLUDERS + j) * 2]!;
      const hi = this.boxes[(k * SEE_THROUGH_OCCLUDERS + j) * 2 + 1]!;
      const b = live[j];
      if (b === undefined) {
        lo.set(0, 0, 0, 0);
        hi.set(0, 0, 0, 0);
        continue;
      }
      lo.set(b.min.x, b.min.y, b.min.z, b.nudge);
      hi.set(b.max.x, b.max.y, b.max.z, b.fade);
    }
    this.boxCount[k] = live.length;
    sl.easing = easing;
    return easing;
  }

  /** Cut-away for a slot: its cut cells ease in while it is on and the world names some, out when it goes; true while easing. */
  private cutSlot(sl: Slot, k: number, step: number): boolean {
    const want = this.cut && sl.wanted && this.o.mask.cuts(this.first + k) ? 1 : 0;
    sl.cutFade = want > sl.cutFade ? Math.min(want, sl.cutFade + step) : Math.max(want, sl.cutFade - step);
    this.cutFades.setComponent(k, sl.cutFade);
    return sl.cutFade !== want;
  }

  private markSelf(root: THREE.Object3D, slot: number): void {
    const { d, frame } = this.o;
    root.traverse((x) => {
      const o = (x as THREE.Mesh).isMesh === true ? (d.drawOf?.(x as THREE.Mesh) ?? x) : x;
      const m = this.self.get(o);
      if (m !== undefined && m.frame === frame) m.bits |= 1 << slot;
      else if (m !== undefined) {
        m.frame = frame;
        m.bits = 1 << slot;
      } else this.self.set(o, { frame, bits: 1 << slot });
    });
  }

  /** A draw's bits (`SeeThroughView.bitsFor`): for the picture's own camera, or (`own` false) every live slot whose subject it is not. */
  bitsFor(object: THREE.Object3D, own: boolean): number {
    const m = this.self.get(object);
    const slots = m !== undefined && m.frame === this.o.frame ? this.live & ~m.bits : this.live;
    if (slots === 0 || !own) return slots;
    return this.drawState(object, slots).bits;
  }

  /** A draw's fade as each slot's occluder as a whole, as last worked out with its bits (null: none yet). */
  wholeOf(object: THREE.Object3D): THREE.Vector4 | null {
    return this.draws.get(object)?.whole ?? null;
  }

  /** A draw's bits and whole-draw fades, worked out once a frame for the picture's camera (the fades eased then). */
  private drawState(object: THREE.Object3D, slots: number): DrawState {
    const { mask, members, frame } = this.o;
    let st = this.draws.get(object);
    if (st !== undefined && st.frame === frame) return st;
    // A draw not drawn last frame takes its fades as they stand now: nothing eased while it was out of view.
    const fresh = st === undefined || st.frame !== frame - 1;
    this.ensureFilled();
    const pieces = object.userData[SEE_THROUGH_MEMBERS_KEY] !== undefined;
    if (pieces) members.drawn(object, frame);
    // Drawn last frame, settled, unmoved and the picture's inputs as they were: the same bits (most draws, most frames).
    if (!fresh && !st!.easing && st!.inputs === this.inputs && st!.slots === slots && st!.matrix.equals(object.matrixWorld) && st!.geometry === (object as THREE.Mesh).geometry) {
      st!.frame = frame;
      return st!;
    }
    if (st === undefined) {
      st = { frame, bits: 0, whole: new THREE.Vector4(), inputs: -1, slots: 0, matrix: new THREE.Matrix4(), geometry: null, easing: false };
      this.draws.set(object, st);
    }
    st.frame = frame;
    st.inputs = this.inputs;
    st.slots = slots;
    st.matrix.copy(object.matrixWorld);
    st.geometry = (object as THREE.Mesh).geometry;
    st.easing = false;
    const roomDraw = object.userData[SEE_THROUGH_ROOM_DRAW_KEY] === true;
    const sphere = drawSphere(object);
    // The sphere's centre in view space, once for every slot.
    const view = sphere !== null && this.camera !== null && this.filled === frame ? _c.copy(sphere.center).applyMatrix4(this.camera.matrixWorldInverse) : null;
    let bits = 0;
    for (let k = 0; k < this.count; k++) {
      const sl = this.slots[k];
      let target = 0;
      if (((slots >> k) & 1) === 1 && sl !== null && sl !== undefined) {
        const at = this.first + k;
        // Cut-away's columns reach any draw (a voxel world's, and a placed model: a lamp on the storey above goes with its
        // floor), anywhere on screen while the slot cuts.
        if (mask.cuts(at) && this.cutFades.getComponent(k) > 0 && (sphere === null || mask.meetsCut(at, sphere.center, sphere.radius + BOUNDS_MARGIN))) bits |= SEE_THROUGH_CUT_CELL_BIT;
        if (roomDraw) {
          // A voxel world's draw: only the cells its world chose, never as a whole: thinned where its bounds may meet the
          // slot's circle.
          if (sphere === null || (mask.meetsSphere(at, sphere.center, sphere.radius + BOUNDS_MARGIN) && (view === null ? this.mayFadeSphere(sphere, k) : mayFade(view, sphere.radius + BOUNDS_MARGIN + DRAW_GRAIN, this.packs[k]!)))) bits |= SEE_THROUGH_CELL_BIT;
        } else if (sphere === null) {
          target = pieces ? 0 : 1;
        } else if (view === null ? this.mayFadeSphere(sphere, k) : mayFade(view, sphere.radius + BOUNDS_MARGIN + DRAW_GRAIN, this.packs[k]!)) {
          const r = sphere.radius + BOUNDS_MARGIN;
          if (!pieces && sl.vol.meetsSphere(sphere.center, r + DRAW_GRAIN)) target = 1;
          for (let j = 0; j < this.boxCount[k]!; j++) {
            const lo = this.boxes[(k * SEE_THROUGH_OCCLUDERS + j) * 2]!;
            const hi = this.boxes[(k * SEE_THROUGH_OCCLUDERS + j) * 2 + 1]!;
            _lo.set(lo.x, lo.y, lo.z);
            _hi.set(hi.x, hi.y, hi.z);
            if (sphereMeetsBox(sphere.center, r + lo.w, _lo, _hi)) bits |= seeThroughBoxBit(k, j);
          }
        }
      }
      const f = st.whole.getComponent(k);
      const next = fresh ? target : target > f ? Math.min(target, f + this.step) : Math.max(target, f - this.step);
      st.whole.setComponent(k, next);
      if (next !== target) st.easing = true;
      if (next > 0) bits |= 1 << k;
    }
    for (let k = this.count; k < SEE_THROUGH_SUBJECTS; k++) st.whole.setComponent(k, 0);
    st.bits = bits;
    return st;
  }

  /** Whether any point of a world sphere may fade for slot `k` at all (its circle, depth reach and half height; the packs filled for the picture's camera). */
  private mayFadeSphere(sphere: THREE.Sphere, k: number): boolean {
    if (this.camera === null || this.ensureFilled() <= k) return true;
    _c.copy(sphere.center).applyMatrix4(this.camera.matrixWorldInverse);
    return mayFade(_c, sphere.radius + BOUNDS_MARGIN + DRAW_GRAIN, this.packs[k]!);
  }

  /** The packs filled once per frame (whichever uniform or draw asks first); the slots in use. */
  ensureFilled(): number {
    return this.filled === this.o.frame && this.live !== 0 ? this.count : this.fill();
  }

  /** Fill the packs for the picture's camera; the number of slots in use. */
  fill(): number {
    const { camera } = this;
    if (camera === null || this.live === 0) return 0;
    this.filled = this.o.frame;
    for (let i = 0; i < this.count; i++) {
      const sl = this.slots[i];
      const p = this.packs[i]!;
      if (sl === null || sl === undefined || sl.fade <= 0) {
        p.shape.w = 0;
        continue;
      }
      const t = sl.fade;
      packSubject(camera, sl.ext, this.s, t * t * (3 - 2 * t) * this.s.maxFade, p);
    }
    this.perspective = circleRect(this.packs, this.count, this.rect) ? 1 : 0;
    this.noteInputs(camera);
    return this.count;
  }

  /**
   * Bump {@link inputs} when what the draws' bits are worked out from moved past what their tests allow for
   * ({@link DRAW_GRAIN}): the eye or a subject moved half the grain from where they stood then, the camera turned
   * or its projection, the settings, the slots in use or a box changed (a box's fade alone does not count).
   */
  private noteInputs(camera: THREE.Camera): void {
    const a = this.lastInputs;
    const cells = this.o.mask.version(this.first, SEE_THROUGH_SUBJECTS);
    let changed = false;
    let i = 0;
    const same = (v: number): void => {
      if (a[i++] !== v) changed = true;
    };
    const near = (v: number): void => {
      if (!(Math.abs(a[i++]! - v) <= DRAW_GRAIN / 2)) changed = true;
    };
    const e = camera.matrixWorld.elements;
    near(e[12]!);
    near(e[13]!);
    near(e[14]!);
    // The view's direction and up: a turn of about half a degree.
    for (const k of [4, 5, 6, 8, 9, 10]) if (!(Math.abs(a[i++]! - e[k]!) <= TURN_GRAIN)) changed = true;
    for (const v of camera.projectionMatrix.elements) same(v);
    same(this.count);
    same(this.live);
    for (const k of SETTING_KEYS) same(this.s[k]);
    for (let k = 0; k < SEE_THROUGH_SUBJECTS; k++) {
      const ext = this.slots[k]?.ext;
      near(ext?.centre.x ?? 0);
      near(ext?.centre.y ?? 0);
      near(ext?.centre.z ?? 0);
      near(ext?.feet ?? 0);
      near(ext?.height ?? 0);
      near(ext?.radius ?? 0);
      same(this.boxCount[k]!);
    }
    for (let j = 0; j < this.boxes.length; j++) {
      const v = this.boxes[j]!;
      same(v.x);
      same(v.y);
      same(v.z);
      // The max's fourth is its fade.
      if (j % 2 === 0) same(v.w);
      else i += 1;
    }
    same(cells);
    // Whether each slot cuts (its cut fade alone does not count).
    for (let k = 0; k < SEE_THROUGH_SUBJECTS; k++) same(this.cutFades.getComponent(k) > 0 ? 1 : 0);
    if (!changed) return;
    this.inputs += 1;
    // Where things stood for the draws worked out from now on.
    i = 0;
    const put = (v: number): void => void (a[i++] = v);
    for (const k of [12, 13, 14, 4, 5, 6, 8, 9, 10]) put(e[k]!);
    for (const v of camera.projectionMatrix.elements) put(v);
    put(this.count);
    put(this.live);
    for (const k of SETTING_KEYS) put(this.s[k]);
    for (let k = 0; k < SEE_THROUGH_SUBJECTS; k++) {
      const ext = this.slots[k]?.ext;
      for (const v of [ext?.centre.x ?? 0, ext?.centre.y ?? 0, ext?.centre.z ?? 0, ext?.feet ?? 0, ext?.height ?? 0, ext?.radius ?? 0, this.boxCount[k]!]) put(v);
    }
    for (const v of this.boxes) (put(v.x), put(v.y), put(v.z), put(v.w));
    put(cells);
    for (let k = 0; k < SEE_THROUGH_SUBJECTS; k++) put(this.cutFades.getComponent(k) > 0 ? 1 : 0);
  }
}
