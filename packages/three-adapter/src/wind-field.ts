/**
 * The wind every foliage vertex reads: the scene's global wind, the wind
 * zones laid over it, and a gust pattern scrolled over the world from above.
 *
 * - The zones round the view are baked into a small map centred on the
 *   camera (`WIND_MAP_TEXELS`² texels of `WIND_MAP_TEXEL_M` metres; two
 *   half-float textures: direction, strength, gusts; pattern speed, size,
 *   turbulence and how far a zone moved the pattern). It is filled again
 *   only when a zone, the global wind or the camera's map square changes.
 *   Shaders read it with no per-zone uniform, so nothing caps the zones.
 *   Past the map (and where no zone reaches it) the global uniforms hold.
 *   Players at one machine who are far from each other have a map each
 *   (`picture-groups.ts`), and each picture reads its player's.
 * - The gust pattern is a tiling noise texture (the scene's, or the
 *   engine's neutral one, project-model `makeWindNoise`), read twice: at its size and at a
 *   finer second layer. Under the global wind it scrolls by offsets worked
 *   out on the page in double precision (exact over hours). Where a zone
 *   changes its direction, speed or size, the pattern flows the way flow
 *   maps do: two reads half a period apart, each restarting while its weight
 *   is zero, so a pattern that differs from place to place never shears.
 *   project-model `windGust` is these reads as plain arithmetic (the
 *   simulation's waves read it); a change here is made there too.
 */
import { fillWindMap, makeWindNoise, windAt, windGust, orderWindZones, placeWindZone, WIND_DEFAULTS, WIND_FLOW_PERIOD_S, WIND_FLOW_RESTART, WIND_LAYER_SHARE, WIND_MAP_CHANNELS, WIND_NOISE_TEXELS, WIND_SECOND_LAYER_SHIFT, WindScroll, windValues, type PlacedWindZone, type WindValues, type WindZoneComponent } from '@thirdlight/project-model';
import { sameData } from '@thirdlight/shared';
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import { CameraWindow } from './camera-window';
import { PerGroup } from './picture-groups';
import type { N } from './effects-tsl';
import { untransformedTexture } from './texel-texture-node';
import { reachNews } from './vertex-reach';

/** TSL untyped: three's typings lag the node API used here. */
const TSL: N = TSLTyped;
const { Fn, If, abs, clamp, float, floor, fract, length, max, mix, select, sqrt, uniform, vec2, vec4 } = TSL;

/** Texels a side of the wind map (64 × 4 m: 256 m round the camera, far past where grass is drawn). */
export const WIND_MAP_TEXELS = 64;
/** Metres a wind map texel spans: a zone's edge is no sharper than this. */
export const WIND_MAP_TEXEL_M = 4;
/** The map's centre moves in steps of this many texels (32 m: it is filled again only then). */
const WIND_MAP_STEP_TEXELS = 8;
/** The wind as the renderer takes it (project-model `WindConfig`). */
export interface WindFieldWind {
  readonly direction: readonly [number, number];
  readonly strength: number;
  readonly gust: number;
  readonly gustFrequency: number;
  readonly turbulence: number;
  readonly noise?: string;
  readonly speed?: number;
  readonly scale?: number;
  readonly octave?: { readonly scale: number; readonly speed: number };
}

/** A zone in the scene now: its object's id, component and world matrix. */
export interface WindZoneLike {
  readonly key: string;
  readonly zone: WindZoneComponent;
  readonly matrix: ArrayLike<number>;
}

function halfTexture(n: number): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint16Array(n * n * 4), n, n, THREE.RGBAFormat, THREE.HalfFloatType);
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

function noiseTexture(bytes: Uint8Array): THREE.DataTexture {
  const t = new THREE.DataTexture(bytes as Uint8Array<ArrayBuffer>, WIND_NOISE_TEXELS, WIND_NOISE_TEXELS, THREE.RedFormat, THREE.UnsignedByteType);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

const sameMatrix = (a: ArrayLike<number>, b: ArrayLike<number>): boolean => {
  for (let i = 0; i < 16; i += 1) if (a[i] !== b[i]) return false;
  return true;
};

/** The wind at a world ground point `p` (vec2 x, z): vec4(direction x, direction z, strength with gusts, turbulence). */
export type WindSample = (p: N) => N;

/** A {@link WindSample} whose gusts swing by the share `gusts` (absent: whole; 0: their mean, as a place too far off to tell one from the next). */
export type WaveWindSample = (p: N, gusts?: N) => N;

/** The zones' winds round one place, baked. */
class WindMap {
  /** Where it lies (its rect is on when a zone reaches it). */
  readonly window = new CameraWindow({ texels: WIND_MAP_TEXELS, cellM: WIND_MAP_TEXEL_M, stepCells: WIND_MAP_STEP_TEXELS });
  readonly a = halfTexture(WIND_MAP_TEXELS);
  readonly b = halfTexture(WIND_MAP_TEXELS);
  /** The winds it was filled with (`WindField.revision`). */
  filled = -1;

  dispose(): void {
    this.a.dispose();
    this.b.dispose();
  }
}

export class WindField {
  /** The global wind's values: [dirX, dirZ, strength, gust] and [speed, scale, turbulence, 0]. */
  private readonly globalA = uniform(new THREE.Vector4(1, 0, 0.5, 0.4)).setGroup(TSL.renderGroup);
  private readonly globalB = uniform(new THREE.Vector4(6, WIND_DEFAULTS.scale, 0.3, 0)).setGroup(TSL.renderGroup);
  /** The global pattern's scroll now, each layer's (tile units, wrapped): [layer 1 u, v, layer 2 u, v]. */
  private readonly scroll = uniform(new THREE.Vector4()).setGroup(TSL.renderGroup);
  /** The same for the fluids' waves, and the seconds they are at: they go by the running game's clock (`tick`). */
  private readonly waveScroll = uniform(new THREE.Vector4()).setGroup(TSL.renderGroup);
  private readonly waveTime = uniform(0).setGroup(TSL.renderGroup);
  /** The second layer's size and speed shares. */
  private readonly octave = uniform(new THREE.Vector2(WIND_DEFAULTS.octave.scale, WIND_DEFAULTS.octave.speed)).setGroup(TSL.renderGroup);
  /** The map round each group of pictures, and what the programs read: the first's window and these, which take the map of the picture drawn. */
  private readonly maps = new PerGroup(new WindMap(), () => new WindMap(), (map) => map.dispose());
  private readonly window = this.maps.first.window;
  private readonly mapA: N = untransformedTexture(this.maps.first.a);
  private readonly mapB: N = untransformedTexture(this.maps.first.b);
  private readonly noiseBytes = makeWindNoise();
  /** The engine's pattern's mean (0 … 1): the gusts of a place too far off to tell one from the next. */
  private readonly gustMean = this.noiseBytes.reduce((n, v) => n + v, 0) / (255 * this.noiseBytes.length);
  private readonly ownNoise = noiseTexture(this.noiseBytes);
  // Read at explicit places only: no texture transform per read and draw.
  private readonly noiseNode = untransformedTexture(this.ownNoise);
  // The engine's pattern alone, whatever the scene's: what the fluids' waves read, as the simulation does.
  private readonly engineNoiseNode = untransformedTexture(this.ownNoise);
  private readonly floats = new Float32Array(WIND_MAP_TEXELS * WIND_MAP_TEXELS * WIND_MAP_CHANNELS);
  private values: WindValues = windValues({ direction: [1, 0], strength: 0.5, gust: 0.4, gustFrequency: 0.3, turbulence: 0.3 });
  private octaveShares: { scale: number; speed: number } = { ...WIND_DEFAULTS.octave };
  private zones: { key: string; zone: WindZoneComponent; matrix: Float64Array }[] = [];
  private placed: PlacedWindZone[] = [];
  /** Another number whenever the wind may be another somewhere: the maps are filled again then. */
  revision = 0;
  /** Fills of the maps so far (the diagnostics' count, the tests'). */
  fills = 0;
  /** The noise texture asset in use (null: the engine's). */
  private noiseId: string | null = null;
  private noiseAsset: THREE.Texture | null = null;
  /** The global pattern's scroll, kept as the simulation keeps its own (project-model `WindScroll`), and the waves'. */
  private readonly scrolled = new WindScroll();
  private readonly waveScrolled = new WindScroll();

  /**
   * `time`: the shared clock uniform (seconds). `loadNoise`: a texture
   * asset (held until `releaseNoise`).
   */
  constructor(
    private readonly time: N,
    private readonly loadNoise: (assetId: string) => Promise<THREE.Texture | null>,
    private readonly releaseNoise: () => void,
    private readonly onChange: () => void,
  ) {}

  /** The scene's wind (null: the engine's default breeze). */
  setGlobal(w: WindFieldWind | null): void {
    const v = windValues((w ?? { direction: [1, 0], strength: 0.5, gust: 0.4, gustFrequency: 0.3, turbulence: 0.3 }) as never);
    if (!sameData(this.values, v)) this.changed();
    this.values = v;
    this.octaveShares = { scale: w?.octave?.scale ?? WIND_DEFAULTS.octave.scale, speed: w?.octave?.speed ?? WIND_DEFAULTS.octave.speed };
    (this.globalA.value as THREE.Vector4).set(v.dirX, v.dirZ, v.strength, v.gust);
    (this.globalB.value as THREE.Vector4).set(v.speed, v.scale, v.turbulence, 0);
    (this.octave.value as THREE.Vector2).set(this.octaveShares.scale, this.octaveShares.speed);
    this.setNoise(w?.noise ?? null);
  }

  private setNoise(id: string | null): void {
    if (id === this.noiseId) return;
    this.noiseId = id;
    this.noiseNode.value = this.ownNoise;
    this.noiseAsset?.dispose();
    this.noiseAsset = null;
    this.releaseNoise();
    if (id === null) return;
    void this.loadNoise(id).then((t) => {
      if (t === null || this.noiseId !== id) return;
      // Its own copy: the pattern repeats over the world whatever the asset's sampler says.
      const c = t.clone();
      c.wrapS = THREE.RepeatWrapping;
      c.wrapT = THREE.RepeatWrapping;
      c.colorSpace = THREE.NoColorSpace;
      c.needsUpdate = true;
      this.noiseAsset = c;
      this.noiseNode.value = c;
      this.onChange();
    });
  }

  /** The zones in the loaded scenes now (their order does not matter). */
  setZones(list: readonly WindZoneLike[]): void {
    const was = this.zones;
    let same = was.length === list.length;
    for (let i = 0; same && i < list.length; i += 1) {
      const a = was[i]!;
      const b = list[i]!;
      same = a.key === b.key && a.zone === b.zone && sameMatrix(a.matrix, b.matrix);
    }
    if (same) return;
    this.zones = list.map((z) => ({ key: z.key, zone: z.zone, matrix: Float64Array.from(z.matrix as ArrayLike<number>) }));
    this.placed = orderWindZones(this.zones.map((z) => placeWindZone(z.zone, z.key, z.matrix)));
    this.changed();
  }

  private changed(): void {
    this.revision += 1;
    reachNews.count += 1;
  }

  /** The frame's pictures are seen by `cameras`: a map follows each group of them in steps, and is filled again when anything it holds changed. */
  follow(cameras: readonly THREE.Camera[]): void {
    this.maps.follow(cameras, this.window.side / 2, 0, (map) => void (map.filled = -1));
    this.maps.each((map, { middle }) => {
      if (map.window.follow(middle.x, middle.z) || map.filled !== this.revision) this.fill(map);
    });
  }

  /** The picture `camera` sees is drawn next: the programs read the map round it. */
  enter(camera: THREE.Camera): void {
    const map = this.maps.of(camera);
    this.window.show(map.window);
    this.mapA.value = map.a;
    this.mapB.value = map.b;
  }

  /**
   * The clock: the global pattern's scroll, worked out here in double
   * precision. Under a steady wind it is a function of the clock alone; when
   * the wind changes (a blend changes it every frame) the scroll so far is
   * kept and the new velocity carries on from there, as the clouds' travel
   * does, so the pattern never jumps or races.
   *
   * `game`: the running game's clock (absent: none runs), which the wind the
   * fluids' waves read goes by, as the simulation's own does.
   */
  tick(seconds: number, game: number = seconds): void {
    const n = this.scrolled.tick(this.values, this.octaveShares, seconds);
    (this.scroll.value as THREE.Vector4).set(n[0]!, n[1]!, n[2]!, n[3]!);
    const w = this.waveScrolled.tick(this.values, this.octaveShares, game);
    (this.waveScroll.value as THREE.Vector4).set(w[0]!, w[1]!, w[2]!, w[3]!);
    this.waveTime.value = game;
  }

  /** The global wind now (unit direction, speed in metres per second): what the sky's clouds drift with. */
  global(): Readonly<WindValues> {
    return this.values;
  }

  /**
   * The wind at a world ground point for what moves on the page (spring joints), at clock `seconds`: the direction, the
   * strength with gusts and the turbulence the shaders read there, but for a scene's own noise texture (the page has
   * only the engine's pattern, as the simulation).
   */
  at(x: number, z: number, seconds: number, out: { x: number; z: number; amount: number; turbulence: number }): void {
    const p = windAt(this.values, this.placed, x, z);
    const scroll = this.scrolled.tick(this.values, this.octaveShares, seconds);
    out.x = p.dirX;
    out.z = p.dirZ;
    out.amount = p.strength + p.gust * windGust(this.noiseBytes, WIND_NOISE_TEXELS, this.values, this.octaveShares, scroll, p, x, z, seconds);
    out.turbulence = p.turbulence;
  }

  /** The strongest the wind can be at a ground point, with full gusts (0: the air stands still there). */
  most(x: number, z: number): number {
    const { strength, gust } = windAt(this.values, this.placed, x, z);
    return Math.max(0, strength) + Math.max(0, gust);
  }

  /** The largest wind a vertex may read now (strength and full gusts, any zone's): what bounds a draw's sway. */
  maxAmount(): number {
    const g = this.values;
    let most = Math.max(0, g.strength) + Math.max(0, g.gust);
    for (const z of this.placed) most = Math.max(most, Math.max(0, z.set.strength ?? g.strength) + Math.max(0, z.set.gust ?? g.gust));
    return most;
  }

  /** What the map holds now (diagnostics). */
  state(): { zones: number; mapOn: boolean; centre: [number, number]; fills: number } {
    return { zones: this.placed.length, mapOn: this.window.on(), centre: this.window.centre(), fills: this.fills };
  }

  private fill(map: WindMap): void {
    map.filled = this.revision;
    const { side, originX: x0, originZ: z0 } = map.window;
    const reaching = this.placed.filter((z) => {
      const r = z.shape === 'sphere' ? z.radius : Math.hypot(z.halfX, z.halfZ);
      return z.x + r > x0 && z.x - r < x0 + side && z.z + r > z0 && z.z - r < z0 + side;
    });
    map.window.setOn(reaching.length > 0);
    if (reaching.length === 0) return;
    this.fills += 1;
    fillWindMap(this.floats, this.values, reaching, x0, z0, WIND_MAP_TEXEL_M, WIND_MAP_TEXELS);
    const a = map.a.image.data as Uint16Array;
    const b = map.b.image.data as Uint16Array;
    const h = THREE.DataUtils.toHalfFloat;
    for (let k = 0; k < WIND_MAP_TEXELS * WIND_MAP_TEXELS; k += 1) {
      const o = k * WIND_MAP_CHANNELS;
      const f = this.floats;
      a[k * 4] = h(f[o]!);
      a[k * 4 + 1] = h(f[o + 1]!);
      a[k * 4 + 2] = h(f[o + 2]!);
      a[k * 4 + 3] = h(f[o + 3]!);
      b[k * 4] = h(f[o + 4]!);
      b[k * 4 + 1] = h(f[o + 5]!);
      b[k * 4 + 2] = h(f[o + 6]!);
      b[k * 4 + 3] = h(f[o + 7]!);
    }
    map.a.needsUpdate = true;
    map.b.needsUpdate = true;
  }

  /** The gust pattern at a ground point for a pattern moved `offset` metres, with the layers' reads shifted by `shift` (tile units). */
  private pattern(noise: N, p: N, offset: N, scale: N, shift: N): N {
    const o = this.octave;
    const first = noise.sample(p.sub(offset).div(scale).add(shift)).level(0).r;
    const second = noise.sample(p.sub(offset.mul(o.y)).div(scale.mul(o.x)).add(shift).add(vec2(WIND_SECOND_LAYER_SHIFT[0], WIND_SECOND_LAYER_SHIFT[1]))).level(0).r;
    return first.mul(WIND_LAYER_SHARE[0]).add(second.mul(WIND_LAYER_SHARE[1]));
  }

  /**
   * The wind at a world ground point `p` (vec2 x, z), in the vertex stage:
   * vec4(direction x, direction z, strength with gusts, turbulence).
   */
  readonly sample: WindSample = this.sampler(false);

  /**
   * The wind as the fluids' waves read it: as {@link sample}, but the gust pattern always the engine's own (project-model
   * `makeWindNoise`), never a scene's noise texture, since the simulation's waves (`windGust`) can read only that one,
   * and moved by the running game's clock.
   */
  readonly waveSample: WaveWindSample = (p, gusts = float(1)) => this.waveWind(p, gusts);
  private readonly waveWind: (p: N, gusts: N) => N = this.sampler(true);

  /** `waves`: the waves' wind, where a second value given with the place says how much of the gusts' swing is drawn (their mean the rest). */
  private sampler(waves: boolean): (...args: N[]) => N {
    return Fn(([p, gusts]: N[]): N => {
    const noise = waves ? this.engineNoiseNode : this.noiseNode;
    const a = vec4(this.globalA).toVar();
    const b = vec4(this.globalB).toVar();
    If(this.window.rect.w.greaterThan(0), () => {
      const uv = this.window.uvNode(p);
      const edge = this.window.edgeNode(uv);
      // The outermost texel fades back to the global wind, so the map's edge leaves no line.
      const inside = clamp(edge.sub(0.5), 0, 1);
      If(inside.greaterThan(0), () => {
        a.assign(mix(this.globalA, this.mapA.sample(uv).level(0), inside));
        b.assign(mix(this.globalB, this.mapB.sample(uv).level(0), inside));
      });
    });
    const len = length(a.xy);
    const dir = select(len.greaterThan(1e-4), a.xy.div(max(len, 1e-4)), this.globalA.xy);
    const pattern = (): N => {
      const gb = this.globalB;
      // The global pattern: its scroll is the page's (exact), so it reads the same everywhere zones leave it.
      const s = waves ? this.waveScroll : this.scroll;
      const first = noise.sample(p.div(gb.y).sub(s.xy)).level(0).r;
      const second = noise.sample(p.div(gb.y.mul(this.octave.x)).sub(s.zw).add(vec2(WIND_SECOND_LAYER_SHIFT[0], WIND_SECOND_LAYER_SHIFT[1]))).level(0).r;
      const gust = first.mul(WIND_LAYER_SHARE[0]).add(second.mul(WIND_LAYER_SHARE[1])).toVar();
      // Where a zone moved the pattern: two flowing reads half a period apart, blended in by the zone's weight.
      If(b.w.greaterThan(0), () => {
        const phase = (waves ? this.waveTime : this.time).div(WIND_FLOW_PERIOD_S);
        const flow = (k: number): { n: N; w: N } => {
          const f = fract(phase.add(k));
          const restart = fract(floor(phase.add(k)).mul(vec2(WIND_FLOW_RESTART[0], WIND_FLOW_RESTART[1])));
          const n = this.pattern(noise, p, dir.mul(b.x).mul(f).mul(WIND_FLOW_PERIOD_S), b.y, restart);
          return { n, w: float(1).sub(abs(f.mul(2).sub(1))) };
        };
        const r0 = flow(0);
        const r1 = flow(0.5);
        const norm = sqrt(r0.w.mul(r0.w).add(r1.w.mul(r1.w)));
        const local = clamp(r0.n.mul(r0.w).add(r1.n.mul(r1.w)).sub(0.5).div(max(norm, 1e-3)).add(0.5), 0, 1);
        gust.assign(mix(gust, local, b.w));
      });
      return gust;
    };
    if (!waves) return vec4(dir, a.z.add(a.w.mul(pattern())), b.z);
    // None of the swing drawn: the pattern is not read at all.
    const gust = float(this.gustMean).toVar();
    If(gusts.greaterThan(0), () => void gust.assign(mix(gust, pattern(), gusts)));
    return vec4(dir, a.z.add(a.w.mul(gust)), b.z);
    });
  }

  dispose(): void {
    for (const map of this.maps.all) map.dispose();
    this.ownNoise.dispose();
    this.noiseAsset?.dispose();
    this.releaseNoise();
  }
}

