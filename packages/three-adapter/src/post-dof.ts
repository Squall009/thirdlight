/**
 * Depth of field: the picture with what is further from the focus, or nearer than it, blurred the more the further it
 * is off. What gives a pixel its blur, and why nothing sharp runs into it, is in `dof-gather.ts`; this draws it:
 *
 * 1. *source* (half the picture's size): what of each square of four pixels is blurred, how far away that is, and how
 *    many of the four it is;
 * 2. *tiles*, *reach*: for each tile, how far a near thing in it or beside it blurs, and where the nearest blurred thing
 *    there is: a pixel looks no further than that, and not at all where nothing is blurred;
 * 3. *gather* (half size): each pixel's near and far layer, from up to `DOF_TAPS_MAX` points of a spiral. Nine
 *    neighbours take turns with the points of one spiral;
 * 4. *even* (half size): each 3 × 3 averaged, so every pixel has them all;
 * 5. *picture* (full size): each pixel between its layers. One that always stays sharp (a sprite marked so,
 *    `sprite-mark.ts`; what is held in the view, before which nothing stands) takes none of them; where something
 *    blurred stands before it, it gathers that by itself.
 *
 * A stage of the engine's own because three's takes every pixel round one that is blurred: the colours of what is
 * sharp run out of it as a halo.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import {
  DOF_BEFORE,
  DOF_BEFORE_TAPS,
  DOF_FAR_AWAY,
  DOF_PHASES,
  DOF_SEEN,
  DOF_TILE_MIN,
  dofBefore,
  dofCircle,
  dofLayers,
  dofOwn,
  dofShown,
  dofSource,
  dofTap,
  dofTaps,
  dofTileSide,
  dofUnder,
  type DofAbout,
  type DofLens,
  type DofPixel,
  type DofSum,
  type DofTexel,
} from './dof-gather';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS as O } from './field-ops';
import { isHeldDepth } from './held-draws';
import { drawIntoOwnTarget } from './own-target-draw';
import { drawInPart, partTexture, type PictureRooms, type ScenePicture, type TargetRoom } from './picture-part';
import { staysSharp } from './sprite-mark';
import { GOLDEN_ANGLE } from './surface-probes';

const TSL: N = TSLTyped;
const { Fn, If, Loop, abs, clamp, cos, float, floor, int, ivec2, max, min, perspectiveDepthToViewZ, select, sin, sqrt, uniform, uv, vec2, vec3, vec4 } = TSL;

/** A disc's radius at full blur, as a share of the look's blur limit (itself a share of the picture's width). */
const RADIUS_SHARE = 0.4;
const HALF = 0.5;
/** The tiles' textures have room for the most there are. */
const TILES = HALF / DOF_TILE_MIN;
/** The least a half-size texture holds as a number of full precision: what black is put up by, so that it has a sign. */
const LEAST = 2 ** -14;

export interface DofNumbers {
  /** What is sharp (m). */
  readonly focus: number;
  readonly aperture: number;
  /** The blur limit, a share of the picture's width. */
  readonly maxBlur: number;
}

export interface DofInputs {
  /** The picture so far, a texture node. */
  readonly color: N;
  readonly picture: ScenePicture;
  /** The game draws sprites: some may be marked to stay in focus. */
  readonly pictures: boolean;
  /** The picture's size in the frame about to be drawn. */
  size(): Readonly<TargetRoom>;
  /** The sizes its textures are made at (null: the picture's own). */
  readonly rooms: PictureRooms | null;
}

export interface DofStage {
  /** The picture, blurred where it is out of focus: a texture node. */
  readonly output: N;
  /** The node that draws it each frame. */
  readonly drawn: N;
  /** What its passes draw into. */
  readonly targets: readonly THREE.RenderTarget[];
  set(numbers: DofNumbers): void;
  dispose(): void;
}

/** One of the stage's targets with its picture's part of it, as its other passes read it. */
interface Layer {
  readonly target: THREE.RenderTarget;
  /** Its textures' pictures. */
  readonly nodes: readonly N[];
  /** The size its texture is made at, where nothing else says. */
  readonly own: TargetRoom;
}

function layer(rooms: PictureRooms | null, share: number, count = 1): Layer {
  const own: TargetRoom = { width: 1, height: 1 };
  const target = new THREE.RenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, count });
  const part = drawInPart(target, rooms?.at(share) ?? own);
  return { target, own, nodes: target.textures.map((t) => partTexture(t, part)) };
}

function size({ target, own }: Layer, width: number, height: number): void {
  own.width = width;
  own.height = height;
  target.setSize(width, height);
}

/** Point `m` of a spiral of `points` over a disc `reach` wide: how far out it is, and where. */
function onSpiral(m: N, points: N, reach: N): { away: N; at: N } {
  const away = sqrt(m.add(0.5).div(points)).mul(reach).toVar();
  const turn = m.mul(GOLDEN_ANGLE);
  return { away, at: vec2(cos(turn), sin(turn)).mul(away) };
}
const add = (sum: N, rgb: N, share: N): void => sum.addAssign(vec4(rgb.mul(share), share));
const sumOf = (v: N): DofSum<N> => ({ rgb: v.rgb, share: v.a });
const packed = (s: DofSum<N>): N => vec4(s.rgb, s.share);

/** The frame passes of a depth of field, drawn before its picture is read. */
class DofPassNode extends (THREE.Node as unknown as new (type: string) => { updateBeforeType: string; [k: string]: unknown }) {
  static get type(): string {
    return 'DofPassNode';
  }

  constructor(private readonly draw: (renderer: THREE.WebGPURenderer) => void) {
    super('vec4');
    this.updateBeforeType = TSL.NodeUpdateType.FRAME;
  }

  setup(): N {
    return vec4(0);
  }

  updateBefore(frame: { renderer: THREE.WebGPURenderer }): void {
    this.draw(frame.renderer);
  }
}

export function buildDof(inputs: DofInputs): DofStage {
  const { color, picture, rooms } = inputs;
  const depth: N = picture.getTextureNode('depth');
  const scene: N = picture.getTextureNode('output');
  const [source, tiles, reach, gathered, evened, shown] = [layer(rooms, HALF), layer(rooms, TILES), layer(rooms, TILES), layer(rooms, HALF, 2), layer(rooms, HALF, 2), layer(rooms, 1)];

  const full = uniform(new THREE.Vector2(1, 1));
  const half = uniform(new THREE.Vector2(1, 1));
  const tileSide = uniform(DOF_TILE_MIN, 'int');
  const lens: DofLens<N> = { focus: uniform(1), range: uniform(1), radius: uniform(0) };

  const pixelAt = (texel: N): DofPixel<N, N> => {
    const c = color.load(ivec2(texel)).toVar();
    const d = depth.load(ivec2(texel)).x.toVar();
    return {
      // Nothing endless goes into an average.
      rgb: clamp(c.rgb, 0, DOF_FAR_AWAY),
      alpha: clamp(c.a, 0, 1),
      at: perspectiveDepthToViewZ(d, picture._cameraNear, picture._cameraFar).negate().toVar(),
      keeps: (inputs.pictures ? isHeldDepth(d, picture).or(staysSharp(scene.load(ivec2(texel)).a)) : isHeldDepth(d, picture)).toVar(),
    };
  };
  /** The texel of the source `at` a place over it, and what it is. */
  const sourceAt = (at: N): { rgb: N; is: DofTexel<N> } => {
    const s = source.nodes[0]!.load(ivec2(clamp(floor(at), vec2(0), half.sub(1)))).toVar();
    const part = float(1).add(select(s.r.lessThan(0), float(1), float(0))).add(select(s.g.lessThan(0), float(2), float(0))).div(4);
    return { rgb: abs(s.rgb).sub(vec3(LEAST, LEAST, 0)), is: { at: s.a, circle: dofCircle(O, s.a, lens).toVar(), part } };
  };
  /** How far near things blur about a place of the source, how far anything does, and where the nearest that is blurred is. */
  const reachAt = (at: N): N => reach.nodes[0]!.load(ivec2(floor(at).div(tileSide))).toVar();
  /** This pass's pixel, in whole texels of a picture of `size`. */
  const here = (size: N): N => floor(uv().mul(size)).toVar();

  const sourcePass = Fn(() => {
    const first = here(half).mul(2).toVar();
    const pixels = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => pixelAt(min(first.add(vec2(x, y)), full.sub(1))));
    const { rgb, at, part } = dofSource(O, pixels, lens);
    // No light is below 0: the signs of red and green are free to say how many of the four pixels it is.
    const more = part.mul(4).sub(0.5).floor().toVar();
    const signs = vec3(select(more.mod(2).greaterThan(0), float(-1), float(1)), select(more.greaterThan(1), float(-1), float(1)), 1);
    return vec4(rgb.add(vec3(LEAST, LEAST, 0)).mul(signs), at);
  });
  const tilesPass = Fn(() => {
    const first = here(half.div(tileSide).ceil()).mul(tileSide).toVar();
    const most = vec4(0, 0, DOF_FAR_AWAY, 1).toVar();
    Loop(tileSide, tileSide, ({ i, j }: { i: N; j: N }) => {
      const { is } = sourceAt(first.add(vec2(i, j)));
      const wide = abs(is.circle).toVar();
      most.x.assign(max(most.x, is.circle.negate()));
      most.y.assign(max(most.y, wide));
      most.z.assign(min(most.z, select(wide.lessThan(DOF_SEEN.from), float(DOF_FAR_AWAY), is.at)));
    });
    return most;
  });
  const reachPass = Fn(() => {
    const count = half.div(tileSide).ceil();
    const at = here(count);
    const most = vec4(0, 0, DOF_FAR_AWAY, 1).toVar();
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++) {
        const t = tiles.nodes[0]!.load(ivec2(clamp(at.add(vec2(x, y)), vec2(0), count.sub(1)))).toVar();
        most.xy.assign(max(most.xy, t.xy));
        most.z.assign(min(most.z, t.z));
      }
    return most;
  });

  const [nearOut, farOut] = [TSL.property('vec4'), TSL.property('vec4')];
  const gatherPass = Fn(() => {
    const at = here(half);
    const { rgb, is } = sourceAt(at);
    const most = reachAt(at);
    const about: DofAbout<N> = { near: most.x, nearest: most.z };
    const far = max(abs(is.circle), most.x).toVar();
    const own = dofOwn(O, is, about);
    const near = vec4(0).toVar();
    const rest = vec4(0).toVar();
    const of = float(own.of).toVar();
    add(near, rgb, own.near);
    add(rest, rgb, own.far);
    If(far.greaterThanEqual(DOF_SEEN.from), () => {
      const taps = dofTaps(O, far).toVar();
      const phase = at.x.mod(3).add(at.y.mod(3).mul(3)).toVar();
      Loop(int(taps), ({ i }: { i: N }) => {
        const { away, at: off } = onSpiral(float(i).mul(DOF_PHASES).add(phase), taps.mul(DOF_PHASES), far);
        const tap = sourceAt(at.add(0.5).add(off));
        const gives = dofTap(O, is, tap.is, away, about);
        add(near, tap.rgb, gives.near);
        add(rest, tap.rgb, gives.far);
        of.addAssign(gives.of);
      });
    });
    const layers = dofLayers(O, is, sumOf(near), sumOf(rest), of);
    nearOut.assign(packed(layers.near));
    farOut.assign(packed(layers.far));
    return vec4(0);
  });
  const evenPass = Fn(() => {
    const at = here(half);
    // As far as the blur reaches: a narrow one has its few points in each pixel already.
    const shares = clamp(vec2(reachAt(at).x, abs(sourceAt(at).is.circle)).sub(0.5), 0, 1).toVar();
    const sums = [vec4(0).toVar(), vec4(0).toVar()];
    for (let y = -1; y <= 1; y++)
      for (let x = -1; x <= 1; x++) {
        const texel = ivec2(clamp(at.add(vec2(x, y)), vec2(0), half.sub(1)));
        gathered.nodes.forEach((l, i) => sums[i]!.addAssign(l.load(texel).mul(x === 0 && y === 0 ? float(1) : i === 0 ? shares.x : shares.y)));
      }
    nearOut.assign(sums[0]!.div(shares.x.mul(8).add(1)));
    farOut.assign(sums[1]!.div(shares.y.mul(8).add(1)));
    return vec4(0);
  });

  const shownPass = Fn(() => {
    const texel = here(full);
    const p = pixelAt(texel);
    const at = texel.add(0.5).mul(HALF).toVar();
    const about = reachAt(at);
    const [near, far] = evened.nodes.map((l) => l.sample(at.div(half)).toVar()) as [N, N];
    const out = vec4(p.rgb, p.alpha).toVar();
    If(about.y.greaterThanEqual(DOF_SEEN.from), () => {
      const blurred = (): void => {
        const { rgb, alpha } = dofShown(O, p, sumOf(near), sumOf(far), lens);
        out.assign(vec4(rgb, alpha));
      };
      if (!inputs.pictures) return void If(p.keeps.not(), blurred);
      If(p.keeps, () => {
        If(about.z.lessThan(p.at.sub(DOF_BEFORE.from)), () => {
          // What stands before it is nearer than the focus, or blurs less than it would itself.
          const wide = max(about.x, dofCircle(O, p.at, lens)).toVar();
          const sum = vec4(0).toVar();
          const of = float(0).toVar();
          Loop(DOF_BEFORE_TAPS, ({ i }: { i: N }) => {
            const { away, at: off } = onSpiral(float(i), float(DOF_BEFORE_TAPS), wide);
            const tap = sourceAt(at.add(off));
            const gives = dofBefore(O, p.at, tap.is, away, wide);
            add(sum, tap.rgb, gives.share);
            of.addAssign(gives.of);
          });
          const { rgb, alpha } = dofUnder(O, p, sumOf(sum), of);
          out.assign(vec4(rgb, alpha));
        });
      }).Else(blurred);
    });
    return out;
  });

  const material = (name: string, node: N, two = false): THREE.NodeMaterial => {
    const m = new THREE.NodeMaterial();
    m.name = `depth of field: ${name}`;
    if (two) {
      m.colorNode = node;
      (m as unknown as { outputNode: N }).outputNode = TSL.outputStruct(nearOut, farOut);
    } else m.fragmentNode = node;
    return m;
  };
  const passes: readonly (readonly [THREE.NodeMaterial, Layer])[] = [
    [material('source', sourcePass()), source],
    [material('tiles', tilesPass()), tiles],
    [material('reach', reachPass()), reach],
    [material('gather', gatherPass(), true), gathered],
    [material('even', evenPass(), true), evened],
    [material('picture', shownPass()), shown],
  ];

  const quad = new THREE.QuadMesh(passes[0]![0]);
  let maxBlur = 0;
  let state: unknown;
  const draw = (renderer: THREE.WebGPURenderer): void => {
    const { width, height } = inputs.size();
    const [w, h] = [Math.ceil(width / 2), Math.ceil(height / 2)];
    const radius = RADIUS_SHARE * maxBlur * width * HALF;
    const side = dofTileSide(radius);
    (full.value as THREE.Vector2).set(width, height);
    (half.value as THREE.Vector2).set(w, h);
    tileSide.value = side;
    lens.radius.value = radius;
    for (const l of [source, gathered, evened]) size(l, w, h);
    for (const l of [tiles, reach]) size(l, Math.ceil(w / side), Math.ceil(h / side));
    size(shown, width, height);
    state = THREE.RendererUtils.resetRendererState(renderer, state as never);
    try {
      renderer.setClearColor(0x000000, 0);
      for (const [m, { target }] of passes) {
        quad.material = m;
        quad.name = m.name;
        drawIntoOwnTarget(renderer, target, () => quad.render(renderer));
      }
    } finally {
      THREE.RendererUtils.restoreRendererState(renderer, state as never);
    }
  };
  const drawn: N = TSL.nodeObject(new DofPassNode(draw));

  return {
    output: partTexture(shown.target.texture, shown.nodes[0]!.part, drawn),
    drawn,
    targets: passes.map(([, l]) => l.target),
    set(numbers) {
      maxBlur = numbers.maxBlur;
      lens.focus.value = numbers.focus;
      lens.range.value = Math.max(1e-3, numbers.maxBlur / Math.max(1e-6, numbers.aperture));
    },
    dispose() {
      for (const [m, { target }] of passes) {
        m.dispose();
        target.dispose();
      }
    },
  };
}
