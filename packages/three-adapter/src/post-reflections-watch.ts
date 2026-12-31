/**
 * Whether the picture shows anything a reflection lies on, asked of the GPU.
 *
 * The reflections' passes (`post-reflections-pass.ts`) cost the Iris Xe 0.7
 * to 0.9 ms of a 1080p frame at medium whatever is in view, and most views
 * (ground, wood, stone, leaves) hold no surface smooth enough to take one.
 * What a material is is not known on the CPU where a texture gives its
 * roughness, as a voxel world's does, so the drawn picture is asked.
 *
 * - **A look.** One compute pass reads the scene pass's roughness (its
 *   `normal` target's w, by the trace's own test) at one pixel of each
 *   square of {@link GLOSSY_LOOK_STEP}, another one each time, and marks a
 *   word where one is glossy: 3,600 reads at 1280 × 720. What covers a
 *   square's area is met by every look, a thing of 4 × 4 pixels by one in
 *   sixteen.
 * - **The answer** comes back a frame or two later, never waited for, one
 *   look at a time.
 * - **The rest.** Looks that met nothing for {@link REFLECTION_REST_FRAMES}
 *   frames on end let the passes rest; from then on a look is made as soon
 *   as the last one is answered, and one that meets something ends the rest.
 *   Before the first answer, and after a look that failed, nothing rests.
 * - **Its program** is built beside the frames: the first look waits for it.
 */
import { ReadbackBuffer, StorageBufferAttribute } from 'three/webgpu';
import type * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import { dropPass, passReady } from './compute-passes';
import { releaseReadback, releaseStorage } from './dispose';
import type { N } from './effects-tsl';
import { readbackOwner } from './frame-parts';
import { GLOSSY_LOOK_EVERY, GLOSSY_LOOK_STEP, REFLECTION_REST_FRAMES, REFLECTION_ROUGHNESS_MAX } from './post-reflections';
import { inRehearsal } from './stack-rehearsal';
import { texelTexture } from './texel-texture-node';

const TSL: N = TSLTyped;

const GROUP_SIDE = 8;

/** What a look dispatches and is answered with (three's WebGPU renderer). */
export interface GlossyWatchRenderer {
  compute(node: unknown): unknown;
  getArrayBufferAsync(attribute: unknown, target: unknown): Promise<unknown>;
}

/** The scene pass's targets a look reads, and the picture's size in them (pixels). */
export interface GlossyWatchPicture {
  /** The `normal` target (roughness in w). */
  readonly normal: THREE.Texture;
  readonly depth: THREE.Texture;
  readonly width: number;
  readonly height: number;
}

/** The pixel of a square the `n`th look reads: places far apart one after another, all of it covered in time (Roberts' R2 sequence). */
export function glossyLookPlace(n: number, step = GLOSSY_LOOK_STEP): [number, number] {
  const at = (share: number): number => Math.floor(((0.5 + n * share) % 1) * step);
  return [at(0.7548776662466927), at(0.5698402909980532)];
}

export class GlossyWatch {
  /** The last look that met a glossy pixel. */
  private readonly mark = new StorageBufferAttribute(new Uint32Array(1), 1);
  private readonly answer = new ReadbackBuffer(4);
  private readonly width = TSL.uniform(1, 'uint');
  private readonly height = TSL.uniform(1, 'uint');
  private readonly place = [TSL.uniform(0, 'uint'), TSL.uniform(0, 'uint')] as const;
  private readonly look = TSL.uniform(0, 'uint');
  private pass: N = null;
  private normal: N = null;
  private depth: N = null;
  private frames = 0;
  private looks = 0;
  private out = false;
  private disposed = false;
  /** The frame of the first of the looks on end that met nothing (null: the last one met something, or none is answered). */
  private clearFrom: number | null = null;

  constructor(private readonly renderer: GlossyWatchRenderer) {}

  /** Nothing a reflection lies on was in view for a while. */
  get quiet(): boolean {
    return this.clearFrom !== null && this.frames - this.clearFrom >= REFLECTION_REST_FRAMES;
  }

  /** After the scene pass of each frame: a look when one is due and none is out. */
  frame(picture: GlossyWatchPicture): void {
    const ready = passReady(this.renderer, (this.pass ??= this.build(picture.normal, picture.depth)));
    if (inRehearsal()) return;
    this.frames += 1;
    if (!ready || this.out || !(this.quiet || this.looks === 0 || this.frames % GLOSSY_LOOK_EVERY === 0)) return;
    const look = (this.looks += 1);
    const asked = this.frames;
    this.dispatch(picture);
    this.out = true;
    readbackOwner('reflections', () => this.renderer.getArrayBufferAsync(this.mark, this.answer))
      .then(() => {
        if (this.disposed) return;
        const { buffer } = this.answer;
        this.clearFrom = buffer === null || new Uint32Array(buffer, 0, 1)[0] === look ? null : (this.clearFrom ?? asked);
        if (buffer !== null) this.answer.release();
        this.out = false;
      })
      .catch(() => {
        this.clearFrom = null;
        this.out = false;
      });
  }

  private dispatch({ normal, depth, width, height }: GlossyWatchPicture): void {
    this.normal.value = normal;
    this.depth.value = depth;
    this.width.value = width;
    this.height.value = height;
    [this.place[0].value, this.place[1].value] = glossyLookPlace(this.looks);
    this.look.value = this.looks;
    this.pass.dispatchSize = [width, height, 1].map((side) => Math.ceil(side / (GLOSSY_LOOK_STEP * GROUP_SIDE)));
    void this.renderer.compute(this.pass);
  }

  private build(normal: THREE.Texture, depth: THREE.Texture): N {
    this.normal = texelTexture(normal);
    this.depth = texelTexture(depth);
    const mark: N = TSL.storage(this.mark, 'uint', 1).toAtomic();
    const along = (axis: 'x' | 'y', place: N): N => TSL.workgroupId[axis].mul(GROUP_SIDE).add(TSL.localId[axis]).mul(GLOSSY_LOOK_STEP).add(place);
    const pass: N = TSL.Fn(() => {
      const x = along('x', this.place[0]).toVar();
      const y = along('y', this.place[1]).toVar();
      TSL.If(x.lessThan(this.width).and(y.lessThan(this.height)), () => {
        const p = TSL.ivec2(TSL.int(x), TSL.int(y)).toVar();
        TSL.If(this.depth.load(p).x.lessThan(1).and(this.normal.load(p).w.lessThanEqual(REFLECTION_ROUGHNESS_MAX)), () => {
          TSL.atomicStore(mark.element(0), this.look);
        });
      });
    })().compute([1, 1, 1], [GROUP_SIDE, GROUP_SIDE]).setName('tl-reflections-watch');
    pass.name = 'glossy look';
    return pass;
  }

  dispose(): void {
    this.disposed = true;
    dropPass(this.pass);
    releaseStorage(this.renderer as never, [this.mark]);
    releaseReadback(this.answer);
  }
}
