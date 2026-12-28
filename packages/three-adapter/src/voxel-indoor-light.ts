/**
 * Voxel worlds lit without the light volume (a level whose tier, or its `voxelLight`, draws none): the sun, lamps,
 * spots and area lights stay lit per pixel with their shadows, and the flat ambient, sky and environment term is taken
 * at the tier's `indoorShare` where the sun field covers a point (under a roof), so a room is evenly dim instead of lit
 * as the street. It is the volume read's stand-in with no cells to read: the same cover (`sunFieldCover`, its CPU twin
 * `SunField.coveredAt`), the same share (`volumeStandInShare`) and the same terms replaced, so a page drawn with the
 * volume off reads what the volume's read gives where it holds no light (`volumeSurfaceAmbient` at weight 0). No pool,
 * no update, no read of cells: only the cover's look-up at each vertex.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';
import type { N } from './effects-tsl';
import { TSL_SCALAR_OPS } from './field-ops';
import { KEPT_IRRADIANCE, markProbeHeld } from './probe-lighting';
import { VOLUME_READ_KEY, VOLUME_READ_KIND_KEY, VOLUME_STAND_IN_REACH_M, volumeStandInShare } from './voxel-light-volume-layout';
import { sunFieldCover } from './voxel-sun-field';

const TSL: N = TSLTyped;
const { normalWorldGeometry, positionWorld, renderGroup, uniform } = TSL;

/**
 * The scene's ambient and hemisphere lights marked as held while a store of voxel light replaces them (the volume, or
 * the stand-in alone): a held light builds after the rest, so the store's node knows the flat terms it scales. Looked
 * at again when the scene's top level changes (lights are placed there); let go on release.
 */
export class AmbientHold {
  private readonly held = new Set<THREE.Light>();
  /** The scene's top level as last looked at: how many it holds, and the last of them (what joins is put last). */
  private scanned = { count: -1, last: undefined as THREE.Object3D | undefined };

  constructor(private readonly scene: THREE.Scene) {}

  /** Mark the scene's ambient and hemisphere lights (`now`: also when nothing joined since). */
  hold(now = false): void {
    const { children } = this.scene;
    const last = children[children.length - 1];
    if (!now && children.length === this.scanned.count && last === this.scanned.last) return;
    this.scanned = { count: children.length, last };
    for (const o of children) {
      const l = o as THREE.Light & { isAmbientLight?: boolean; isHemisphereLight?: boolean };
      if ((l.isAmbientLight !== true && l.isHemisphereLight !== true) || this.held.has(l)) continue;
      markProbeHeld(l, true, 'store');
      this.held.add(l);
    }
  }

  /** Every light this hold marked, unmarked. */
  release(): void {
    for (const l of this.held) markProbeHeld(l, false, 'store');
    this.held.clear();
    this.scanned = { count: -1, last: undefined };
  }

  get size(): number {
    return this.held.size;
  }
}

/** The stand-in as a light of the scene: lit programs find its node among their lights (and are built again when it comes). */
export class VoxelIndoorLight extends THREE.Light {
  readonly isVoxelIndoorLight = true;
  /** The flat term's share under a roof (the tier's `indoorShare`; set each frame). */
  readonly indoorShare: N = uniform(1).setGroup(renderGroup);

  constructor() {
    super(0xffffff, 0);
    this.name = 'voxel indoor light';
  }
}

/** The node of {@link VoxelIndoorLight}: the flat terms scaled by the stand-in's share, built after every light it does not hold. */
class VoxelIndoorLightNode extends (THREE.Node as unknown as new () => { [k: string]: unknown }) {
  static get type(): string {
    return 'VoxelIndoorLightNode';
  }
  /** Built where the volume's read is (after the held lights: probe-lighting.ts orders it), since it stands in for it. */
  readonly isVoxelLightVolumeNode = true;

  constructor(readonly light: VoxelIndoorLight) {
    super();
  }

  setup(builder: N): void {
    const m = builder.material as { userData?: Record<string, unknown> } | undefined;
    // A screen-space shade whose pixel is not its geometry's (the far field's) opts out, as from the volume; lit
    // particles keep the plain term, as the volume's read leaves their stand-in.
    if (m?.userData?.[VOLUME_READ_KEY] === false || m?.userData?.[VOLUME_READ_KIND_KEY] === 'particle' || builder.renderer?.backend?.isWebGPUBackend !== true) return;
    const covered = sunFieldCover(builder, positionWorld, normalWorldGeometry, VOLUME_STAND_IN_REACH_M);
    if (covered === null) return;
    const k = volumeStandInShare(TSL_SCALAR_OPS, covered, this.light.indoorShare);
    const ctx = builder.context;
    // The volume read's stand-in at weight 0: the held ambient and hemisphere light and the environment's diffuse
    // light at the share, the direct light's highlights with them; the lights built before (sun, lamps) untouched.
    ctx.radiance.mulAssign(k);
    ctx.irradiance.assign(KEPT_IRRADIANCE.add(ctx.irradiance.sub(KEPT_IRRADIANCE).mul(k)));
    ctx.iblIrradiance.mulAssign(k);
  }
}

/** Teach a renderer the stand-in's light. */
export function registerVoxelIndoorLight(): void {
  VoxelIndoorLight.registerNode(VoxelIndoorLightNode as never);
}

/**
 * The stand-in on a page while its voxel worlds are lit without the volume: the light in the scene and the ambient held
 * while `on`, both taken out when not (the volume is the store, or no voxel world is drawn).
 */
export class VoxelIndoorTerm {
  private light: VoxelIndoorLight | null = null;
  private hold: AmbientHold | null = null;

  /** One frame: present with `share` while `on` in `scene`, gone otherwise. */
  frame(scene: THREE.Scene | null, on: boolean, share: number): void {
    if (!on || scene === null) {
      this.drop();
      return;
    }
    if (this.light !== null && this.light.parent !== scene) this.drop();
    if (this.light === null) {
      this.light = new VoxelIndoorLight();
      this.hold = new AmbientHold(scene);
      // The held lights are marked before the light joins: the programs its joining builds again take them as held.
      this.hold.hold(true);
      scene.add(this.light);
    }
    this.hold!.hold();
    this.light.indoorShare.value = share;
  }

  /** The ambient lights that joined since the frame's share are held too (nothing while the stand-in is not present). */
  holdAgain(): void {
    this.hold?.hold();
  }

  /** The light while present (null: none). */
  get current(): VoxelIndoorLight | null {
    return this.light;
  }

  drop(): void {
    this.hold?.release();
    this.hold = null;
    this.light?.removeFromParent();
    this.light = null;
  }
}
