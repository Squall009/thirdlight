/**
 * One renderer that draws several pictures (a split screen's views), each on a canvas of its own: textures, models and
 * programs are on the graphics card once, whatever number of pictures shows them.
 *
 * three draws on one canvas at a time, and an adapter leaves values of its picture on the renderer between its frames
 * (its tone mapping, what its programs are built with, the target of a compile under way). So each picture has a seat,
 * which keeps them while another picture is drawn.
 *
 * The renderer rests in its first picture's seat. Whatever knows nothing of seats (that picture's own adapter, a
 * texture sent ahead, a measurement) finds it as if it drew that picture alone. A further picture takes its seat for as
 * long as it draws and gives the renderer back ({@link inSeat}); each piece of a compile, which runs in a task of its
 * own, is built in the seat of the picture that asked for it.
 *
 * Private fields of the pinned three version, guarded: where they are missing there is no further picture.
 */
import * as THREE from 'three/webgpu';
import * as TSL from 'three/tsl';

/** The renderer's values that are its picture's (three r187): what it shows, builds its programs with and draws into. */
const PICTURE_VALUES = ['toneMapping', 'toneMappingExposure', 'contextNode', '_renderTarget', '_activeCubeFace', '_activeMipmapLevel', '_mrt'] as const;
type PictureValues = { [K in (typeof PICTURE_VALUES)[number]]: unknown };

/** The picture a compile is for, on its state: three copies a compile's state for each of its draws, and this with it. */
const PICTURE = Symbol('picture');
interface CompileState {
  [PICTURE]?: unknown;
}

interface SeatedRenderer extends PictureValues {
  _precompilationState?: CompileState | null;
  _beginPreCompile(state: CompileState): unknown;
  _finishPreCompile(): unknown;
  getCanvasTarget(): THREE.CanvasTarget;
  setCanvasTarget(target: THREE.CanvasTarget): void;
}

interface Seat {
  readonly target: THREE.CanvasTarget;
  values: PictureValues;
}

const valuesOf = (r: SeatedRenderer): PictureValues => Object.fromEntries(PICTURE_VALUES.map((k) => [k, r[k]])) as PictureValues;

class RendererSeats {
  private readonly seats = new Map<unknown, Seat>();
  private readonly first: Seat;
  private at: Seat;

  constructor(private readonly r: SeatedRenderer) {
    this.first = this.at = { target: r.getCanvasTarget(), values: valuesOf(r) };
    this.seats.set(this.canvas, this.first);
    this.seatCompiles();
  }

  /** The canvas drawn on now. */
  get canvas(): unknown {
    return this.at.target.domElement;
  }

  /** A seat for the picture on `canvas` (once): its programs are built with a context of its own, as another's see-through is not in it. */
  add(canvas: unknown): void {
    if (this.seats.has(canvas)) return;
    const values: PictureValues = { toneMapping: THREE.NoToneMapping, toneMappingExposure: 1, contextNode: TSL.context(), _renderTarget: null, _activeCubeFace: 0, _activeMipmapLevel: 0, _mrt: null };
    this.seats.set(canvas, { target: new THREE.CanvasTarget(canvas as HTMLCanvasElement), values });
  }

  /** The picture on `canvas` is gone: what the graphics card holds for its canvas goes too. */
  remove(canvas: unknown): void {
    const seat = this.seats.get(canvas);
    if (seat === undefined || seat === this.first) return;
    if (seat === this.at) this.enter(this.first.target.domElement);
    this.seats.delete(canvas);
    seat.target.dispose();
  }

  /** From here on the renderer draws the picture on `canvas` (one that is gone: the first), with the values it left there. */
  enter(canvas: unknown): void {
    const seat = this.seats.get(canvas) ?? this.first;
    if (seat === this.at) return;
    this.at.values = valuesOf(this.r);
    this.r.setCanvasTarget(seat.target);
    Object.assign(this.r, seat.values);
    this.at = seat;
  }

  private seatCompiles(): void {
    const { r } = this;
    const before = new WeakMap<CompileState, unknown>();
    const begin = r._beginPreCompile.bind(r);
    const finish = r._finishPreCompile.bind(r);
    r._beginPreCompile = (state) => {
      before.set(state, this.canvas);
      if (state[PICTURE] === undefined) state[PICTURE] = this.canvas;
      else this.enter(state[PICTURE]);
      return begin(state);
    };
    r._finishPreCompile = () => {
      const state = r._precompilationState ?? null;
      const result = finish();
      if (state !== null && before.has(state)) this.enter(before.get(state));
      return result;
    };
  }
}

const seatsOf = new WeakMap<object, RendererSeats>();

/** Whether `renderer` can draw further pictures: a renderer of the pinned three version, on WebGPU (WebGL 2 draws on the one canvas it was made for). */
export function takesSeats(renderer: object): boolean {
  const r = renderer as Partial<SeatedRenderer> & { backend?: { isWebGPUBackend?: boolean } };
  return r.backend?.isWebGPUBackend === true && typeof r.setCanvasTarget === 'function' && typeof r._beginPreCompile === 'function' && typeof r._finishPreCompile === 'function' && PICTURE_VALUES.every((k) => k in r);
}

/** Give the picture on `canvas` a seat at `renderer` ({@link takesSeats}), beside the first one's. */
export function addSeat(renderer: object, canvas: unknown): void {
  let seats = seatsOf.get(renderer);
  if (seats === undefined) seatsOf.set(renderer, (seats = new RendererSeats(renderer as SeatedRenderer)));
  seats.add(canvas);
}

/** The picture on `canvas` is drawn no more. */
export function removeSeat(renderer: object, canvas: unknown): void {
  seatsOf.get(renderer)?.remove(canvas);
}

/** The seat the renderer is in, by its canvas (null: it draws one picture): for what is put back later ({@link inSeat}). */
export const seatNow = (renderer: object): unknown => seatsOf.get(renderer)?.canvas ?? null;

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
