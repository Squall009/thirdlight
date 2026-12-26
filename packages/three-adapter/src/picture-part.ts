/**
 * A picture drawn into part of a target that stays.
 *
 * Dynamic resolution draws the picture at one scale now and at another soon. Targets sized to each scale are made
 * again at every step (23 textures at Medium, some 50 MB at 1080p), and whatever reads one binds the new texture: for
 * the histories the lit programs read, that is every lit draw of the scene, all in one frame. Here a target's texture
 * is made once, at the size the largest scale needs (its room), and a smaller picture is drawn into its corner; a step
 * is then a viewport and a few numbers. The target's own `width` and `height` are the picture's, which is what three
 * and the passes ask them for (`screenUV`, `screenSize`, the depth pyramid's source); only its textures are larger.
 * What reads the picture gives places over it (0 to 1), as from any texture, and the node moves them into the part
 * (`PartTextureNode`).
 *
 * WebGPU only: on WebGL 2 three turns a target's rows over by its texture's whole height, so targets follow the scale
 * there (a room no larger than the picture).
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { UntransformedTextureNode } from './texel-texture-node';

const TSL: N = TSLTyped;
const { min, perspectiveDepthToViewZ, renderGroup, uniform } = TSL;

/** The size a target's texture is made at, at least (pixels; whoever holds it may change it). */
export interface TargetRoom {
  width: number;
  height: number;
}

/** Where in a texture its picture is, in a shader. */
export class PicturePart {
  /** The picture's share of the texture (xy), and the last place a filtered read takes nothing from beside it (zw). */
  readonly share: N = uniform(new THREE.Vector4(1, 1, 1, 1));
  /** The picture's size in pixels. */
  readonly size: N = uniform(new THREE.Vector2(1, 1));

  /** `perRender`: read by the scene's own programs (one uniform for all of a render's draws). */
  constructor(perRender = false) {
    if (perRender) for (const u of [this.share, this.size]) u.setGroup(renderGroup);
  }

  /** A picture of `width` × `height` pixels in a texture of `room`'s. */
  set(width: number, height: number, room: Readonly<TargetRoom>): void {
    (this.share.value as THREE.Vector4).set(width / room.width, height / room.height, (width - 0.5) / room.width, (height - 0.5) / room.height);
    (this.size.value as THREE.Vector2).set(width, height);
  }

  copy(from: PicturePart): void {
    (this.share.value as THREE.Vector4).copy(from.share.value as THREE.Vector4);
    (this.size.value as THREE.Vector2).copy(from.size.value as THREE.Vector2);
  }
}

const parts = new WeakMap<THREE.RenderTarget, PicturePart>();

/** The part of `target`'s texture its picture takes (null: all of it). */
export function partOf(target: THREE.RenderTarget | null): PicturePart | null {
  return target === null ? null : (parts.get(target) ?? null);
}

/** The size of `target`'s texture, which its picture may take a part of. */
export function textureSizeOf(target: THREE.RenderTarget): Readonly<TargetRoom> {
  return target.texture.image as TargetRoom;
}

/**
 * From here on `target` draws a picture of the size it is given (`setSize`) into the corner of a texture of `room`'s
 * size, which is made again only when the room changes or a picture outgrows it. Its layers stay as they are.
 */
export function drawInPart(target: THREE.RenderTarget, room: Readonly<TargetRoom>): PicturePart {
  const part = new PicturePart();
  const made = { width: target.width, height: target.height };
  const make = target.setSize;
  target.setSize = (width: number, height: number, depth = target.depth): void => {
    const w = Math.max(width, room.width);
    const h = Math.max(height, room.height);
    // three makes the texture again when the size is not the target's: the texture's here, not the last picture's.
    target.width = made.width;
    target.height = made.height;
    make.call(target, w, h, depth);
    made.width = w;
    made.height = h;
    target.width = width;
    target.height = height;
    target.viewport.set(0, 0, width, height);
    target.scissor.set(0, 0, width, height);
    part.set(width, height, made);
  };
  parts.set(target, part);
  return part;
}

/** The rooms of a stack's targets: the screen's size at the largest scale it may come to draw at. */
export class PictureRooms {
  private readonly rooms = new Map<number, TargetRoom>();
  private readonly screen = new THREE.Vector2();

  constructor(
    private readonly renderer: { getDrawingBufferSize(out: THREE.Vector2): THREE.Vector2 },
    /** The largest scale. */
    public most: number,
  ) {}

  /** The room of a target drawn at `share` of the scene pass's size, however its size is rounded (`follow` keeps it). */
  at(share = 1): Readonly<TargetRoom> {
    let room = this.rooms.get(share);
    if (room === undefined) this.rooms.set(share, (room = { width: 1, height: 1 }));
    return room;
  }

  /** Before a frame: the rooms for the screen as it is now. */
  follow(): void {
    this.renderer.getDrawingBufferSize(this.screen);
    for (const [share, room] of this.rooms) {
      room.width = Math.max(1, Math.ceil(this.screen.x * this.most * share));
      room.height = Math.max(1, Math.ceil(this.screen.y * this.most * share));
    }
  }
}

const Base = UntransformedTextureNode as unknown as new (value: THREE.Texture) => {
  sampler: boolean;
  gatherNode: N;
  sample(at: N): N;
  load(at: N): N;
  setup(builder: N): N;
  setupUV(builder: N, uvNode: N): N;
  size(level?: N): N;
  clone(): N;
};

/** A texture read as if the picture in it were all of it: `sample` takes places over the picture, `size` is the picture's (a `load` takes its pixels, as they are). */
export class PartTextureNode extends Base {
  /** Where in the texture the picture is (null: it fills it). */
  part: PicturePart | null = null;
  /** The node that draws the picture (null: drawn elsewhere): built with this one, so its frame is drawn before the read. */
  drawnBy: N = null;

  override setup(builder: N): N {
    if (this.drawnBy !== null) builder.getNodeProperties(this).drawnBy = this.drawnBy;
    return super.setup(builder);
  }

  override setupUV(builder: N, uvNode: N): N {
    const at = super.setupUV(builder, uvNode);
    return this.sampler && this.part !== null ? min(at.mul(this.part.share.xy), this.part.share.zw) : at;
  }

  override size(level?: N): N {
    return this.part === null ? super.size(level) : this.part.size;
  }

  override clone(): N {
    const node = super.clone();
    node.part = this.part;
    node.drawnBy = this.drawnBy;
    return node;
  }
}

/** `texture`'s picture as a texture node (`drawnBy`: the node that draws it each frame). */
export function partTexture(texture: THREE.Texture, part: PicturePart, drawnBy: N = null): N {
  const node = new PartTextureNode(texture);
  node.part = part;
  node.drawnBy = drawnBy;
  return TSL.nodeObject(node);
}

/** The picture one of three's display nodes draws (`getTextureNode`), drawn into part of a texture of `room`'s size from here on. */
export function displayedInPart(node: N, room: Readonly<TargetRoom>): N {
  const texture = node.getTextureNode().value as THREE.Texture;
  return partTexture(texture, drawInPart(texture.renderTarget as THREE.RenderTarget, room), node);
}

/** What the post stack's stages read of its scene pass (three's pass node is one). */
export interface ScenePicture {
  getTextureNode(name?: string): N;
  getViewZNode(): N;
  readonly _cameraNear: N;
  readonly _cameraFar: N;
}

/** The scene pass `pass` as its stages read it, its picture in `part` of its textures. */
export function pictureOf(pass: N, part: PicturePart): ScenePicture {
  const nodes = new Map<string, N>();
  const read = (name = 'output'): N => {
    let node = nodes.get(name);
    if (node === undefined) nodes.set(name, (node = partTexture(pass.getTexture(name) as THREE.Texture, part, pass)));
    return node;
  };
  return { getTextureNode: read, getViewZNode: () => perspectiveDepthToViewZ(read('depth'), pass._cameraNear, pass._cameraFar), _cameraNear: pass._cameraNear, _cameraFar: pass._cameraFar };
}

/** Whether a renderer's targets can hold a picture in part of their textures. */
export function drawsInPart(renderer: object): boolean {
  return (renderer as { backend?: { isWebGPUBackend?: boolean } | null }).backend?.isWebGPUBackend === true;
}
