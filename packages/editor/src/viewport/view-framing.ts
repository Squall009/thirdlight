/**
 * Moving the Scene view's camera onto things: going to the chosen objects
 * (F) or the whole level (Home), framing an object or a box from the present
 * heading in the part of the view the editor's panels leave, the working view
 * an edit mode enters with, and coming back to where the view last stood in
 * the project.
 *
 * Browser-only (three.js, the scene adapter).
 */
import type { SceneAdapter } from '@thirdlight/three-adapter';
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { ProjectedEntity } from '../session/projection';
import type { ViewMemory } from '../session/view-memory';
import { showsSprite } from './entity-overlays';
import { ENTRY_LEVEL_DEG, FRAME_OBJECT_RADIUS_MIN, FRAME_RADIUS_MIN, framePose, levelBox, NO_INSETS, viewPitchDeg, viewShowsBox, type FrameBox, type FrameHow, type FrameInsets } from './frame-view';
import type { SceneQueries } from './scene-queries';

/**
 * The share of the view's height a working view (an edit mode entered) keeps
 * above the horizon: it looks down obliquely, so relief reads, with the sky
 * in the top of the picture (about 20° down with the editor's 50° lens).
 */
export const WORK_VIEW_SKY = 0.12;

type LocalBox = { min: readonly number[]; max: readonly number[] };

/** Where the camera is and the point it orbits. */
export interface ViewPose {
  readonly position: readonly [number, number, number];
  readonly target: readonly [number, number, number];
}

export interface ViewFramingHost {
  readonly adapter: () => SceneAdapter;
  readonly camera: THREE.PerspectiveCamera;
  readonly orbit: OrbitControls;
  readonly queries: SceneQueries;
  /** The box (world metres) round what an object stands for but does not draw itself: a structure's cells; null: none. */
  readonly cellsOf: (id: string) => THREE.Box3 | null;
  /** The box (world metres) round a voxel world's land; null: not open, or none known yet. */
  readonly landOf: (world: string) => THREE.Box3 | null;
  /** Every object in the view, by id. */
  readonly synced: ReadonlyMap<string, ProjectedEntity>;
  /** Where the view last stood in this project. */
  readonly memory: Pick<ViewMemory, 'view' | 'moved'>;
  readonly requestRender: () => void;
}

function box3(b: LocalBox): THREE.Box3 {
  return new THREE.Box3(new THREE.Vector3(...(b.min as [number, number, number])), new THREE.Vector3(...(b.max as [number, number, number])));
}

export class ViewFraming {
  /** What covers the view's sides (an editor's open panels): frames fit and centre in the rest. */
  private insets: (() => FrameInsets) | null = null;
  private inScene_ = false;

  constructor(private readonly host: ViewFramingHost) {}

  /** The view stands in the scene: the level is open, and no edit mode has the view on a stage of its own. Only there is its place remembered. */
  get inScene(): boolean {
    return this.inScene_;
  }

  /** The view as it is now. */
  pose(): ViewPose {
    const { camera, orbit } = this.host;
    return { position: [camera.position.x, camera.position.y, camera.position.z], target: [orbit.target.x, orbit.target.y, orbit.target.z] };
  }

  setPose(pose: ViewPose): void {
    const { camera, orbit, requestRender } = this.host;
    camera.position.set(...pose.position);
    orbit.target.set(...pose.target);
    orbit.update();
    requestRender();
  }

  /** The level's first look: where the view last stood in the project, or the level as a whole. */
  openLevel(entities: readonly ProjectedEntity[]): void {
    this.frameAll(entities);
    const kept = this.host.memory.view();
    if (kept !== null) this.setPose(kept);
    this.inScene_ = true;
  }

  /** Leave the scene for a stage of its own; what is returned brings the view back to where it was. */
  leaveScene(): () => void {
    const before = this.pose();
    this.inScene_ = false;
    return () => {
      this.inScene_ = true;
      this.setPose(before);
    };
  }

  /** The view moved. */
  moved(): void {
    if (this.inScene_) this.host.memory.moved(this.pose());
  }

  /** The view reaches well past what it looks at, and as far as it did: going closer to one thing keeps the horizon. */
  private seeAsFarAs(distance: number): void {
    const { camera } = this.host;
    if (camera.far >= distance * 10) return;
    camera.far = distance * 10;
    camera.updateProjectionMatrix();
  }

  /** What covers the view's sides (an editor's open panels): frames fit and centre in the rest. */
  setInsets(read: (() => FrameInsets) | null): void {
    this.insets = read;
  }

  /** The box round what an object draws (`drawn`) or stands for: a structure's cells, a voxel world's land. */
  private shownBox(id: string, drawn: ReadonlyMap<string, THREE.Box3>): THREE.Box3 {
    const { cellsOf, landOf, synced } = this.host;
    const box = new THREE.Box3();
    const world = (synced.get(id)?.components['voxelWorld'] as { world?: string } | undefined)?.world;
    for (const part of [drawn.get(id), cellsOf(id), world === undefined ? null : landOf(world)]) if (part) box.union(part);
    return box;
  }

  /**
   * Go to objects the way the view looks now, near enough that all of them, with what is under them, fill what the
   * panels leave of it. One that shows nothing of itself (a spawn, a light) is the place it is at, with some room
   * round it. False: none of them is in the scene.
   */
  goTo(ids: readonly string[]): boolean {
    const { adapter, queries } = this.host;
    adapter().sync?.();
    const families = queries.subtreesOf(ids);
    const drawn = queries.boxesOf(new Set(families.flat()));
    const all = new THREE.Box3();
    let radiusMin = FRAME_OBJECT_RADIUS_MIN;
    ids.forEach((id, i) => {
      const box = new THREE.Box3();
      for (const member of families[i]!) box.union(this.shownBox(member, drawn));
      const at = box.isEmpty() ? queries.worldOf(id) : null;
      if (at !== null) {
        box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(at));
        radiusMin = FRAME_RADIUS_MIN;
      }
      all.union(box);
    });
    if (all.isEmpty()) return false;
    this.fitBox(all, { radiusMin, anyPitch: true });
    return true;
  }

  /** The whole level from the way the view faces, looking down at it: all that its objects draw or stand for, or, when none of them shows anything, where they are. */
  goToLevel(): void {
    const { adapter, queries, synced } = this.host;
    adapter().sync?.();
    const drawn = queries.boxesOf(synced.keys());
    const all = new THREE.Box3();
    for (const id of synced.keys()) all.union(this.shownBox(id, drawn));
    if (all.isEmpty()) this.goTo([...synced.keys()]);
    else this.fitBox(all);
  }

  /** Frame an object from the current view direction: `localBox` (its own frame) or else the meshes it draws. */
  frameEntity(id: string, localBox?: LocalBox): boolean {
    const { queries } = this.host;
    this.host.adapter().sync?.();
    const world = queries.worldOf(id);
    if (world === null) return false;
    const box = localBox !== undefined ? box3(localBox).applyMatrix4(world) : queries.boundsOf(queries.subtreeIds(id), () => true);
    this.fitBox(box.isEmpty() ? box.expandByPoint(new THREE.Vector3().setFromMatrixPosition(world)) : box);
    return true;
  }

  /**
   * A working view of part of an object (an edit mode entered): looking down
   * from the present heading, the horizon {@link WORK_VIEW_SKY} of the view
   * below its top, onto the middle of `localBox` (its own frame) — on the
   * ground there when the object is a terrain — near enough that the box's
   * width fills the view. With `keepIf` (the object's whole box, its own
   * frame) a view already aimed inside its footprint is left as it is: the
   * user framed what to work on. True once settled (false: the object is not
   * drawn yet).
   */
  frameWorkArea(id: string, localBox: LocalBox, keepIf: LocalBox | null = null): boolean {
    const { adapter, camera, orbit } = this.host;
    adapter().sync?.();
    const world = this.host.queries.worldOf(id);
    if (world === null) return false;
    const boxOf = (b: LocalBox): THREE.Box3 => box3(b).applyMatrix4(world);
    const box = boxOf(localBox);
    const center = box.getCenter(new THREE.Vector3());
    const span = Math.max(2, box.max.x - box.min.x, box.max.z - box.min.z);
    const heading = camera.position.clone().sub(orbit.target).setY(0);
    if (heading.lengthSq() < 1e-6) heading.set(0, 0, 1);
    heading.normalize();
    const half = Math.tan((camera.fov * Math.PI) / 360);
    const pitch = Math.atan((1 - 2 * WORK_VIEW_SKY) * half);
    const distance = span / 2 / half;
    if (keepIf !== null) {
      const whole = boxOf(keepIf);
      const t = orbit.target;
      const margin = 1;
      const aimed = t.x >= whole.min.x - margin && t.x <= whole.max.x + margin && t.z >= whole.min.z - margin && t.z <= whole.max.z + margin;
      if (aimed && viewPitchDeg(camera.position.toArray(), t.toArray()) >= ENTRY_LEVEL_DEG) return true;
    }
    const dir = heading.multiplyScalar(Math.cos(pitch)).setY(Math.sin(pitch));
    orbit.target.copy(center);
    camera.position.copy(center).addScaledVector(dir, distance);
    this.seeAsFarAs(distance);
    orbit.update();
    this.host.requestRender();
    return true;
  }

  /**
   * The side view of a plane: the camera on the plane's normal (+Z for a Z
   * plane, +X for an X plane, so the plane's x runs to the right), level,
   * looking back across it at the point it orbited, moved onto the plane, from
   * the same distance. The view's lens stays perspective.
   */
  sideView(plane: { axis: 'x' | 'z'; origin: number }): void {
    const { camera, orbit, requestRender } = this.host;
    const distance = Math.max(2, camera.position.distanceTo(orbit.target));
    const t = orbit.target.clone();
    if (plane.axis === 'z') t.z = plane.origin;
    else t.x = plane.origin;
    orbit.target.copy(t);
    camera.position.copy(t).add(plane.axis === 'z' ? new THREE.Vector3(0, 0, distance) : new THREE.Vector3(distance, 0, 0));
    orbit.update();
    requestRender();
  }

  /**
   * How far a pixel's drag slides a side view (metres, at the point it orbits), as the orbit controls slide any view;
   * null: the view is none. A side view looks level and straight along X or Z: `sideView` puts it so, and no hand does.
   */
  sideStep(): number | null {
    const { camera, orbit } = this.host;
    const look = orbit.target.clone().sub(camera.position);
    const distance = look.length();
    if (Math.max(Math.abs(look.y), Math.min(Math.abs(look.x), Math.abs(look.z))) > 1e-4 * distance) return null;
    return (2 * distance * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, orbit.domElement?.clientHeight ?? 1);
  }

  /** The level's objects from the current view direction, by where they stand (their models may still be loading), without a sea or a plain round them all (`levelBox`). */
  private frameAll(entities: readonly ProjectedEntity[]): void {
    const { queries } = this.host;
    this.host.adapter().sync?.();
    const parts: FrameBox[] = [];
    const at = new THREE.Vector3();
    for (const e of entities) {
      if (e.kind !== 'box' && e.kind !== 'model' && !showsSprite(e)) continue; // lights/cameras are markers, not content
      const part = new THREE.Box3();
      const m = queries.worldOf(e.id);
      if (m !== null) part.expandByPoint(at.setFromMatrixPosition(m));
      if (e.kind === 'box') part.union(queries.boundsOf([e.id], () => true));
      if (!part.isEmpty()) parts.push({ min: part.min.toArray(), max: part.max.toArray() });
    }
    const box = levelBox(parts);
    if (box !== null) this.fitBox(box3(box));
  }

  /** Whether the view shows `box` (world metres) sensibly: from outside and above it, looking down at it (`viewShowsBox`). */
  viewShows(box: LocalBox): boolean {
    const { camera, orbit } = this.host;
    return viewShowsBox({ min: box.min as [number, number, number], max: box.max as [number, number, number] }, camera.position.toArray(), orbit.target.toArray(), camera.fov, camera.aspect);
  }

  /** The camera outside `box`, looking at it whole in the part of the view the panels leave (`framePose`: the view's heading, a pitch looking down). */
  private fitBox(box: THREE.Box3, how: FrameHow = {}): void {
    const { camera, orbit } = this.host;
    const pose = framePose({ min: box.min.toArray(), max: box.max.toArray() }, camera.position.toArray(), orbit.target.toArray(), camera.fov, camera.aspect, this.insets?.() ?? NO_INSETS, how);
    this.seeAsFarAs(pose.distance);
    this.setPose(pose);
  }

  /** Frame a box in world metres. */
  frameBox(box: LocalBox): void {
    this.fitBox(box3(box));
  }

  /** An object's box in world metres: `localBox` (its own frame) through its transform, else the meshes it draws (null: none). */
  worldBoxOf(id: string, localBox?: LocalBox): { min: number[]; max: number[] } | null {
    const { queries } = this.host;
    const world = queries.worldOf(id);
    if (world === null) return null;
    const box = localBox !== undefined ? box3(localBox).applyMatrix4(world) : queries.boundsOf(queries.subtreeIds(id), () => true);
    return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
  }

  /** Whether the object, or one under it, still waits for its model: its box is not the whole one before. */
  awaitsModels(id: string): boolean {
    return this.host.queries.awaitsModels(id);
  }

  /** The box in world metres of all that these objects and those under them draw (null: nothing). */
  worldBoxOfAll(ids: readonly string[]): { min: number[]; max: number[] } | null {
    const { adapter, queries } = this.host;
    adapter().sync?.();
    const box = queries.boundsOf(queries.subtreesOf(ids).flat(), () => true);
    return box.isEmpty() ? null : { min: box.min.toArray(), max: box.max.toArray() };
  }
}
