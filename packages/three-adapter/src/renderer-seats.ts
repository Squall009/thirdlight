/**
 * One renderer that draws several pictures of one scene (a split screen's views), each on a canvas of its own and
 * through a camera of its own: textures, models, programs and light are there once, whatever number of pictures shows
 * them.
 *
 * three draws on one canvas at a time, and an adapter leaves values on the renderer between its frames (its tone
 * mapping, what its programs are built with, the target of a compile under way). The renderer rests in its first
 * picture's seat: whatever knows nothing of seats (a compile, a texture sent ahead, a measurement) finds it as if it
 * drew that picture alone. A further picture takes its seat for as long as it draws and gives the renderer back
 * ({@link inSeat}). It is drawn as the first one is; its canvas and how bright it is are its own.
 *
 * Private fields of the pinned three version, guarded: where they are missing there is no further picture.
 */
import * as THREE from 'three/webgpu';

/** The renderer's values that are its picture's (three r187): what it shows, builds its programs with and draws into. */
const PICTURE_VALUES = ['toneMapping', 'toneMappingExposure', 'contextNode', '_renderTarget', '_activeCubeFace', '_activeMipmapLevel', '_mrt'] as const;
type PictureValues = { [K in (typeof PICTURE_VALUES)[number]]: unknown };

type RenderObjectsLike = { get(object: unknown, material: unknown, scene: unknown, camera: THREE.Camera, lights: unknown, context: unknown, clipping: unknown, pass?: string | null): unknown };

interface SeatedRenderer extends PictureValues {
  toneMappingExposure: number;
  _objects?: RenderObjectsLike | null;
  getCanvasTarget(): THREE.CanvasTarget;
  setCanvasTarget(target: THREE.CanvasTarget): void;
}

interface Seat {
  readonly target: THREE.CanvasTarget;
  /** How bright a further picture is drawn. */
  exposure: number;
}

const valuesOf = (r: SeatedRenderer): PictureValues => Object.fromEntries(PICTURE_VALUES.map((k) => [k, r[k]])) as PictureValues;

/** Where a frame begins to draw: on the canvas, with what the scene's draws put out alone. */
const ON_CANVAS: Pick<PictureValues, '_renderTarget' | '_activeCubeFace' | '_activeMipmapLevel' | '_mrt'> = { _renderTarget: null, _activeCubeFace: 0, _activeMipmapLevel: 0, _mrt: null };

/**
 * What three keeps of an object drawn (its bindings, what it was last refreshed with), of each camera's draws by
 * themselves for the cameras given to {@link CameraObjects.add}: drawn for one picture and then for another, one record
 * of it would be found out of date, and written again, twice every frame.
 */
class CameraObjects {
  private readonly keys = new WeakMap<THREE.Camera, { readonly id: number; readonly of: Map<string, string> }>();
  private made = 0;

  constructor(objects: RenderObjectsLike) {
    const get = objects.get;
    const keyOf = (camera: THREE.Camera, pass: string | null | undefined): string | null | undefined => this.keyOf(camera, pass);
    objects.get = function (object, material, scene, camera, lights, context, clipping, pass) {
      return get.call(this, object, material, scene, camera, lights, context, clipping, keyOf(camera, pass));
    };
  }

  add(camera: THREE.Camera): void {
    if (!this.keys.has(camera)) this.keys.set(camera, { id: (this.made += 1), of: new Map() });
  }

  private keyOf(camera: THREE.Camera, pass: string | null | undefined): string | null | undefined {
    const kept = this.keys.get(camera);
    if (kept === undefined) return pass;
    const name = pass ?? 'default';
    let key = kept.of.get(name);
    if (key === undefined) {
      key = `${name}|picture ${kept.id}`;
      kept.of.set(name, key);
      // three asks again for one it has to make anew, with the name it was given.
      kept.of.set(key, key);
    }
    return key;
  }
}

class RendererSeats {
  private readonly seats = new Map<unknown, Seat>();
  private readonly first: Seat;
  private at: Seat;
  /** The renderer's values as it left the first picture's seat. */
  private left: PictureValues;
  private objects: CameraObjects | null = null;

  constructor(private readonly r: SeatedRenderer) {
    this.first = this.at = { target: r.getCanvasTarget(), exposure: r.toneMappingExposure };
    this.left = valuesOf(r);
    this.seats.set(this.canvas, this.first);
  }

  /** The canvas drawn on now. */
  get canvas(): unknown {
    return this.at.target.domElement;
  }

  /** A seat for the picture on `canvas` (once), seen through `camera`. */
  add(canvas: unknown, camera: THREE.Camera): void {
    if (this.seats.has(canvas)) return;
    if (this.r._objects != null) (this.objects ??= new CameraObjects(this.r._objects)).add(camera);
    this.seats.set(canvas, { target: new THREE.CanvasTarget(canvas as HTMLCanvasElement), exposure: 1 });
  }

  /** The picture on `canvas` is gone: what the graphics card holds for its canvas goes too. */
  remove(canvas: unknown): void {
    const seat = this.seats.get(canvas);
    if (seat === undefined || seat === this.first) return;
    if (seat === this.at) this.enter(this.first.target.domElement);
    this.seats.delete(canvas);
    seat.target.dispose();
  }

  /** From here on the renderer draws the picture on `canvas` (one that is gone: the first), as bright as it was left there. */
  enter(canvas: unknown): void {
    const seat = this.seats.get(canvas) ?? this.first;
    if (seat === this.at) return;
    if (this.at === this.first) this.left = valuesOf(this.r);
    else this.at.exposure = this.r.toneMappingExposure;
    this.r.setCanvasTarget(seat.target);
    Object.assign(this.r, this.left, seat === this.first ? null : { ...ON_CANVAS, toneMappingExposure: seat.exposure });
    this.at = seat;
  }
}

const seatsOf = new WeakMap<object, RendererSeats>();

/** Whether `renderer` can draw further pictures: a renderer of the pinned three version, on WebGPU (WebGL 2 draws on the one canvas it was made for). */
export function takesSeats(renderer: object): boolean {
  const r = renderer as Partial<SeatedRenderer> & { backend?: { isWebGPUBackend?: boolean } };
  return r.backend?.isWebGPUBackend === true && typeof r.setCanvasTarget === 'function' && PICTURE_VALUES.every((k) => k in r);
}

/** Give the picture on `canvas` a seat at `renderer` ({@link takesSeats}), beside the first one's: the same scene, seen through `camera`. */
export function addSeat(renderer: object, canvas: unknown, camera: THREE.Camera): void {
  let seats = seatsOf.get(renderer);
  if (seats === undefined) seatsOf.set(renderer, (seats = new RendererSeats(renderer as SeatedRenderer)));
  seats.add(canvas, camera);
}

/** The picture on `canvas` is drawn no more. */
export function removeSeat(renderer: object, canvas: unknown): void {
  seatsOf.get(renderer)?.remove(canvas);
}

/** Do something to the renderer as the picture on `canvas` has it, which then gives it back. */
export function inSeat<T>(renderer: object, canvas: unknown, act: () => T): T {
  const seats = seatsOf.get(renderer);
  if (seats === undefined) return act();
  const before = seats.canvas;
  seats.enter(canvas);
  try {
    return act();
  } finally {
    seats.enter(before);
  }
}
