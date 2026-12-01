/**
 * The wind on the simulation thread, for the fluid's waves: the scene's
 * global wind with the winds scripts set blended over it (`setWind`), the
 * loaded wind zones where their objects stand, and the gust pattern read
 * from the same bytes by the same rule as the renderer's (project-model
 * `windGust`), at the simulation's clock. `at` answers project-model's
 * `waveHeightAt` with it: what a floating body and `ctx.water` read.
 *
 * The renderer ticks its scroll each frame and the simulation each step,
 * so under a steady wind both read the same pattern; while a script's wind
 * blends, each keeps its own scroll from the velocities it saw.
 */
import { DEFAULT_WIND, makeWindNoise, orderWindZones, placeWindZone, waveHeightAt, windAt, windGust, WIND_DEFAULTS, WIND_NOISE_TEXELS, WindScroll, windValues, type EntityV3, type FluidWaves, type PlacedWindZone, type WaveAnswer, type WindConfig, type WindPoint, type WindValues, type WindZoneComponent } from '@thirdlight/project-model';
import { composeMat4, mat4 } from '@thirdlight/shared';

import { blendWinds, type WindBlendView } from './wind-blend';
import type { WorldTransform } from './world-transform';

/** What the waves' wind reads of the running game. */
export interface WaveWindView {
  /** The winds scripts set, their shares this step (null: none set). */
  windBlend(): WindBlendView | null;
  /** An object's world transform this step (undefined: not loaded). */
  worldTransform(entityId: string): WorldTransform | undefined;
}

/** The wind the waves see at a point, with how it was made. */
export interface WaveWindPoint extends WindPoint {
  /** The gust pattern there (0–1). */
  readonly pattern: number;
  /** Strength with gusts: `strength + gust × pattern`. */
  readonly amount: number;
}

export class WaveWind {
  private readonly noise = makeWindNoise();
  private readonly scroll = new WindScroll();
  /** The active scene's own wind (null: the engine's default breeze, as the renderer draws). */
  private sceneWind: WindConfig | null = null;
  private readonly zones = new Map<string, WindZoneComponent>();
  /** The clock (seconds) the wind below was made at (null: not yet). */
  private at_: number | null = null;
  private global: WindValues = windValues(DEFAULT_WIND);
  private octave = WIND_DEFAULTS.octave;
  private scrolled: readonly number[] = [0, 0, 0, 0];
  private placed: PlacedWindZone[] = [];
  private readonly matrix = mat4();

  constructor(private readonly view: WaveWindView) {}

  /** The active scene's own wind (its look's, else the project's; null: the engine's default). */
  setSceneWind(wind: WindConfig | null): void {
    this.sceneWind = wind;
    this.at_ = null;
  }

  /** Objects arrived: those with a `windZone` lay it over the wind. */
  add(entities: readonly EntityV3[]): void {
    for (const e of entities) {
      const zone = (e.components as { windZone?: WindZoneComponent }).windZone;
      if (zone !== undefined) this.zones.set(e.id, zone);
    }
    this.at_ = null;
  }

  /** Objects left. */
  remove(ids: ReadonlySet<string>): void {
    for (const id of ids) this.zones.delete(id);
    this.at_ = null;
  }

  /** A new run: the scroll starts over. */
  reset(): void {
    this.scroll.reset();
    this.at_ = null;
  }

  /** Make the wind for clock `seconds` (once a clock: zones move with their objects, scripts change the wind each step). */
  private refresh(seconds: number): void {
    if (this.at_ === seconds) return;
    this.at_ = seconds;
    const base = this.sceneWind ?? DEFAULT_WIND;
    const blend = this.view.windBlend();
    const config = blend === null ? base : blendWinds(base, blend);
    this.global = windValues(config);
    this.octave = config.octave ?? WIND_DEFAULTS.octave;
    this.scrolled = [...this.scroll.tick(this.global, this.octave, seconds)];
    const placed: PlacedWindZone[] = [];
    for (const [id, zone] of this.zones) {
      const w = this.view.worldTransform(id);
      if (w === undefined) continue;
      composeMat4(this.matrix, w.position, w.rotation, w.scale);
      placed.push(placeWindZone(zone, id, this.matrix));
    }
    this.placed = orderWindZones(placed);
  }

  /** The wind at ground point (x, z) at clock `seconds`. */
  windAt(x: number, z: number, seconds: number): WaveWindPoint {
    this.refresh(seconds);
    const point = windAt(this.global, this.placed, x, z);
    const pattern = windGust(this.noise, WIND_NOISE_TEXELS, this.global, this.octave, this.scrolled, point, x, z, seconds);
    return { ...point, pattern, amount: point.strength + point.gust * pattern };
  }

  /** A fluid's waves over world point (x, z) at clock `seconds` (project-model `waveHeightAt`, the wind there). */
  at(waves: FluidWaves, x: number, z: number, seconds: number, out?: WaveAnswer): WaveAnswer {
    const w = this.windAt(x, z, seconds);
    return waveHeightAt(waves, w, x, z, seconds, 3, out);
  }
}
