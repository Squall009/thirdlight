/**
 * One picture of the scene: the canvas it is on, the camera it is seen through, and what the game says of its view.
 *
 * What there is to see is worked out once a frame, however many pictures show it (a split screen has one for each
 * player). What is a picture's own is here, and what each part of the adapter keeps for it goes by its number.
 */
import type { CameraViewInfo, DrawnLens } from '@thirdlight/runtime';

import { AimedCamera, seenOf } from './aimed-camera';
import { CameraSteps } from './camera-steps';
import type { CanvasFit } from './canvas-fit';
import type { EyePlaces } from './eye-places';
import { ViewFarPlane } from './far-depth';
import type { HeldObjects } from './held-objects';
import type { RenderGraph } from './render-graph';
import type { AnyRenderer } from './renderer-factory';
import type { SeenCorner } from './seen-part';
import { EYE, MOST_VIEWS } from './view-cull';
import type { EyeList } from './view-eyes';
import { seesAsView } from './view-hidden';
import type { WorldPicture } from './voxel-near-parts';

export type CameraView = Partial<CameraViewInfo>;

/** What a picture reads of the game's view (each optional: a runtime may lack it). */
export interface PictureRuntime {
  /** The view's name in the simulation (absent: this host names none). */
  readonly viewId?: string;
  /** (`aim`: where the middle of the view lies in the picture, and what is seen of it; absent: in its middle, all of it.) */
  readCameraView?: (p: number[], r: number[]) => (Pick<DrawnLens, 'fovY' | 'near' | 'far' | 'between'> & { readonly aim?: { readonly x: number; readonly y: number; readonly seen?: readonly SeenCorner[] } }) | null;
  setCameraViewport?: (w: number, h: number) => boolean;
  /** The view on screen: the live camera and what it follows, its auto-exposure and where its target is. */
  cameraView?: () => CameraView | null;
  /** What the simulation hides from this view: with what it hides from all, what is held in another one. */
  hiddenEntities?: () => ReadonlySet<string>;
}

/** What of the scene a view is placed by. */
export interface PictureScene {
  readonly docs: Parameters<CameraSteps['follow']>[2];
  readonly graph: RenderGraph;
  readonly held: HeldObjects;
}

export class ScenePicture implements WorldPicture {
  /** The view's camera, posed every frame from the camera brain. */
  readonly camera = new AimedCamera(60, 1, 0.1, 100);
  /** The view on screen this frame (null: the game says nothing of it). */
  view: CameraView | null = null;
  /** The picture's width and height on the page (CSS pixels), and its height in pixels of its own. */
  width = 1;
  height = 1;
  lines = 1;
  /** Nobody sees it now (a split screen shows one picture for everybody): it is not drawn, and keeps what it was drawn with. */
  rests = false;
  /** Frames it was drawn in. */
  drawn = 0;
  /** The canvas's far plane: the lens's, raised to hold the near field's reach. */
  private readonly farPlane = new ViewFarPlane();
  private readonly steps = new CameraSteps();
  /** What is seen of the picture (null: all of it). */
  private outline: readonly SeenCorner[] | null = null;
  private readonly position: number[] = [0, 0, 0];
  private readonly rotation: number[] = [0, 0, 0, 1];
  private readonly reported: [number, number] = [0, 0];

  constructor(
    readonly canvas: CanvasFit,
    private readonly rt: () => PictureRuntime,
    /** Its number: 0 for the first, up to {@link MOST_VIEWS} − 1 (another picture's, once it is gone). */
    readonly slot = 0,
  ) {
    seesAsView(this.camera, slot);
  }

  get name(): string | null {
    return this.rt().viewId ?? null;
  }

  /** What the simulation hides from this view. */
  hidden(): ReadonlySet<string> | undefined {
    return this.rt().hiddenEntities?.();
  }

  /** The view as the runtime's camera brain resolved it (the engine owns the view), interpolated like every transform, and stepped where its camera asks for it. */
  follow(scene: PictureScene): void {
    const rt = this.rt();
    const view = (this.view = rt.cameraView?.() ?? null);
    const { camera, position, rotation } = this;
    const lens = rt.readCameraView?.(position, rotation) ?? null;
    if (lens === null) return;
    camera.position.set(position[0]!, position[1]!, position[2]!);
    camera.quaternion.set(rotation[0]!, rotation[1]!, rotation[2]!, rotation[3]!);
    camera.fov = lens.fovY;
    camera.near = lens.near;
    camera.aim.set(lens.aim?.x ?? 0, lens.aim?.y ?? 0);
    this.outline = lens.aim?.seen ?? null;
    this.farPlane.setLens(camera, lens.far);
    camera.far = lens.far;
    if (view !== null) this.steps.follow(camera, view, scene.docs, scene.graph);
    // What is held in the view goes with this very camera (before anything asks where things stand).
    scene.held.place(camera, view?.held, lens.between ?? 1);
  }

  /**
   * The canvas' size and the lens for it, as the picture is drawn this frame. `nearReach`: how far a voxel world's near
   * field is drawn at a place (it is drawn to its cover's reach whatever the lens's far plane: the far field's depth is
   * the camera's own only up to its split (far-depth.ts), and a near surface past the split loses to the far hits
   * behind it).
   */
  fit(renderer: AnyRenderer, nearReach: ((x: number, y: number, z: number, slot?: number) => number | null) | undefined): void {
    const { camera } = this;
    const [w, h] = this.canvas.fit(renderer);
    this.width = w;
    this.height = h;
    this.lines = h * renderer.getPixelRatio();
    camera.aspect = w / h;
    const seen = seenOf(camera);
    seen?.set(this.outline, camera.aspect);
    seen?.cutCanvas(renderer as never);
    this.farPlane.apply(camera, nearReach?.(camera.position.x, camera.position.y, camera.position.z, this.slot) ?? null);
    camera.updateProjectionMatrix();
  }

  /** The viewport the view is drawn in (screen↔world projection in scripts uses its aspect), once it changed. */
  report(): void {
    const { width, height, reported } = this;
    if (width === reported[0] && height === reported[1]) return;
    reported[0] = width;
    reported[1] = height;
    this.rt().setCameraViewport?.(width, height);
  }
}

/**
 * The pictures of the scene: the game's own, on the canvas the adapter was made for, and the further ones of a split
 * screen, one for each other player at the machine.
 */
export class ScenePictures {
  /** Those the frame draws, the first one first. */
  shown: readonly ScenePicture[];
  /** Their cameras, and where these are (`places`: the same, those of the shown ones alone). */
  cameras: readonly AimedCamera[];
  readonly eyes: EyeList & { readonly eyes: Float64Array; count: number } = { eyes: new Float64Array(MOST_VIEWS * EYE), count: 1 };
  places: EyePlaces = this.eyes.eyes.subarray(0, EYE);
  /** The further ones, those that rest too (another list once one came or went). */
  further: readonly ScenePicture[] = [];

  constructor(readonly first: ScenePicture) {
    this.shown = [first];
    this.cameras = [first.camera];
  }

  /** One more picture, on this canvas and as this view has it: drawn from the next frame on. */
  add(canvas: CanvasFit, rt: () => PictureRuntime): ScenePicture {
    let slot = 1;
    while (this.further.some((q) => q.slot === slot)) slot += 1;
    if (slot >= MOST_VIEWS) throw new Error(`a scene is drawn in ${MOST_VIEWS} pictures at most`);
    const picture = new ScenePicture(canvas, rt, slot);
    this.further = [...this.further, picture];
    return picture;
  }

  remove(picture: ScenePicture): void {
    this.further = this.further.filter((q) => q !== picture);
  }

  /** A frame begins: which of them it draws. `several`: whether the renderer draws more than one. */
  choose(several = true): void {
    const now = [this.first, ...(several ? this.further.filter((q) => !q.rests) : [])];
    if (now.length === this.shown.length && now.every((q, i) => q === this.shown[i])) return;
    this.shown = now;
    this.cameras = now.map((q) => q.camera);
    this.eyes.count = now.length;
    this.places = this.eyes.eyes.subarray(0, now.length * EYE);
  }

  /** Each through its view as the game has it now. */
  follow(scene: PictureScene): void {
    scene.held.begin();
    this.shown.forEach((q, i) => {
      q.follow(scene);
      q.camera.position.toArray(this.eyes.eyes as unknown as number[], i * EYE);
    });
  }
}
