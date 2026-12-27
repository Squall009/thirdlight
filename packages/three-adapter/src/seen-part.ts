/**
 * What is seen of a picture that is larger than its part of the screen, so that the rest of it is not drawn.
 *
 * On a screen that joins and splits every player's picture is as large as the screen and seen in their part of it
 * alone. That part changes from frame to frame (the line between two players turns with them), and pictures that
 * changed their size with it would have every target made again. So the passes keep their sizes, and where in them a
 * place of the picture lies: a pass only draws no further than the box round the part ({@link SeenPart.cut}), and what
 * a frame looks for in view it looks for between the part's own sides ({@link SeenPart.sides}).
 *
 * Both reach a little further than what is seen, by what blurs, shades and steadies a pixel looks round it. What a pass
 * reads further out is what its target was cleared with: no light, the farthest depth, and in the histories a depth
 * that nothing has or, for the picture's own, an alpha that has a pixel start over (`post-taau.ts`), so a place the
 * part comes to takes nothing from when it was last drawn.
 *
 * WebGPU only: on WebGL 2 a target's rows count from below. Only there are pictures larger than their part.
 */
import * as THREE from 'three';

/** A corner of what is seen, from the top left of the picture: shares of its width and height. */
export type SeenCorner = readonly [number, number];

/** How far round what is seen a picture is drawn: a share of its height, about what the widest blur of a look reaches. */
const ROUND = 0.04;
/** And so many of a target's own pixels at least: what filters a small one reads its neighbours. */
const ROUND_PIXELS = 4;

const SIDES = 4;
/** The sides of a whole picture (right, left, below, above; {@link SeenPart.sides}), as three has a frustum's first four planes. */
export const WHOLE_SIDES: readonly number[] = Object.freeze([-1, 0, 1, 1, 0, 1, 0, 1, 1, 0, -1, 1]);
/** The corners of a whole picture ({@link SeenPart.corners}). */
export const WHOLE_CORNERS: readonly number[] = Object.freeze([0, 0, 1, 0, 1, 1, 0, 1]);

const onBorder = (a: SeenCorner, b: SeenCorner): boolean => ([0, 1] as const).some((axis) => a[axis] === b[axis] && (a[axis] === 0 || a[axis] === 1));

export class SeenPart {
  /** Its four sides, with what is drawn round it, as lines in the picture's clip space: a place with a · x + b · y + c · w of 0 or more is inside. */
  readonly sides = Float64Array.from(WHOLE_SIDES);
  /** Its corners in turn (x, y by four; one of a triangle is there twice). */
  readonly corners = Float64Array.from(WHOLE_CORNERS);
  /** Changes whenever the part does. */
  stamp = 0;
  /** The box round it with what is drawn round it (left, top, right, bottom; shares of the picture). */
  private readonly box = [0, 0, 1, 1];
  private outline: readonly SeenCorner[] | null = null;
  private aspect = 1;
  private readonly canvas = new THREE.Vector2();
  private readonly onCanvas = new THREE.Vector4();
  private canvasCut = false;

  /** All of the picture is seen. */
  get whole(): boolean {
    return this.outline === null;
  }

  /** What is seen from here on: a convex outline's three or four corners in turn, clockwise (null: all of it), of a picture `aspect` times as wide as it is high. */
  set(outline: readonly SeenCorner[] | null, aspect: number): void {
    if (outline === this.outline && (outline === null || aspect === this.aspect)) return;
    this.outline = outline;
    this.aspect = aspect;
    this.stamp += 1;
    if (outline === null) {
      this.sides.set(WHOLE_SIDES);
      this.corners.set(WHOLE_CORNERS);
      this.box.splice(0, 4, 0, 0, 1, 1);
      return;
    }
    for (let k = 0; k < SIDES; k += 1) {
      const a = outline[k % outline.length]!;
      const b = outline[(k + 1) % outline.length]!;
      this.corners[k * 2] = outline[Math.min(k, outline.length - 1)]![0];
      this.corners[k * 2 + 1] = outline[Math.min(k, outline.length - 1)]![1];
      this.side(k, a, b);
    }
    const [xs, ys] = [outline.map((p) => p[0]), outline.map((p) => p[1])];
    this.box[0] = Math.max(0, Math.min(...xs) - ROUND / aspect);
    this.box[1] = Math.max(0, Math.min(...ys) - ROUND);
    this.box[2] = Math.min(1, Math.max(...xs) + ROUND / aspect);
    this.box[3] = Math.min(1, Math.max(...ys) + ROUND);
  }

  /** Side `k` from corner to corner: what is seen lies to the right of the way, `y` counting down. */
  private side(k: number, a: SeenCorner, b: SeenCorner): void {
    const { aspect, sides } = this;
    const x = (b[0] - a[0]) * aspect;
    const y = b[1] - a[1];
    const long = Math.hypot(x, y);
    if (long < 1e-9) {
      // A corner that is there twice has no side: any that nothing seen lies beyond.
      sides.set(k === 0 ? WHOLE_SIDES.slice(0, 3) : sides.slice(k * 3 - 3, k * 3), k * 3);
      return;
    }
    const [nx, ny] = [-y / long, x / long];
    // The picture's own border is where it ends.
    const round = onBorder(a, b) ? 0 : ROUND;
    sides[k * 3] = (nx * aspect) / 2;
    sides[k * 3 + 1] = -ny / 2;
    sides[k * 3 + 2] = nx * aspect * (0.5 - a[0]) + ny * (0.5 - a[1]) + round;
  }

  /** The next pass into `target` draws no further than this (`target`'s size is its picture's, in the corner of its texture). */
  cut(target: Pick<THREE.RenderTarget, 'width' | 'height' | 'scissor' | 'scissorTest'>): void {
    this.boxIn(target.width, target.height, target.scissor);
    target.scissorTest = !this.whole;
  }

  /** What is drawn on `renderer`'s canvas from here on is drawn no further than this. */
  cutCanvas(renderer: CanvasRenderer): void {
    if (this.whole && !this.canvasCut) return;
    this.canvasCut = !this.whole;
    const { x: width, y: height } = renderer.getDrawingBufferSize(this.canvas);
    const { x, y, z, w } = this.boxIn(width, height, this.onCanvas);
    // three takes them as the page counts, and rounds down.
    const k = 1 / renderer.getPixelRatio();
    renderer.setScissor(x * k, y * k, z * k, w * k);
    renderer.setScissorTest(!this.whole);
  }

  /** The box round it in a picture of `width` × `height` pixels. */
  private boxIn(width: number, height: number, out: THREE.Vector4): THREE.Vector4 {
    if (this.whole) return out.set(0, 0, width, height);
    const [left, top, right, bottom] = this.box as [number, number, number, number];
    const x = Math.max(0, Math.floor(left * width) - (left > 0 ? ROUND_PIXELS : 0));
    const y = Math.max(0, Math.floor(top * height) - (top > 0 ? ROUND_PIXELS : 0));
    return out.set(x, y, Math.min(width, Math.ceil(right * width) + ROUND_PIXELS) - x, Math.min(height, Math.ceil(bottom * height) + ROUND_PIXELS) - y);
  }
}

/** What of a renderer its canvas is cut by. */
interface CanvasRenderer {
  getDrawingBufferSize(out: THREE.Vector2): THREE.Vector2;
  getPixelRatio(): number;
  setScissor(x: number, y: number, width: number, height: number): void;
  setScissorTest(on: boolean): void;
}

/** three's pass over a scene: it sizes its target in every frame, and says how far it is drawn into. */
interface ScenePass {
  readonly isPassNode: true;
  readonly renderTarget: THREE.RenderTarget;
  setSize(width: number, height: number): void;
}

/** The targets a node of three's or a stage keeps, each in a field of its own or in a list. */
export function targetsOf(owner: object): THREE.RenderTarget[] {
  return Object.values(owner)
    .flat()
    .map((v: unknown) => ((v as { isRTTNode?: boolean } | null)?.isRTTNode === true ? (v as { renderTarget: unknown }).renderTarget : v))
    .filter((v): v is THREE.RenderTarget => (v as { isRenderTarget?: boolean } | null)?.isRenderTarget === true);
}

/** The part each target is cut to when it is given its size. */
const cuts = new WeakMap<THREE.RenderTarget, SeenPart>();

/** What one picture's stack draws into, cut to what is seen of the picture. */
export class SeenTargets {
  private readonly targets: readonly THREE.RenderTarget[];

  /** `owners`: whoever keeps the stack's targets ({@link targetsOf}). `seen` null: the picture is always seen whole. */
  constructor(
    private readonly seen: SeenPart | null,
    owners: readonly object[],
  ) {
    this.targets = seen === null ? [] : [...new Set(owners.flatMap(targetsOf))];
    // A target that is given a size is drawn into whole, and three's nodes size theirs as the frame goes.
    for (const t of this.targets) {
      const known = cuts.has(t);
      cuts.set(t, seen!);
      if (known) continue;
      const make = t.setSize;
      t.setSize = (width: number, height: number, depth?: number): void => {
        make.call(t, width, height, depth);
        cuts.get(t)!.cut(t);
      };
    }
    for (const pass of owners as readonly (object | ScenePass)[]) {
      if (seen === null || !('isPassNode' in pass)) continue;
      const make = pass.setSize;
      pass.setSize = (width: number, height: number): void => {
        make.call(pass, width, height);
        seen.cut(pass.renderTarget);
      };
    }
  }

  /** Before a frame: those that keep their size, as far as the picture is seen now. */
  follow(): void {
    for (const t of this.targets) this.seen!.cut(t);
  }
}
