/**
 * The world map: a mode of the Scene view's camera, not a second view. Open,
 * the camera rises to show the open worlds' whole extent from above
 * (world-map-pose.ts), its near and far planes follow it, and the worlds let
 * their near fields go and draw from their far nodes selected from the
 * camera (the view's worker, `map`), so nothing of level 0 is asked from up
 * there. The orbit controls pan by a drag across the ground and zoom by the
 * wheel toward the cursor, kept over the extent; they never turn the map.
 *
 * Markers are drawn over it from what the view already holds
 * (world-map-markers.ts): structure footprints, water bodies, fog boxes,
 * stamped props and the large-plant tiles read, each kind switchable, named
 * under the pointer; a click on one selects its object. A click elsewhere,
 * or a typed place, jumps: the orbit target to the ground there (the far
 * nodes drawn, walked by the worker), the camera to a working view of it,
 * the map closed and the near ring streaming round the new target. Closed
 * without a jump, the view goes back to where it was. Nothing is stored.
 *
 * Browser-only (three.js, the DOM).
 */
import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { ProjectedEntity } from '../session/projection';
import { aimAtPointer } from './scene-queries';
import type { SceneVoxels } from './scene-voxels';
import { CLICK_SLOP_PX, type SceneTool } from './tool-input';
import { ALL_MAP_MARKERS, MAP_MARKER_KINDS, mapMarkerLines, mapMarkers, markerCounts, pickMapMarker, type MapMarker, type MapMarkerKind } from './world-map-markers';
import { clampToExtent, mapJumpPose, mapPlanes, mapPose, mapZoomRange, type MapExtent, type MapPose } from './world-map-pose';

/** What the map reads of its Scene view. */
export interface WorldMapHost {
  readonly camera: () => THREE.PerspectiveCamera;
  readonly orbit: () => OrbitControls;
  readonly canvas: () => HTMLCanvasElement;
  readonly overlay: THREE.Object3D;
  readonly voxels: () => SceneVoxels;
  readonly projected: () => readonly ProjectedEntity[];
  /** An object's world position (null: not drawn). */
  readonly positionOf: (id: string) => readonly [number, number, number] | null;
  /** Whether an object is static by its effective flag. */
  readonly staticOf: (id: string) => boolean;
  /** Selects an object (a click on its marker). */
  readonly select: (id: string) => void;
  /** The view's own icons and light ranges shown or not (the markers stand in for them while the map is open). */
  readonly helpers?: (shown: boolean) => void;
  readonly requestRender: () => void;
}

/** The map as the editor's panel shows it. */
export interface WorldMapState {
  readonly open: boolean;
  /** Why it did not open (null: it did, or was not asked). */
  readonly refused: string | null;
  readonly shown: Readonly<Record<MapMarkerKind, boolean>>;
  readonly counts: Readonly<Record<MapMarkerKind, number>>;
  /** The marker under the pointer and where (canvas pixels). */
  readonly hover: { readonly name: string; readonly kind: MapMarkerKind; readonly x: number; readonly y: number } | null;
}

/** The metres along a ray where it enters and leaves a box (null: it misses it). */
export function rayThroughBox(o: THREE.Vector3, d: THREE.Vector3, box: MapExtent): [number, number] | null {
  let t0 = 0;
  let t1 = Infinity;
  const os = [o.x, o.y, o.z];
  const ds = [d.x, d.y, d.z];
  for (let a = 0; a < 3; a++) {
    if (Math.abs(ds[a]!) < 1e-12) {
      if (os[a]! < box.min[a]! || os[a]! > box.max[a]!) return null;
      continue;
    }
    const ta = (box.min[a]! - os[a]!) / ds[a]!;
    const tb = (box.max[a]! - os[a]!) / ds[a]!;
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
  }
  return t0 <= t1 ? [t0, t1] : null;
}

/** Each kind's colour on the map. */
export const MAP_MARKER_COLOURS: Readonly<Record<MapMarkerKind, number>> = Object.freeze({ structure: 0xffb347, water: 0x4aa8ff, fog: 0xd8dde3, prop: 0xff5a5a, plants: 0x5ad16a });
/** Drawn after the scene and the other overlays. */
const ORDER = 1100;
/** The share of the view's distance the camera moves before the worker is told the new eye (the far nodes' error barely changes under it). */
const EYE_MOVE_SHARE = 0.02;
/** The share a pixel's ground changes by before the markers' lines are made again. */
const REDRAW_SHARE = 0.1;

type Saved = { position: THREE.Vector3; target: THREE.Vector3; near: number; far: number; orbit: Pick<OrbitControls, 'enableRotate' | 'screenSpacePanning' | 'zoomToCursor' | 'minDistance' | 'maxDistance'> & { buttons: OrbitControls['mouseButtons'] } };

export class WorldMap {
  /** The input it takes while open: a click jumps or selects; drags and the wheel are the orbit controls'. */
  readonly tool: SceneTool;
  private saved: Saved | null = null;
  private extent: MapExtent | null = null;
  private fit = 0;
  private shown: Record<MapMarkerKind, boolean> = { ...ALL_MAP_MARKERS };
  private markers: MapMarker[] = [];
  private markersKey = '';
  /** The projection the markers were made from. */
  private lastEntities: readonly ProjectedEntity[] | null = null;
  private drawnAt = { mpp: 0, key: '' };
  private readonly group = new THREE.Group();
  private eyeSent: THREE.Vector3 | null = null;
  private down: { x: number; y: number } | null = null;
  private hover: WorldMapState['hover'] = null;
  private refused: string | null = null;
  private readonly listeners = new Set<(s: WorldMapState) => void>();
  /** Clicks made: a jump's walk answering after a later click is dropped. */
  private clicks = 0;

  constructor(private readonly host: WorldMapHost) {
    this.group.name = 'world-map-markers';
    host.overlay.add(this.group);
    this.tool = {
      name: 'world-map',
      armed: () => this.saved !== null,
      pointerDown: (e) => {
        if (this.saved !== null) this.down = { x: e.clientX, y: e.clientY };
        return null;
      },
      pointerMove: (e) => {
        if (this.saved !== null) this.hoverAt(e.clientX, e.clientY);
        return false;
      },
      pointerUp: (e) => {
        const d = this.down;
        this.down = null;
        if (this.saved === null || d === null || e.button !== 0 || Math.hypot(e.clientX - d.x, e.clientY - d.y) > CLICK_SLOP_PX) return null;
        this.clicked(e.clientX, e.clientY);
        return 'pass';
      },
      doubleClick: () => this.saved !== null,
      leave: () => this.setHover(null),
      cancel: () => {
        if (this.saved === null) return false;
        this.close();
        return true;
      },
    };
  }

  get isOpen(): boolean {
    return this.saved !== null;
  }

  /** Told of every change of the map's state (opened, closed, a kind switched, the marker under the pointer); returns the unsubscribe. */
  listen(fn: (s: WorldMapState) => void): () => void {
    this.listeners.add(fn);
    fn(this.state());
    return () => this.listeners.delete(fn);
  }

  state(): WorldMapState {
    return { open: this.saved !== null, refused: this.refused, shown: { ...this.shown }, counts: markerCounts(this.markers), hover: this.hover };
  }

  /** Opens or closes the map; true when it is in that state now (it does not open over no world: `refused` says why). */
  set(on: boolean): boolean {
    if (on === (this.saved !== null)) return true;
    if (!on) {
      this.close();
      return true;
    }
    const { extent } = this.host.voxels().mapInput();
    if (extent === null) {
      this.refused = 'no voxel world is drawn in this scene yet';
      this.emit();
      return false;
    }
    const camera = this.host.camera();
    const orbit = this.host.orbit();
    this.saved = { position: camera.position.clone(), target: orbit.target.clone(), near: camera.near, far: camera.far, orbit: { enableRotate: orbit.enableRotate, screenSpacePanning: orbit.screenSpacePanning, zoomToCursor: orbit.zoomToCursor, minDistance: orbit.minDistance, maxDistance: orbit.maxDistance, buttons: { ...orbit.mouseButtons } } };
    this.refused = null;
    this.extent = extent;
    const pose = mapPose(extent, camera.fov, camera.aspect);
    this.fit = pose.distance;
    const zoom = mapZoomRange(pose.distance);
    // A drag pans across the ground; nothing turns the map.
    orbit.enableRotate = false;
    orbit.screenSpacePanning = false;
    orbit.zoomToCursor = true;
    orbit.minDistance = zoom.min;
    orbit.maxDistance = zoom.max;
    orbit.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    this.place(pose);
    this.host.helpers?.(false);
    this.host.voxels().mapEye([pose.position[0], pose.position[1], pose.position[2]]);
    this.eyeSent = camera.position.clone();
    this.markersKey = '';
    this.frame();
    this.emit();
    return true;
  }

  /** A kind of marker on or off. */
  setShown(kind: MapMarkerKind, on: boolean): void {
    if (this.shown[kind] === on) return;
    this.shown = { ...this.shown, [kind]: on };
    this.drawnAt.key = '';
    this.host.requestRender();
    this.emit();
  }

  /** Jumps to a typed place (x, z metres): the ground there as the far nodes drawn give it (none: the map stays, saying so). */
  goTo(x: number, z: number): void {
    const e = this.extent;
    if (this.saved === null || e === null) return;
    const top = e.max[1] + 1;
    this.landOn(new THREE.Vector3(x, top, z), new THREE.Vector3(0, -1, 0), top - e.min[1] + 1);
  }

  /**
   * Once a frame while open (before the frame is drawn): the target kept over the extent, the planes round what can
   * be drawn, the worker told of the camera once it moved its share, and the markers made again when what they show
   * or the ground a pixel covers changed.
   */
  frame(): void {
    const e = this.extent;
    if (this.saved === null || e === null) return;
    const camera = this.host.camera();
    const orbit = this.host.orbit();
    const t = orbit.target;
    const kept = clampToExtent([t.x, t.y, t.z], e);
    if (kept[0] !== t.x || kept[2] !== t.z) {
      const shift = new THREE.Vector3(kept[0] - t.x, 0, kept[2] - t.z);
      t.add(shift);
      camera.position.add(shift);
    }
    const planes = mapPlanes([camera.position.x, camera.position.y, camera.position.z], e);
    if (Math.abs(planes.near - camera.near) > camera.near * 0.01 || Math.abs(planes.far - camera.far) > camera.far * 0.01) {
      camera.near = planes.near;
      camera.far = planes.far;
      camera.updateProjectionMatrix();
    }
    const distance = camera.position.distanceTo(t);
    if (this.eyeSent === null || camera.position.distanceTo(this.eyeSent) > distance * EYE_MOVE_SHARE) {
      this.eyeSent = camera.position.clone();
      this.host.voxels().mapEye([camera.position.x, camera.position.y, camera.position.z]);
    }
    const input = this.host.voxels().mapInput();
    const entities = this.host.projected();
    const key = `${entities.length}|${JSON.stringify(input.structures.map((s) => [s.id, s.place.position, s.place.yawRad]))}|${input.plantTiles.map((p) => `${p.tile.join(',')}:${p.count}`).join(';')}`;
    if (key !== this.markersKey || entities !== this.lastEntities) {
      this.lastEntities = entities;
      this.markersKey = key;
      this.markers = mapMarkers({ entities, positionOf: this.host.positionOf, staticOf: this.host.staticOf, structures: input.structures, plantTiles: input.plantTiles });
      this.drawnAt.key = '';
      this.emit();
    }
    const h = Math.max(1, this.host.canvas().clientHeight || this.host.canvas().height);
    const mpp = (2 * distance * Math.tan((camera.fov * Math.PI) / 360)) / h;
    if (this.drawnAt.key !== key || Math.abs(mpp - this.drawnAt.mpp) > this.drawnAt.mpp * REDRAW_SHARE) this.draw(mpp, key);
    this.stamp(distance);
  }

  /** What the map shows now, on the view (`data-world-map`: tests and pictures read it). */
  private stamp(distance: number): void {
    const c = this.host.camera();
    const t = this.host.orbit().target;
    const round = (v: number): number => Math.round(v * 10) / 10;
    this.host.canvas().setAttribute('data-world-map', JSON.stringify({ open: true, extent: this.extent, fitM: round(this.fit), pose: { position: c.position.toArray().map(round), target: t.toArray().map(round), near: round(c.near), far: round(c.far), distance: round(distance) }, counts: markerCounts(this.markers), shown: this.shown }));
  }

  private draw(mpp: number, key: string): void {
    this.drawnAt = { mpp, key };
    this.clearLines();
    const lines = mapMarkerLines(this.markers, mpp, this.shown);
    for (const kind of MAP_MARKER_KINDS) {
      if (lines[kind].length === 0) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(lines[kind], 3));
      const m = new THREE.LineBasicMaterial({ color: MAP_MARKER_COLOURS[kind], depthTest: false, depthWrite: false, transparent: true });
      const l = new THREE.LineSegments(g, m);
      l.renderOrder = ORDER;
      l.frustumCulled = false;
      l.name = `world-map-${kind}`;
      this.group.add(l);
    }
  }

  private clearLines(): void {
    for (const c of [...this.group.children]) {
      c.removeFromParent();
      const l = c as THREE.LineSegments;
      l.geometry.dispose();
      (l.material as THREE.Material).dispose();
    }
  }

  /** A world point on the canvas (pixels from its top left; null: behind the camera). */
  private project(p: readonly [number, number, number]): [number, number] | null {
    const camera = this.host.camera();
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(camera);
    if (v.z < -1 || v.z > 1) return null;
    const c = this.host.canvas();
    return [((v.x + 1) / 2) * (c.clientWidth || c.width), ((1 - v.y) / 2) * (c.clientHeight || c.height)];
  }

  private markerAt(clientX: number, clientY: number): MapMarker | null {
    const r = this.host.canvas().getBoundingClientRect();
    return pickMapMarker(this.markers, this.shown, (p) => this.project(p), clientX - r.left, clientY - r.top);
  }

  private hoverAt(clientX: number, clientY: number): void {
    const m = this.markerAt(clientX, clientY);
    const r = this.host.canvas().getBoundingClientRect();
    this.setHover(m === null ? null : { name: m.name, kind: m.kind, x: clientX - r.left, y: clientY - r.top });
  }

  private setHover(h: WorldMapState['hover']): void {
    if (JSON.stringify(h) === JSON.stringify(this.hover)) return;
    this.hover = h;
    this.emit();
  }

  /** A click: on a marker its object is selected; elsewhere the map jumps to the ground under the pointer. */
  private clicked(clientX: number, clientY: number): void {
    const m = this.markerAt(clientX, clientY);
    if (m !== null && m.entity !== null) return this.host.select(m.entity);
    const camera = this.host.camera();
    const ray = new THREE.Raycaster();
    aimAtPointer(ray, camera, clientX, clientY, this.host.canvas().getBoundingClientRect());
    const d = ray.ray.direction.clone();
    // The walk starts where the ray enters the world's box: the map's camera stands above the cells a world can hold.
    const span = rayThroughBox(ray.ray.origin, d, this.extent!);
    if (span === null) return this.noGround();
    this.landOn(ray.ray.origin.clone().addScaledVector(d, span[0]), d, span[1] - span[0]);
  }

  /**
   * Walks a ray (world metres, `within` metres long) through the far nodes drawn and jumps to where it meets them;
   * where it meets none (past the world's edge, a far cache still being built) the map stays open and says so.
   */
  private landOn(o: THREE.Vector3, d: THREE.Vector3, within: number): void {
    const click = ++this.clicks;
    const hit = this.host.voxels().pickHit(o, d, within, false, true);
    if (hit === null) return this.noGround();
    void hit.then((h) => {
      if (click !== this.clicks || this.saved === null) return;
      if (h === null) this.noGround();
      else this.jump(o.clone().addScaledVector(d, h.t));
    });
  }

  private noGround(): void {
    this.refused = 'no ground is drawn there (past the world\'s edge, or its far field is still being built)';
    this.emit();
    this.refused = null;
  }

  /** Lands on `at`: a working view of it, the map closed, the near ring streaming there. */
  private jump(at: THREE.Vector3): void {
    const s = this.saved;
    if (s === null) return;
    const camera = this.host.camera();
    const pose = mapJumpPose([at.x, at.y, at.z], camera.fov, { near: s.near, far: s.far });
    this.close(pose);
  }

  /** Closes the map: the view as it was before it opened (or `pose`, a jump's). */
  private close(pose?: MapPose): void {
    const s = this.saved;
    if (s === null) return;
    this.saved = null;
    const camera = this.host.camera();
    const orbit = this.host.orbit();
    orbit.enableRotate = s.orbit.enableRotate;
    orbit.screenSpacePanning = s.orbit.screenSpacePanning;
    orbit.zoomToCursor = s.orbit.zoomToCursor;
    orbit.minDistance = s.orbit.minDistance;
    orbit.maxDistance = s.orbit.maxDistance;
    orbit.mouseButtons = s.orbit.buttons;
    this.place(pose ?? { position: s.position.toArray() as [number, number, number], target: s.target.toArray() as [number, number, number], near: s.near, far: s.far, distance: s.position.distanceTo(s.target) });
    // The worlds stream round the new target again (the view's next frame tells the worker where it is).
    this.host.voxels().mapEye(null);
    this.host.helpers?.(true);
    this.eyeSent = null;
    this.down = null;
    this.hover = null;
    this.clearLines();
    this.host.canvas().setAttribute('data-world-map', JSON.stringify({ open: false, landed: pose === undefined ? null : { target: pose.target, position: pose.position } }));
    this.emit();
  }

  private place(p: MapPose): void {
    const camera = this.host.camera();
    const orbit = this.host.orbit();
    camera.position.set(p.position[0], p.position[1], p.position[2]);
    orbit.target.set(p.target[0], p.target[1], p.target[2]);
    camera.near = p.near;
    camera.far = p.far;
    camera.updateProjectionMatrix();
    orbit.update();
    this.host.requestRender();
  }

  private emit(): void {
    const s = this.state();
    for (const fn of this.listeners) fn(s);
  }

  dispose(): void {
    this.clearLines();
    this.group.removeFromParent();
    this.listeners.clear();
  }
}
