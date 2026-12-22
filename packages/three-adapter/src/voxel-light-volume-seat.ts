/**
 * The voxel light volume's place in a scene: its light, the two textures lit programs load from it, and the hold on the
 * scene's flat lights, kept while volumes come and go.
 *
 * A lit program is built for the scene's lights as they stand, so a light that joined with a world's first chunks, or
 * left and came again between two worlds, had every material's program built twice in one load. Seated before the
 * scene's programs are built, and kept from one world to the next, it is one set of lights throughout.
 *
 * The textures stay the same objects too, their contents alone replaced: three refreshes the bindings of only the first
 * draw of a program each pass, so a texture exchanged under a program already drawn left every other draw of it reading
 * the old one. With no volume seated the windows stand where no world reaches, and every surface keeps the flat term.
 */
import { residentBytes } from '@thirdlight/shared';
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import type { N } from './effects-tsl';
import { AmbientHold } from './voxel-indoor-light';
import { VOLUME_BRICKS_PER_ROW, VOLUME_INDEX_ROWS, VOLUME_INDEX_WIDTH, VOLUME_LEVEL_WINDOWS, VOLUME_POOL_WIDTH, type VolumeReadFlag } from './voxel-light-volume-layout';
import { VoxelVolumeLight } from './voxel-light-volume-read';

const TSL: N = TSLTyped;

/** A window corner (bricks) past every world's cells: nothing reads inside such a window. */
const NOWHERE_BRICKS = 1e9;

/** A texture of words (u32) a compute pass writes and lit programs load. */
export function uintTexture(width: number, height: number, name: string): THREE.StorageTexture {
  const t = new THREE.StorageTexture(width, height);
  t.format = THREE.RedIntegerFormat;
  t.type = THREE.UnsignedIntType;
  t.magFilter = t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.name = name;
  return t;
}

/** What a seated volume writes and its light reads. */
export interface VolumeSeatTextures {
  readonly capacity: number;
  readonly pool: THREE.StorageTexture;
  readonly indexTex: THREE.StorageTexture;
  /** Each level's window corner brick. */
  readonly originNodes: readonly N[];
  readonly light: VoxelVolumeLight;
}

export class VolumeLightSeat {
  private made: VolumeSeatTextures | null = null;
  private taken = false;
  private readonly ambient: AmbientHold;
  private readonly unregister: () => void;

  constructor(
    readonly scene: THREE.Scene,
    private readonly readFlag?: VolumeReadFlag,
  ) {
    this.ambient = new AmbientHold(scene);
    // A seated volume counts these with its own.
    this.unregister = residentBytes.register('lightVolume', () => (this.taken || this.made === null ? 0 : [this.made.pool, this.made.indexTex].reduce((n, t) => n + t.width * t.height * 4, 0)));
  }

  /** The light in the scene (null: no volume was seated yet). */
  get light(): VoxelVolumeLight | null {
    return this.made?.light ?? null;
  }

  /**
   * A volume of `capacity` bricks sits down: the textures and the light of the one before it where it held as many (it
   * writes the whole index before its windows are placed), else new ones, and the light joins the scene.
   */
  take(capacity: number): VolumeSeatTextures {
    this.taken = true;
    if (this.made?.capacity === capacity) return this.made;
    this.unmake();
    const pool = uintTexture(VOLUME_POOL_WIDTH, Math.ceil(capacity / VOLUME_BRICKS_PER_ROW), 'voxel light volume');
    const indexTex = uintTexture(VOLUME_INDEX_WIDTH, VOLUME_INDEX_ROWS, 'voxel light volume index');
    const originNodes: N[] = VOLUME_LEVEL_WINDOWS.map(() => TSL.uniform(new THREE.Vector3().setScalar(NOWHERE_BRICKS)).setGroup(TSL.renderGroup));
    const light = new VoxelVolumeLight({ pool, indexTex, originNodes }, this.readFlag);
    this.made = { capacity, pool, indexTex, originNodes, light };
    // The held lights are marked before the light joins: the programs its joining builds again take them as held.
    this.hold(true);
    this.scene.add(light);
    return this.made;
  }

  /** The volume seated is gone: nothing it wrote is read any more; the light stays for the next. */
  leave(): void {
    this.taken = false;
    for (const o of this.made?.originNodes ?? []) (o.value as THREE.Vector3).setScalar(NOWHERE_BRICKS);
  }

  /** The scene's ambient and hemisphere lights held by the volume (its sky holds their light); `now`: looked for whatever the scene's children count. */
  hold(now = false): void {
    if (this.made?.light.read === true) this.ambient.hold(now);
  }

  private unmake(): void {
    this.made?.light.removeFromParent();
    this.made?.pool.dispose();
    this.made?.indexTex.dispose();
    this.made = null;
  }

  /** The light, its textures and the hold taken out of the scene. */
  dispose(): void {
    this.unregister();
    this.ambient.release();
    this.unmake();
  }
}
