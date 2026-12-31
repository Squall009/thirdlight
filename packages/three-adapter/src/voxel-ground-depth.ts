/**
 * How far away a voxel world's near ground and walls are, put into the depth before a picture's opaque things are
 * drawn.
 *
 * They fill most of a picture and are drawn after everything that stands on them (`voxel-ground-pool.ts`), which spares
 * them what the props hide. What *they* hide was shaded all the same: every prop behind a wall, and every wall behind a
 * wall that another of their draws comes with later. A depth of its own first costs their corners once more and shades
 * nothing; after it the depth test keeps out all that lies behind.
 *
 * It must never hold a surface that its own draw then does not draw: the picture would have a hole there. So it takes
 * its surfaces from the lists of the shared draws themselves, as they stand when it is drawn, and none of a draw a live
 * frame may leave out (`first-draws.ts`); where nothing is left out for a program (a capture), or for a camera that is no
 * picture's, it draws nothing. It lies a little behind the surfaces it stands for (they are placed by another program,
 * which may round otherwise), so each still passes in front of it and ends in the depth as it is.
 *
 * Only what is near takes part: a wall some way off fills little of the picture and hides little, and has as many corners.
 */
import * as THREE from 'three';
import type { IndirectStorageBufferAttribute } from 'three/webgpu';

import type { CopyGeometryChunk } from './copy-geometry-pool';
import { disposeObjectTree, disposeSharingGeometry } from './dispose';
import { choosesWhatIsDrawn } from './draw-hooks';
import { mayBeLeftOut } from './first-draws';
import { drawnLive } from './node-builds';
import { OCCLUDER_EARLY_RENDER_ORDER } from './occluders';
import { DECAL_LAYERS_KEY, DRAWS_SURFACES_KEY } from './projected-decals';

/** The page flag that leaves the depth to the draws themselves (`?groundDepth=off`: a comparison). */
export const GROUND_DEPTH_URL_PARAM = 'groundDepth';

/** Whether a page's query string has it go first (anything but `off`). */
export function groundDepthFromUrl(search: string): boolean {
  return new URLSearchParams(search).get(GROUND_DEPTH_URL_PARAM) !== 'off';
}

/** Before every other opaque draw. */
export const GROUND_DEPTH_RENDER_ORDER = 2 * OCCLUDER_EARLY_RENDER_ORDER;

/** How far from the eye (metres) a surface may begin that takes part. */
export const GROUND_DEPTH_REACH = 64;

/** A shared draw of surfaces. */
export interface DepthSource {
  readonly mesh: THREE.Mesh;
  /** What each picture draws of it: the byte offsets of its arguments, of which the first `near` are those of the near surfaces. */
  readonly views: readonly { readonly offsets: readonly number[]; readonly near: number }[];
}

type IndirectGeometry = THREE.BufferGeometry & { indirect: IndirectStorageBufferAttribute | null; indirectOffset: number | number[] };

/** The depth of the surfaces of one shared buffer. */
interface BufferDepth {
  readonly mesh: THREE.Mesh<IndirectGeometry, THREE.Material>;
  readonly sources: DepthSource[];
}

export class GroundDepth {
  private readonly buffers = new Map<CopyGeometryChunk, BufferDepth>();

  /**
   * @param root where the shared draws hang.
   * @param material the depth of a pooled surface (`VoxelSurface.groundDepth`).
   * @param args the arguments the shared draws draw by.
   * @param pictureOf which picture a camera draws (-1: none).
   */
  constructor(
    private readonly root: THREE.Object3D,
    private readonly material: THREE.Material,
    private readonly args: IndirectStorageBufferAttribute,
    private readonly pictureOf: (camera: THREE.Camera) => number,
  ) {}

  /** The shared draws there are now, by the buffer their surfaces lie in. */
  follow(draws: Iterable<readonly [CopyGeometryChunk, readonly DepthSource[]]>): void {
    for (const b of this.buffers.values()) b.sources.length = 0;
    for (const [buffer, sources] of draws) {
      let b = this.buffers.get(buffer);
      if (b === undefined) this.buffers.set(buffer, (b = this.make(buffer.geometry)));
      b.sources.push(...sources);
    }
    for (const [buffer, b] of this.buffers) {
      if (b.sources.length === 0) this.drop(buffer, b);
      else b.mesh.visible = b.sources.some((s) => s.views.some((v) => v.near > 0));
    }
  }

  dispose(): void {
    for (const [buffer, b] of this.buffers) this.drop(buffer, b);
  }

  private drop(buffer: CopyGeometryChunk, { mesh }: BufferDepth): void {
    this.buffers.delete(buffer);
    mesh.removeFromParent();
    disposeObjectTree(mesh);
    disposeSharingGeometry(mesh.geometry, []);
  }

  private make(buffer: THREE.BufferGeometry): BufferDepth {
    const geometry = new THREE.BufferGeometry() as IndirectGeometry;
    for (const [name, a] of Object.entries(buffer.attributes)) geometry.setAttribute(name, a);
    geometry.setIndex(buffer.index);
    // Three sorts by it, and would go through every vertex of the shared buffer for it.
    geometry.boundingSphere = new THREE.Sphere();
    geometry.indirect = this.args;
    const drawn: number[] = [];
    geometry.indirectOffset = drawn;
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.name = 'voxel ground depth';
    mesh.renderOrder = GROUND_DEPTH_RENDER_ORDER;
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.userData[DRAWS_SURFACES_KEY] = true;
    mesh.userData[DECAL_LAYERS_KEY] = 0;
    mesh.raycast = () => undefined;
    const sources: DepthSource[] = [];
    mesh.onBeforeRender = choosesWhatIsDrawn((renderer, scene, camera) => {
      drawn.length = 0;
      const picture = this.pictureOf(camera);
      if (picture < 0 || !drawnLive(renderer, scene, camera)) return;
      for (const { mesh: own, views } of sources) {
        const v = views[picture];
        if (v === undefined || v.near === 0 || !own.visible || mayBeLeftOut(scene, own)) continue;
        for (let i = 0; i < v.near; i += 1) drawn.push(v.offsets[i]!);
      }
    });
    this.root.add(mesh);
    mesh.updateMatrixWorld(true);
    return { mesh, sources };
  }
}
