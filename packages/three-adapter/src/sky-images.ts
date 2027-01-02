/**
 * The pictures of skies, each loaded and sent to the GPU once, whatever shows it: the picture behind the scene, the
 * dome it is on while two skies fade into each other, and the light made from it.
 *
 * What three draws behind a scene is a cube. A wide picture (equirect) it turns into one itself, in the frame that first
 * shows it: six faces as wide as the picture is high, a hundred megabytes for a common one. Here that cube is made
 * ahead, a face a frame at most (`draw-slices.ts`), and handed out once it is whole.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';
import { CubeRenderTarget, NodeMaterial } from 'three/webgpu';
import { frameArbiter } from '@thirdlight/shared';

import { DrawSlices, type DrawingRenderer } from './draw-slices';
import type { N } from './effects-tsl';
import type { SkyLike } from './environment';
import { NO_TURNS, type TurnsLike } from './light-abilities';
import { skyStruct } from './sky-numbers';

const TSL: N = TSLTyped;

/** The texels of a cube made in a frame: one face of a picture 2,048 high, about half a millisecond of an integrated GPU. */
const FRAME_TEXELS = 2048 * 2048;

/** What there is of a sky's picture. */
export interface SkyPicture {
  /** The picture as it came: a wide one, or a cube of six (null: not loaded yet, or never). */
  readonly image: THREE.Texture | null;
  /** The cube three draws behind the scene (null: not whole yet). */
  readonly background: THREE.Texture | null;
  /** It cannot be loaded. */
  readonly failed: boolean;
}

interface Kept {
  image: THREE.Texture | null;
  background: THREE.Texture | null;
  failed: boolean;
  /** The cube made of a wide picture. */
  cube: CubeRenderTarget | null;
}

export interface SkyImagesDeps {
  readonly renderer: DrawingRenderer & { readonly backend?: { readonly isWebGPUBackend?: boolean } };
  readonly loadTexture: (assetId: string) => Promise<THREE.Texture | null>;
  /** A picture came: a frame is to be drawn for it. */
  readonly arrived: () => void;
  readonly now?: () => number;
  readonly turns?: TurnsLike;
}

/** `image` on a canvas: what WebGL 2 turns upside down as asked (an ImageBitmap it takes as it is). */
function onCanvas(image: unknown): unknown {
  const { width, height } = image as { width?: number; height?: number };
  if (typeof document === 'undefined' || typeof HTMLCanvasElement === 'undefined' || width === undefined || height === undefined || image instanceof HTMLCanvasElement) return image;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  if (g === null) return image;
  g.drawImage(image as CanvasImageSource, 0, 0);
  return canvas;
}

export class SkyImages {
  private readonly kept = new Map<string, Kept>();
  private readonly loads = new Map<string, Promise<THREE.Texture | null>>();
  private readonly slices: DrawSlices;
  private readonly now: () => number;
  private readonly turns: TurnsLike;
  /** What turns a wide picture into a cube, as three does it. */
  private box: { readonly mesh: THREE.Mesh; readonly image: { value: THREE.Texture } } | null = null;
  /** The picture whose cube is being made. */
  private making: Kept | null = null;
  private gone = false;
  /** Something there is of a picture changed since it was last asked. */
  private changed = false;

  constructor(private readonly d: SkyImagesDeps) {
    this.slices = new DrawSlices(d.renderer, (target, level) => (target.width >> level) ** 2);
    this.now = d.now ?? (() => performance.now());
    this.turns = d.turns ?? NO_TURNS;
  }

  /** What there is of `sky`'s picture; it is loaded from the first time on that it is asked for. */
  of(sky: SkyLike): SkyPicture {
    const struct = skyStruct(sky);
    let k = this.kept.get(struct);
    if (k === undefined) {
      this.kept.set(struct, (k = { image: null, background: null, failed: false, cube: null }));
      this.load(sky, struct, k);
    }
    return k;
  }

  /** Nothing shows any but these: the others go. */
  keep(structs: ReadonlySet<string>): void {
    for (const [struct, k] of this.kept) {
      if (structs.has(struct)) continue;
      this.kept.delete(struct);
      this.free(k);
    }
  }

  /** Whether a picture came, or was made whole, since this was last asked. */
  takeChange(): boolean {
    const c = this.changed;
    this.changed = false;
    return c;
  }

  /** Before a frame is drawn: go on with the cubes to be made (`whole`: all of them now). Whether some are left. */
  frame(whole: boolean): boolean {
    for (;;) {
      this.making ??= [...this.kept.values()].find((k) => k.image !== null && k.background === null) ?? null;
      const k = this.making;
      if (k === null) return false;
      if (!this.goOn(k, whole)) return true;
      this.making = null;
      k.background = k.cube!.texture;
      this.changed = true;
      if (!whole) return [...this.kept.values()].some((o) => o.image !== null && o.background === null);
    }
  }

  dispose(): void {
    this.gone = true;
    this.keep(new Set());
    if (this.box === null) return;
    this.box.mesh.geometry.dispose();
    (this.box.mesh.material as THREE.Material).dispose();
    this.box = null;
  }

  private free(k: Kept): void {
    if (this.making === k) {
      this.making = null;
      this.slices.restart();
    }
    const { cube, image } = k;
    if (cube === null && image === null) return;
    if (this.gone) {
      cube?.dispose();
      image?.dispose();
    } else {
      this.turns.retire(() => {
        cube?.dispose();
        image?.dispose();
      });
    }
  }

  private texture(id: string): Promise<THREE.Texture | null> {
    let p = this.loads.get(id);
    if (p === undefined) this.loads.set(id, (p = this.d.loadTexture(id).catch(() => null)));
    return p;
  }

  private load(sky: SkyLike, struct: string, k: Kept): void {
    const faces = sky.cube !== undefined && sky.cube.length === 6 ? sky.cube : null;
    if (faces === null && sky.texture === undefined) {
      k.failed = true;
      return;
    }
    void Promise.all((faces ?? [sky.texture!]).map((id) => this.texture(id))).then((images) => {
      if (this.gone || this.kept.get(struct) !== k) return;
      this.changed = true;
      if (images.some((t) => t === null)) k.failed = true;
      else if (faces !== null) {
        const cube = new THREE.CubeTexture((images as THREE.Texture[]).map((t) => t.image as HTMLImageElement));
        cube.colorSpace = THREE.SRGBColorSpace;
        cube.needsUpdate = true;
        k.image = k.background = cube;
      } else k.image = this.wide((images as [THREE.Texture])[0]);
      this.d.arrived();
    });
  }

  /** The wide picture `t` shows, drawn at its own size alone: no smaller copies of it are made. */
  private wide(t: THREE.Texture): THREE.Texture {
    const webgpu = this.d.renderer.backend?.isWebGPUBackend === true;
    const image = new THREE.Texture((webgpu ? t.image : onCanvas(t.image)) as HTMLImageElement);
    image.mapping = THREE.EquirectangularReflectionMapping;
    image.colorSpace = THREE.SRGBColorSpace;
    // The lookup wants the top row at the top (v = 1), as of any texture of three's.
    image.flipY = true;
    image.generateMipmaps = false;
    image.minFilter = THREE.LinearFilter;
    image.needsUpdate = true;
    return image;
  }

  /** Go on with `k`'s cube. Whether it is whole. */
  private goOn(k: Kept, whole: boolean): boolean {
    const image = k.image!;
    if (this.box === null) {
      const material = new NodeMaterial();
      const node = TSL.texture(image, TSL.equirectUV(TSL.positionWorldDirection), 0);
      material.colorNode = node;
      material.side = THREE.BackSide;
      material.blending = THREE.NoBlending;
      material.depthTest = material.depthWrite = false;
      this.box = { mesh: new THREE.Mesh(new THREE.BoxGeometry(5, 5, 5), material), image: node };
    }
    const { box, slices } = this;
    if (k.cube === null) {
      k.cube = new CubeRenderTarget((image.image as { height: number }).height, { type: image.type, colorSpace: THREE.SRGBColorSpace, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: image.magFilter, depthBuffer: false });
      slices.restart();
    }
    box.image.value = image;
    const camera = new THREE.CubeCamera(1, 10, k.cube as unknown as THREE.WebGLCubeRenderTarget);
    const draw = (): void => camera.update(slices.renderer as never, box.mesh as unknown as THREE.Scene);
    if (whole) return slices.run(draw, null);
    const ms = slices.waits ? 0 : frameArbiter.grant('skyLight');
    if (ms <= 0) return false;
    const t0 = this.now();
    try {
      return slices.run(draw, { cost: FRAME_TEXELS, goesOn: () => this.now() - t0 < ms });
    } finally {
      frameArbiter.took('skyLight', this.now() - t0);
    }
  }
}
