/**
 * Temporal upscaling: the post stack's picture at the render scale (dynamic
 * resolution included) resolved over frames into the screen's resolution on
 * three's `TAAUNode` — the camera jittered by a sub-pixel Halton offset each
 * frame, each output pixel rebuilt from the nearest input samples and the
 * reprojected history (motion vectors from the scene pass,
 * `motion-vectors.ts`), the history clipped to the neighbourhood's colours.
 * It anti-aliases and upscales in one pass, in place of SMAA or FXAA and
 * FSR 1.
 *
 * Three's node keeps the jitter; the pictures and the resolve are this
 * module's. Two pictures of the screen's size change places every frame: one
 * is drawn while the other, the last frame's, is read. Three's node draws
 * into one and copies it into the history, 16.6 MB a frame at 1080p, and
 * keeps a second history of the same size for its own resolve. That resolve
 * reads the depth at nine taps and the last frame's depth (a copy of the
 * whole depth buffer each frame, three matrix products a pixel) to find
 * disocclusions, which cost about 2.1 ms a 1080p frame on the Iris Xe. Here
 * the motion is taken at the nearest of five depth taps and disocclusion is
 * left to the neighbourhood clip, as Unreal's TAA does (Karis 2014): a
 * surface just uncovered takes its own colours within a frame or two.
 *
 * Pictures that change where they stand and are full of edges (sprites) leave
 * more behind than that clip takes away: a line of the old picture at their
 * border, and a trail wherever what they uncover has an edge too. In a game
 * that has them ({@link TaauInputs.pictures}) a pixel beside one is as new as
 * the picture, and one it has left starts over, told by what the history's
 * alpha carries from the last frame.
 *
 * So does the ground a character has walked away from, in every game: strewn
 * with small bright and dark things, its neighbourhood has room for the
 * character's colours, and the clip leaves them there. A character that only
 * breathes leaves nothing: the jitter alone shows and hides the pixels along
 * its outline, which would then never settle.
 *
 * It resolves the display picture (after tone mapping and grading), where
 * the upscale stood before: every pass up to it keeps running at the scale,
 * and the clip works on the colours the player sees, which keeps bright
 * highlights from ringing. Unreal and Unity resolve before their bloom and
 * tone mapping; here that would draw bloom, depth of field and grading at
 * the output's resolution.
 *
 * A still view settles to one picture: once the camera has stood still for
 * {@link TAAU_HOLD_FRAMES} frames the jitter stops, and an output pixel whose
 * nearest input samples are the same as the last frame's keeps the picture
 * it shows (the history) instead of resolving again. Anything that changes
 * (a moving object, a light switched, the surface light settling) resolves
 * as before; a moving camera starts the jitter again. A view where
 * something moves by itself (wind, water, an animated material, a character, a
 * thing that rolls) never holds: its moving pixels would lose the jitter's
 * anti-aliasing, and what it uncovers would settle on that one frame and keep
 * it for as long as the camera stands. Nor does one whose
 * sky, sun or look changes, and the wait starts over once that has ended, as
 * it does when the picture's size changes (three then fills the history with
 * one frame): its edges would step, and keep some of the light before for as
 * long as the camera stands. Without the hold the jitter would keep a still
 * frame changing in its last bit for ever.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import TAAUNode from 'three/examples/jsm/tsl/display/TAAUNode.js';

import type { N } from './effects-tsl';
import { isCharacter, isPicture, MotionCamera, motionFrameSeconds, pictureFreshness, pictureMoves, shownPixel } from './motion-vectors';
import { drawIntoOwnTarget } from './own-target-draw';
import { drawInPart, type TargetRoom } from './picture-part';
import type { ScaledTexture } from './post-upscale';
import { inRehearsal } from './stack-rehearsal';

const TSL: N = TSLTyped;
const { Fn, If, abs, clamp, exp, float, ivec2, luminance, max, min, mix, select, texture, uniform, uv, vec2, vec3, vec4 } = TSL;

/**
 * Frames the camera must stand still before the picture holds: the history
 * then keeps under 5 % of what it held while the camera moved (it takes
 * {@link TAAU_CURRENT_WEIGHT} of each new frame).
 */
export const TAAU_HOLD_FRAMES = 120;

/** The share of a new frame in a still pixel's history (three's TAAU default: more frames fill in the upscaled detail). */
export const TAAU_CURRENT_WEIGHT = 0.025;

/** The Halton offsets three's TAAU node steps through (its `computeHaltonOffsets(32)`). */
const JITTER_PHASES = 32;

/** How far (display colour) a held pixel's history may lie outside its nearest samples' colours: a step of 8 bits. */
const HOLD_SLACK = 1 / 255;

/** Motion (input pixels a frame) from which a pixel takes the new frame whole and the clip is at its tightest (three's default). */
const MAX_MOTION_PX = 128;

/** Motion (input pixels a frame) from which a character leaves the places it was drawn at: less is its breath, or a camera's sway. */
const LEAVES_PX = 0.25;

/** The page flag for comparisons: `?taau=0` draws SMAA where the temporal upscale would run, `?taau=motion` shows the motion vectors. */
export const TAAU_URL_PARAM = 'taau';
export type TaauFlag = 'off' | 'motion' | null;

/** What a page's query string asks of the temporal upscale. */
export function taauFlag(search: string): TaauFlag {
  const v = new URLSearchParams(search).get(TAAU_URL_PARAM);
  return v === '0' || v === 'off' ? 'off' : v === 'motion' ? 'motion' : null;
}

/** What the stage reads: the picture and the scene pass's depth and motion targets. */
export interface TaauInputs {
  /** The picture at the render scale. */
  readonly beauty: Pick<ScaledTexture, 'node' | 'target'>;
  readonly depth: N;
  readonly motion: N;
  readonly camera: THREE.Camera;
  /** The scene draws pictures that change where they stand (`OWN_FRESHNESS_KEY`): what lies beside them is looked after (four motion reads a pixel more). */
  readonly pictures?: boolean;
  /** The picture's size in pixels in the frame about to be drawn (the jitter is a share of its pixels). */
  size(): Readonly<TargetRoom>;
  /** What the textures of the picture's size are made for (null: its own, made again when it changes). */
  readonly room: Readonly<TargetRoom> | null;
}

export interface TaauStage {
  /** The picture at the screen's resolution (its alpha is the stage's own). */
  readonly output: N;
  /** What its passes draw into. */
  readonly targets: readonly THREE.RenderTarget[];
  /** Whether the last frame held its picture (diagnostics). */
  holding(): boolean;
  /** Whether a still camera may stop the jitter and hold the picture (not while something in view moves by itself, or the look changes). */
  setHoldAllowed(allowed: boolean): void;
  dispose(): void;
}

type Frame = { renderer: THREE.WebGPURenderer };
type Builder = { renderPipeline?: unknown; context: { renderPipelineState: { viewOffsetOwner?: unknown } }; getSharedContext(): unknown; renderer: { reversedDepthBuffer?: boolean } };
const Base = TAAUNode as unknown as new (beauty: N, depth: N, velocity: N, camera: THREE.Camera) => {
  camera: THREE.Camera;
  beautyNode: N;
  velocityNode: N;
  _seedMaterial: THREE.NodeMaterial;
  _historyRenderTarget: THREE.RenderTarget;
  _resolveRenderTarget: THREE.RenderTarget;
  _jitterOffset: N;
  _jitterIndex: number;
  _textureNode: N;
  setViewOffset(w: number, h: number): void;
  clearViewOffset(): void;
  dispose(): void;
};

/**
 * How far a still camera's matrices may differ between frames (each element):
 * a pose rebuilt every frame from the same transform (an interpolated step, a
 * quaternion composed again) differs in its last bits, which would read as a
 * moving camera and keep the jitter running for ever. 1e-7 m or rad moves no
 * point on screen by a thousandth of a pixel.
 */
export const TAAU_STILL_EPSILON = 1e-7;

/** Whether two camera matrices are the same pose within {@link TAAU_STILL_EPSILON}. */
export function samePose(a: THREE.Matrix4, b: THREE.Matrix4): boolean {
  const x = a.elements;
  const y = b.elements;
  for (let i = 0; i < 16; i++) if (Math.abs(x[i]! - y[i]!) > TAAU_STILL_EPSILON) return false;
  return true;
}

/**
 * Runs `jitter` (three's view offset for the sub-pixel jitter) on `camera` and gives the lens its own aspect back.
 * three's `setViewOffset` sets the aspect to the full size it is given, the input's size in whole pixels (853 × 480
 * at two thirds of 1280 × 720): a lens a little narrower than the one the frame was culled with. Everything that
 * culls for the view (the copies' and cover's rows, batches, merged cells) then takes the view's camera for another
 * camera and draws all it holds, on every jittered frame. With the aspect kept, the jitter moves only the two
 * offset entries of the projection, which the view's test leaves aside (`view-cull.ts`), and the picture is not
 * stretched by the input's rounding.
 */
export function jitterKeepingAspect(camera: THREE.Camera, jitter: () => void): void {
  const lens = camera as THREE.PerspectiveCamera;
  const aspect = lens.isPerspectiveCamera === true ? lens.aspect : null;
  jitter();
  if (aspect === null || lens.aspect === aspect) return;
  lens.aspect = aspect;
  lens.updateProjectionMatrix();
}

/** `history` (rgb) clipped toward the box's middle until it lies inside `lo`…`hi` (Karis 2014). */
const clipToBox = (lo: N, hi: N, history: N): N => {
  const half = hi.sub(lo).mul(0.5).add(1e-7);
  const mid = hi.add(lo).mul(0.5);
  const v = history.sub(mid);
  const unit = abs(v.div(half));
  const most = max(max(unit.x, unit.y), unit.z);
  return select(most.greaterThan(1), mid.add(v.div(most)), history);
};

/** The new frame blended into the history by `weight` (rgb), each weighed down by its brightness (bright pixels flicker less). */
const blendFrames = (current: N, history: N, weight: N): N => {
  const lc = luminance(current.div(max(max(current.r, current.g), current.b).add(1)));
  const lh = luminance(history.div(max(max(history.r, history.g), history.b).add(1)));
  const wc = weight.div(lc.add(1));
  const wh = float(1).sub(weight).div(lh.add(1));
  return current.mul(wc).add(history.mul(wh)).div(max(wc.add(wh), 1e-5));
};

/** Whether the last frame drew the place `was` of its screen (`alpha`: the history's there). */
export const wasDrawn = (was: N, alpha: N): N => was.x.greaterThanEqual(0).and(was.y.greaterThanEqual(0)).and(was.x.lessThanEqual(1)).and(was.y.lessThanEqual(1)).and(alpha.lessThanEqual(1));

/**
 * The share of this frame in a pixel: all of it where the last frame did not draw its place (`drawn`), else the more the
 * faster it moved (`moved`: 0-1), and no less than what the surface itself says is new (`fresh`: motion-vectors.ts).
 */
export const currentShare = (drawn: N, moved: N, fresh: N): N => select(drawn, clamp(max(moved.add(TAAU_CURRENT_WEIGHT), fresh), 0, 1), float(1));

/**
 * The least share of this frame in a pixel by what the last frame left it (`carried`): all of it where a moving picture
 * stood beside it a frame ago and none does now, for what is held there may be that picture's, then the mean of the
 * frames since. A picture (`picture`), and what lies beside one that still moves (`moves`), keep what they hold.
 */
export const shareLeft = (carried: N, picture: N, moves: N): N => select(picture.or(moves), float(0), carried);

/** What the history's alpha is where the last frame drew nothing, as nobody saw the place (seen-part.ts): its pixel starts over, whatever is drawn there now. */
export const NOT_DRAWN = 2;

/** What the history's alpha carries where a character is drawn that stands on the screen: it leaves its places once what is behind it moves (a camera that goes round it, or follows it). */
const STANDS_THERE = -1;

/** What the last frame left a pixel (`alpha`: the history's) that now moves over the screen or not (`stirs`). */
export const carriedShare = (alpha: N, stirs: N): N => select(alpha.lessThan(0), select(stirs, alpha.div(STANDS_THERE), float(0)), alpha);

/** What the pixel leaves the next frame, whose share by the last one was `left`. */
export const shareToLeave = (left: N, moves: N): N => select(moves, float(1), select(left.greaterThan(TAAU_CURRENT_WEIGHT), left.div(left.add(1)), float(0)));

/** What the history's alpha carries on: a character's own where one is drawn that stands on the screen, else the share it leaves. */
export const alphaToLeave = (left: N, moves: N, character: N, stirs: N): N => select(character.and(stirs.not()), float(STANDS_THERE), shareToLeave(left, moves));

/** Three's TAAU node with this module's pictures and resolve, and the still view's hold. */
class TemporalUpscaleNode extends Base {
  /** The camera has stood still long enough (the jitter stopped). */
  holding = false;
  /** Holding may start (nothing in view moves by itself: a held view would draw moving things without the jitter). */
  holdAllowed = true;
  /** 1 while `previous` holds the last frame's input. */
  readonly previousValid: N = uniform(0);
  /** 1 where the history is the last frame's, 0 where it was filled from this one: nothing in that has moved since. */
  readonly sinceLast: N = uniform(1);
  /** The last frame's input (only kept while holding). */
  readonly previous = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private readonly previousNode: N = texture(this.previous.texture);
  private readonly sceneDepth: N;
  private readonly copied = new THREE.Box2(new THREE.Vector2(0, 0), new THREE.Vector2());
  private still = 0;
  /** The input's size in the last frame. */
  private readonly lastSize = new THREE.Vector2();
  private readonly lastWorld = new THREE.Matrix4();
  private readonly lastProjection = new THREE.Matrix4();
  private readonly seenThrough = new MotionCamera();
  private lastTime = -1;
  private warmed = false;
  private rehearsed = false;
  /** The last frame's picture (`_historyRenderTarget`, which changes places with `_resolveRenderTarget` every frame). */
  private readonly historyNode: N;
  private readonly quad = new THREE.QuadMesh(this._seedMaterial);
  private readonly screen = new THREE.Vector2();
  private state: unknown;
  /** The resolve while the camera moves, and while holding. */
  private readonly movingMaterial = new THREE.NodeMaterial();
  private readonly heldMaterial = new THREE.NodeMaterial();

  constructor(private readonly inputs: TaauInputs) {
    // Three's node copies its depth node's texture into a last-frame depth when it has a size: it gets an empty one
    // (this resolve needs no last-frame depth), the scene's depth is read here.
    super(inputs.beauty.node, texture(new THREE.Texture()), inputs.motion, inputs.camera);
    this.sceneDepth = inputs.depth;
    if (inputs.room !== null) drawInPart(this.previous, inputs.room);
    // Three's history has a second texture, for its own resolve.
    this._historyRenderTarget.dispose();
    this._historyRenderTarget = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
    this._historyRenderTarget.texture.name = 'TAAU.a';
    this._resolveRenderTarget.texture.name = 'TAAU.b';
    this.historyNode = texture(this._historyRenderTarget.texture);
    this.movingMaterial.name = 'TAAU.resolve';
    this.heldMaterial.name = 'TAAU.held';
  }

  /** What it draws the picture into. */
  get pictures(): readonly THREE.RenderTarget[] {
    return [this._historyRenderTarget, this._resolveRenderTarget];
  }

  override setViewOffset(w: number, h: number): void {
    // The frame drawn meanwhile moves the camera itself.
    if (inRehearsal()) return;
    // The camera before this frame's jitter (the last frame's was cleared): has it moved?
    const cam = this.camera as THREE.PerspectiveCamera;
    // This frame's pose (three updates it inside its render, after this hook).
    cam.updateMatrixWorld();
    cam.updateProjectionMatrix();
    const moved = !samePose(this.lastWorld, cam.matrixWorld) || !samePose(this.lastProjection, cam.projectionMatrix);
    // The pose the stillness is measured from stays until the camera moves, so a slow drift adds up and counts.
    if (moved) {
      this.lastWorld.copy(cam.matrixWorld);
      this.lastProjection.copy(cam.projectionMatrix);
    }
    this.seenThrough.frame(cam.projectionMatrix, cam.matrixWorldInverse);
    // Another size or what forbids the hold has the picture drawn anew: the history fills with that first, as after a move.
    const anew = moved || !this.holdAllowed || w !== this.lastSize.x || h !== this.lastSize.y;
    this.lastSize.set(w, h);
    this.still = anew ? 0 : this.still + 1;
    this.holding = this.still >= TAAU_HOLD_FRAMES;
    // Set for this frame's passes (the history has the screen's size once a frame was drawn).
    shownPixel.value = Math.min(1, w / Math.max(1, this._historyRenderTarget.width));
    jitterKeepingAspect(cam, () => super.setViewOffset(w, h));
  }

  override clearViewOffset(): void {
    if (inRehearsal()) return;
    // Three's clear (the motion vectors are this engine's: `motion-vectors.ts`), but holding the jitter stays where it is.
    (this.camera as THREE.PerspectiveCamera).clearViewOffset();
    shownPixel.value = 1;
    if (!this.holding) this._jitterIndex = (this._jitterIndex + 1) % JITTER_PHASES;
  }

  /** This frame's picture (three calls it once a frame, before the first draw that reads the picture). */
  updateBefore(frame: Frame): void {
    if (inRehearsal()) return this.rehearse(frame);
    const r = frame.renderer;
    this.state = THREE.RendererUtils.resetRendererState(r, this.state as never);
    this.drawFrame(r);
    THREE.RendererUtils.restoreRendererState(r, this.state as never);
  }

  private drawFrame(r: THREE.WebGPURenderer): void {
    r.getDrawingBufferSize(this.screen);
    const { x: width, y: height } = this.screen;
    r.setClearColor(0x000000, NOT_DRAWN);
    // At a new size (and after a rehearsal, which drew nothing) the history starts as this frame's input stretched to
    // the screen: without it the first frames would fade in from black.
    const anew = this.rehearsed || this._historyRenderTarget.width !== width || this._historyRenderTarget.height !== height;
    this.sinceLast.value = anew ? 0 : 1;
    if (anew) {
      this._historyRenderTarget.setSize(width, height);
      this._resolveRenderTarget.setSize(width, height);
      this.drawInto(r, this._historyRenderTarget, this._seedMaterial, 'TAAU.seed');
    }
    this.rehearsed = false;
    // Everything the hold draws with is made on the first frame the input has a size, or the frame the camera first
    // stands still long enough would make it (a hitch, and GPU resources that appear while the game runs): the last
    // frame's input target at the input's size, and the held resolve drawn once, so its program and its draw's
    // bindings exist. With no last frame yet (`previousValid` 0) it draws the plain resolve.
    const { width: w, height: h } = this.inputs.beauty.target;
    if (!this.warmed && w >= 1 && h >= 1) {
      this.warmed = true;
      this.previous.setSize(w, h);
      r.initRenderTarget(this.previous);
      this.drawResolve(r, this.heldMaterial);
    }
    const now = performance.now();
    if (this.lastTime >= 0) motionFrameSeconds.value = Math.min(0.25, Math.max(1e-4, (now - this.lastTime) / 1000));
    this.lastTime = now;
    const holding = this.holding;
    // The resolve drawn: the one that first asks whether the pixel's samples changed while holding.
    this.drawResolve(r, holding ? this.heldMaterial : this.movingMaterial);
    if (!holding || w < 1 || h < 1) {
      this.previousValid.value = 0;
      return;
    }
    // This frame's input, which the next frame's pixels compare theirs with.
    const resized = this.previous.width !== w || this.previous.height !== h;
    if (resized) {
      this.previous.setSize(w, h);
      r.initRenderTarget(this.previous);
    }
    this.copied.max.set(w, h);
    r.copyTextureToTexture(this.inputs.beauty.target.texture, this.previous.texture, this.copied);
    this.previousValid.value = resized ? 0 : 1;
  }

  /** The picture `material` resolves, drawn over the one before the last frame's: it is shown, and read by the next frame. */
  private drawResolve(r: THREE.WebGPURenderer, material: THREE.NodeMaterial): void {
    const drawn = this._resolveRenderTarget;
    this.historyNode.value = this._historyRenderTarget.texture;
    this.drawInto(r, drawn, material, 'TAAU');
    this._textureNode.value = drawn.texture;
    this._resolveRenderTarget = this._historyRenderTarget;
    this._historyRenderTarget = drawn;
  }

  private drawInto(r: THREE.WebGPURenderer, target: THREE.RenderTarget, material: THREE.NodeMaterial, name: string): void {
    this.quad.material = material;
    this.quad.name = name;
    drawIntoOwnTarget(r, target, () => this.quad.render(r));
  }

  /** Every pass it may draw, for its program: both resolves, and the seed a new size alone draws. */
  private rehearse({ renderer }: Frame): void {
    this.drawResolve(renderer, this.heldMaterial);
    this.drawResolve(renderer, this.movingMaterial);
    this.drawInto(renderer, this._historyRenderTarget, this._seedMaterial, 'TAAU.seed');
    this.rehearsed = true;
  }

  setup(builder: Builder): N {
    // Its inputs built first, as three's own setup does, so their per-frame updates run before the resolve's.
    for (const input of [this.sceneDepth, this.velocityNode, this.beautyNode]) (input as { build(b: Builder): unknown }).build(builder);
    // The jitter owned for the pipeline, as three's own setup has it.
    if (builder.renderPipeline && !builder.context.renderPipelineState.viewOffsetOwner) {
      builder.context.renderPipelineState.viewOffsetOwner = this;
      TSL.OnBeforeRenderPipeline(() => {
        const { width, height } = this.inputs.size();
        this.setViewOffset(width, height);
      });
      TSL.OnAfterRenderPipeline(() => this.clearViewOffset());
    }
    const shared = TSL.context(builder.getSharedContext());
    this._seedMaterial.contextNode = shared;
    this._seedMaterial.fragmentNode = this.beautyNode.sample(uv());
    const reversed = builder.renderer.reversedDepthBuffer === true;
    this.movingMaterial.contextNode = shared;
    this.movingMaterial.fragmentNode = this.resolve(reversed);
    this.heldMaterial.contextNode = shared;
    this.heldMaterial.fragmentNode = this.heldResolve(reversed);
    return this._textureNode;
  }

  /**
   * Holding: the history where the five input samples nearest the pixel are the last frame's and the history lies
   * within their colours; else the resolve. The second test catches a pixel whose outer samples changed while the
   * nearest five did not (an edge passing a corner): its history then holds a colour none of them has.
   */
  private heldResolve(reversed: boolean): N {
    const beauty = this.beautyNode;
    const previous = this.previousNode;
    const history = this.historyNode;
    const valid = this.previousValid;
    const jitter = this._jitterOffset;
    const resolve = this.resolve(reversed);
    return Fn(() => {
      const at = uv();
      const size = vec2(beauty.size());
      const last = ivec2(size).sub(1);
      const closest = ivec2(at.mul(size).sub(vec2(0.5).add(jitter)).round()).toVar();
      const change = float(0).toVar();
      const lo = vec3(1e9).toVar();
      const hi = vec3(-1e9).toVar();
      for (const [x, y] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const t = clamp(closest.add(ivec2(x, y)), ivec2(0), last);
        const c = beauty.load(t).toVar();
        const d = abs(c.sub(previous.load(t)));
        change.assign(max(change, max(max(d.x, d.y), max(d.z, d.w))));
        lo.assign(min(lo, c.rgb));
        hi.assign(max(hi, c.rgb));
      }
      const kept = history.sample(at).toVar();
      const within = kept.rgb.greaterThanEqual(lo.sub(HOLD_SLACK)).all().and(kept.rgb.lessThanEqual(hi.add(HOLD_SLACK)).all()).and(kept.a.lessThanEqual(1));
      const out = vec4(0).toVar();
      If(valid.greaterThan(0.5).and(change.lessThanEqual(0)).and(within), () => {
        out.assign(kept);
      }).Else(() => {
        out.assign(resolve);
      });
      return out;
    })();
  }

  /** One output pixel: the new frame rebuilt at it from the nearest input samples, blended into its reprojected, clipped history. */
  private resolve(reversed: boolean): N {
    const beauty = this.beautyNode;
    const depth = this.sceneDepth;
    const motion = this.velocityNode;
    const history = this.historyNode;
    const jitter = this._jitterOffset;
    const pictures = this.inputs.pictures === true;
    const taps: (readonly [number, number])[] = [];
    for (let y = -1; y <= 1; y += 1) for (let x = -1; x <= 1; x += 1) taps.push([x, y]);
    return Fn(() => {
      const at = uv();
      const size = vec2(beauty.size()).toVar();
      const last = ivec2(size).sub(1);
      const pIn = at.mul(size).toVar();
      // The input sample nearest the output pixel (sample (m, n) was drawn at m + 0.5 + jitter).
      const closest = ivec2(pIn.sub(vec2(0.5).add(jitter)).round()).toVar();
      const tapAt = (x: number, y: number): N => clamp(closest.add(ivec2(x, y)), ivec2(0), last);
      // The motion of the nearest surface among five taps: an edge moves with what is in front.
      const nearest = tapAt(0, 0).toVar();
      const nearestDepth = depth.load(nearest).r.toVar();
      for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const t = tapAt(x, y);
        const d = depth.load(t).r;
        const nearer = reversed ? d.greaterThan(nearestDepth) : d.lessThan(nearestDepth);
        nearest.assign(select(nearer, t, nearest));
        nearestDepth.assign(select(nearer, d, nearestDepth));
      }
      const moving = motion.load(nearest).toVar();
      const mark = moving.z.toVar();
      if (pictures) for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) mark.assign(max(mark, motion.load(tapAt(x, y)).z));
      const was = at.sub(moving.xy.mul(vec2(0.5, -0.5)).mul(this.sinceLast)).toVar();
      // The new frame here: the taps weighed by a Gaussian fit of Blackman-Harris at their jittered places, and their
      // colours' mean and spread for the clip (rgb: the picture's alpha is the nearest sample's).
      const sum = vec3(0).toVar();
      const weights = float(0).toVar();
      const m1 = vec3(0).toVar();
      const m2 = vec3(0).toVar();
      const centre = jitter.add(0.5).sub(pIn).toVar();
      for (const [x, y] of taps) {
        const c = max(beauty.load(tapAt(x, y)).rgb, vec3(0)).toVar();
        const d = vec2(closest.add(ivec2(x, y))).add(centre);
        const w = exp(d.dot(d).mul(-2.29));
        sum.addAssign(c.mul(w));
        weights.addAssign(w);
        m1.addAssign(c);
        m2.addAssign(c.mul(c));
      }
      const current = sum.div(max(weights, 1e-5)).toVar();
      const mean = m1.div(taps.length).toVar();
      const across = at.sub(was).mul(size).length().toVar();
      const moved = clamp(across.div(MAX_MOTION_PX), 0, 1).toVar();
      const gamma = mix(float(0.5), float(1), float(1).sub(moved).pow2());
      const spread = max(m2.div(taps.length).sub(mean.mul(mean)), vec3(0)).sqrt().mul(gamma).toVar();
      const held = history.sample(was).toVar();
      const kept = clipToBox(mean.sub(spread), mean.add(spread), held.rgb);
      const drawn = wasDrawn(was, held.a);
      const stirs = across.greaterThan(LEAVES_PX).toVar();
      const character = isCharacter(moving.z).toVar();
      const leaves = character.and(stirs);
      const moves = (pictures ? pictureMoves(mark).or(leaves) : leaves).toVar();
      const left = shareLeft(carriedShare(min(held.a, float(1)), stirs), pictures ? isPicture(moving.z).or(character) : character, moves).toVar();
      const fresh = pictures ? max(pictureFreshness(mark), left) : left;
      return vec4(blendFrames(current, kept, currentShare(drawn, moved, fresh)), alphaToLeave(left, moves, character, stirs));
    })();
  }

  override dispose(): void {
    this.movingMaterial.dispose();
    this.heldMaterial.dispose();
    this.previous.dispose();
    super.dispose();
  }
}

/** The temporal upscale of `inputs.beauty` to the drawing buffer. */
export function buildTaau(inputs: TaauInputs): TaauStage {
  const node = new TemporalUpscaleNode(inputs);
  return {
    output: TSL.nodeObject(node),
    targets: node.pictures,
    holding: () => node.holding && node.previousValid.value === 1,
    setHoldAllowed(allowed) {
      node.holdAllowed = allowed;
    },
    dispose: () => node.dispose(),
  };
}
