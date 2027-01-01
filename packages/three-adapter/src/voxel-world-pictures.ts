/**
 * The pictures a page's voxel worlds are shown in: the scene adapter names them before each frame, the first one
 * first, with their cameras as they are drawn. Every world is drawn once, its near ground put into the pictures it is
 * near in (voxel-near-parts.ts), and what goes by where somebody looks from goes by all of their eyes.
 */
import * as THREE from 'three';

import type { VoxelChunkView } from './voxel-chunk-view';
import type { PictureEye } from './voxel-fluid-handover';
import { pictureSight, sharperSight, sightView, type PictureSight, type SightView } from './voxel-material-sight';
import type { WorldPicture } from './voxel-near-parts';

/** What is asked of a world's draws here (`shared`: a structure grid's, whose world has the ground round every view). */
interface ShownWorld {
  readonly view: Pick<VoxelChunkView, 'shown' | 'pieces' | 'far' | 'gases'>;
  readonly shared: boolean;
}

export class WorldPictures {
  /** The pictures and their cameras (none: the page names none, and has the one its `eye` is of). */
  private now: readonly WorldPicture[] = [];
  private cameras: readonly THREE.Camera[] = [];
  /** The cameras of those beside the first. */
  further: readonly THREE.Camera[] = [];
  /** Stands where the first is seen from. */
  private readonly first = new THREE.Camera();
  private readonly viewScratch: SightView[] = [];

  constructor(
    private readonly worlds: ReadonlyMap<string, ShownWorld>,
    /** Where the first is seen from (metres; null: no camera yet). */
    private readonly eye: () => readonly number[] | null,
  ) {}

  /** The pictures drawn from now on. */
  seen(pictures: readonly WorldPicture[]): void {
    if (pictures !== this.now) {
      this.now = pictures;
      this.cameras = pictures.map((p) => p.camera);
      this.further = this.cameras.slice(1);
    }
    for (const w of this.worlds.values()) this.show(w.view);
  }

  /** A world's draws in the pictures there are. */
  show(view: ShownWorld['view']): void {
    if (this.now.length === 0) return;
    view.shown.seat(this.now);
    view.pieces.look(this.cameras);
  }

  /** Where the pictures are seen from (none: no camera yet), the first's first. */
  eyes(): PictureEye[] {
    const at = this.eye();
    if (at === null) return [];
    return [{ slot: 0, at }, ...this.now.slice(1).map(({ slot, camera }) => ({ slot, at: camera.position.toArray() }))];
  }

  /** How sharp they show what is drawn, by how near it is (null: nothing says: no picture is named, or one shows near and far alike). */
  sight(): PictureSight | null {
    const [first, ...further] = this.now.map((p) => pictureSight(p.camera.projectionMatrix.elements, p.lines ?? 0));
    return first === undefined ? null : further.reduce(sharperSight, first);
  }

  /** Perspective sight views with camera orientation and eye position (null when empty or any view is non-perspective). */
  sightViews(): readonly SightView[] | null {
    const { now, viewScratch } = this;
    if (now.length === 0) return null;
    const at = this.eye();
    viewScratch.length = 0;
    for (let i = 0; i < now.length; i += 1) {
      const p = now[i]!;
      p.camera.updateMatrixWorld();
      const v = sightView(p.camera.projectionMatrix.elements, p.camera.matrixWorld.elements, p.lines ?? 0, i === 0 && at !== null ? at : undefined);
      if (v === null) return null;
      viewScratch.push(v);
    }
    return viewScratch;
  }

  /** Cameras that stand where the pictures are seen from (none: no camera yet), the first's first: the further ones' are their own. */
  seats(): readonly THREE.Camera[] {
    const at = this.eye();
    if (at === null) return [];
    this.first.position.set(at[0]!, at[1]!, at[2]!);
    this.first.updateMatrixWorld();
    return [this.first, ...this.further];
  }

  /** The picture `camera` sees is drawn next: the far fog begins where its own density window ends. */
  enter(camera: THREE.Camera): void {
    for (const w of this.worlds.values()) if (!w.shared) w.view.far.media.gas?.outside(w.view.gases.windowBox(camera));
  }

  /** Whether there is a world to show in them. */
  get any(): boolean {
    return this.worlds.size > 0;
  }

  /** Whether each has the ground round its own view: one just added has none at first. A picture alone waits for nothing. */
  get grounded(): boolean {
    if (this.now.length < 2) return true;
    for (const w of this.worlds.values()) if (!w.shared && !w.view.far.cover.everywhere) return false;
    return true;
  }
}
