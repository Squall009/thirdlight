/**
 * The live probes on the page (`surface-probes.ts`, updated by the light
 * runtime's probe pass) as the probe lighting draws them: while the
 * surface cache's light is live, the probes' bricks stand in for the bakes'
 * probe tiles (`ProbeLightingHost.setLive`), so every lit material — moving
 * objects, foliage and ground cover among them — reads bounced light from
 * the live cache through the probe sampling it always used.
 *
 * - A brick is a tile in the bake's GPU layout (`live-brick-pack.ts`), made
 *   of its probes' records when it is sent (`probe-brick-keeper.ts`): new
 *   ones once all their probes have light, then those whose probes changed,
 *   as many as a frame has time for.
 * - The sky the probes see (`SkyProbe`) is looked at here; when it
 *   changes every probe is stale.
 * - `?probesView=1` on the page draws the probes (the editor's probe debug
 *   view, `setView`): each a small sphere lit by its own light, the bakes'
 *   probes while the light is not live.
 */

import type * as THREE from 'three';
import { pageFlagOn } from '@thirdlight/shared';

import { pageSearch } from './renderer-factory';
import { packLiveBrick } from './live-brick-pack';
import { PROBE_BRICK_SIDE } from './probe-bricks';
import { coarsestSide } from './probe-brick-cells';
import type { BrickSource } from './probe-brick-keeper';
import { createProbeDebugView, type ProbeDebugView } from './probe-debug';
import type { ProbeLightingHost } from './probe-grids';
import { PROBES_URL_PARAM, type ProbeLighting } from './probe-lighting';
import { PROBE_BRICK_HALVES } from './probe-pack';
import { liveProbeTileKey, type LiveProbeGrid, type LiveProbes } from './surface-probes';
import type { SurfaceCacheHost } from './surface-cache-host';
import { SkyProbe } from './surface-probe-sky';
import type { SurfaceLightRuntime } from './surface-light-runtime';
import type { SavedProbeTile } from './surface-bake-file';

/** The live probes' bricks as the probe lighting takes them. */
class LiveBricks implements BrickSource {
  readonly coarsest: number;

  constructor(private readonly probes: LiveProbes) {
    this.coarsest = coarsestSide(probes.spacing);
  }

  get bricks(): readonly LiveProbeGrid[] {
    return this.probes.grids;
  }

  get waiting(): boolean {
    return this.probes.changes;
  }

  changed(tell: (brick: number) => void): void {
    this.probes.takeChangedGrids(tell);
  }

  lit(i: number): boolean {
    return this.probes.gridLit(i);
  }

  pack(i: number, out: Uint16Array, at: number, slice: number, validity: Float32Array): boolean {
    return packLiveBrick(this.probes, i, out, at, slice, validity);
  }
}

export class AdapterLiveProbes {
  private readonly sky = new SkyProbe();
  private skyVersion = -1;
  /** The runtime the sky was handed to. */
  private skyRuntime: SurfaceLightRuntime | null = null;
  private readonly bricks: LiveBricks;
  private on = false;
  private viewOn: boolean;
  /** `?probes=off` draws without probes, live ones too (a diagnostic comparison). */
  private readonly enabled: boolean;
  private view: { light: ProbeLighting; view: ProbeDebugView } | null = null;

  constructor(private readonly host: SurfaceCacheHost, private readonly probes: ProbeLightingHost, private readonly scene: THREE.Scene) {
    this.bricks = new LiveBricks(host.probes);
    this.viewOn = new URLSearchParams(pageSearch()).get('probesView') === '1';
    this.enabled = pageFlagOn(pageSearch(), PROBES_URL_PARAM);
  }

  /**
   * Before a frame's programs are built: whether the light is live on this
   * page with probes to light (`live`). The probe light joins the scene
   * then (with no tiles yet), before the frame builds its programs; a page
   * with no static surfaces never takes it (every lit program would carry
   * it for nothing). Not live: the bakes' tiles come back.
   */
  hold(live: boolean): void {
    live &&= this.enabled && this.host.probes.count > 0;
    if (live === this.on) return;
    this.probes.setLive(live ? this.bricks : null);
    this.on = live;
  }

  /**
   * Light the probes hold that the picture does not show yet: a sky change
   * not taken or not handed to the runtime, or a brick yet to be sent. The
   * probes alone settled is not enough for a view drawn on demand.
   */
  get behind(): boolean {
    return this.on && (this.sky.behind || this.sky.version !== this.skyVersion || this.probes.behind);
  }

  /**
   * Before the light runtime's frame: the sky its probes see. An environment map's light is read back from the GPU, so
   * it is there some frames later, and no probe is lit until then: one lit without it holds the dark and is drawn with
   * it until its turn comes again, after every probe that has no light yet. The first ones lit are the nearest to the
   * eye, so it was the place a scene starts at that stayed dark.
   */
  giveSky(renderer: unknown, runtime: SurfaceLightRuntime, now = performance.now()): void {
    if (!this.enabled || this.host.probes.count === 0) return;
    this.sky.update(renderer, this.scene as never, now);
    // A runtime made again (another budget, a bake's run) has none of its own: it takes the one seen so far.
    if (this.sky.version === this.skyVersion && runtime === this.skyRuntime) return;
    this.skyVersion = this.sky.version;
    this.skyRuntime = runtime;
    runtime.sky = this.sky.version === 0 ? null : this.sky.coefficients.slice();
    this.host.probes.markBox(null, null);
  }

  /** After the light runtime's frame (`live`: it runs). */
  frame(live: boolean): void {
    // What a bake saved may have stood in while the light started.
    if (live && this.on) this.probes.setLive(this.bricks);
    // Not live: the view draws the bakes' probes.
    this.drawView();
  }

  /** The probes' tiles as the probe lighting holds them (none while not live): what a bake saves. */
  savedTiles(): SavedProbeTile[] {
    if (!this.on) return [];
    const { probes } = this.host;
    return probes.grids.map((g, i) => {
      const data = new Uint16Array(PROBE_BRICK_HALVES);
      const validity = new Float32Array(PROBE_BRICK_SIDE ** 3);
      packLiveBrick(probes, i, data, 0, PROBE_BRICK_SIDE * PROBE_BRICK_SIDE * 4, validity);
      return { key: liveProbeTileKey(g), min: [...g.min], max: [...g.max], resolution: [...g.resolution], brick: true, validity, data };
    });
  }

  /** The probes view (`?probesView=1` at load; the editor's debug view). */
  setView(on: boolean): void {
    this.viewOn = on;
    if (!on) this.clearView();
  }

  /** Probes the view draws, and of those the ones moved or filled (0 0: off). */
  viewCounts(): { spheres: number; invalid: number } {
    return { spheres: this.view?.view.count() ?? 0, invalid: this.view?.view.invalid() ?? 0 };
  }

  private drawView(): void {
    const light = this.probes.light();
    if (light === null && this.view !== null) this.clearView();
    if (!this.viewOn || light === null) return;
    if (this.view?.light !== light) {
      this.clearView();
      this.view = { light, view: createProbeDebugView(light) };
      this.scene.add(this.view.view.object as never);
    }
    this.view.view.update();
  }

  private clearView(): void {
    if (this.view === null) return;
    this.scene.remove(this.view.view.object as never);
    this.view.view.dispose();
    this.view = null;
  }

  dispose(): void {
    this.clearView();
    this.sky.dispose();
    if (this.on) this.probes.setLive(null);
    this.on = false;
  }
}
