/**
 * What the surface cache's passes trace, and where they find its light, on the GPU: the scene's models as the tracer
 * reads them (`tracer-scene-store.ts`) and each one's place in the cache (`surface-resolve.ts`), kept up with the
 * host's tiles a part a frame, within its time for them.
 *
 * The rays find a whole scene at every moment: until all that a change brought is on the GPU they go on finding the
 * one before. Light computed then would lack what came, so texels and probes wait for it ({@link SurfaceSceneGpu.waits}),
 * but not without end: a scene that keeps coming in is lit by what there is of it, and what joins later changes it.
 */
import { GrowingGpuBuffer, gpuWords } from './growing-gpu-buffer';
import type { SurfaceCacheHost } from './surface-cache-host';
import type { ModelTile } from './surface-cache-scene';
import type { ChangedBox } from './surface-changes';
import { SurfaceResolveTable } from './surface-resolve';
import type { GpuResolve } from './surface-resolve-gpu';
import { GrowingBrickAtlas } from './tracer-brick-atlas';
import { DEFAULT_STORAGE_BINDING_BYTES, type GpuTracer, type TracerDevice } from './tracer-gpu';
import { TraceSceneStore } from './tracer-scene-store';

/** The longest the light waits for a changed scene (ms). */
export const SCENE_WAIT_MS = 1000;
/** Shortest time (ms) between two scenes of what there is, while more is still coming in past that. */
const PART_MS = 250;
/** Bytes of a table copied into a larger one a frame. */
const TABLE_COPY_BYTES = 4 * 1024 * 1024;

export class SurfaceSceneGpu {
  private readonly words: GrowingGpuBuffer;
  private readonly samples: GrowingBrickAtlas;
  private readonly scene: TraceSceneStore<ModelTile>;
  private readonly tables: SurfaceResolveTable;
  private readonly limit: number;
  /** The host's versions the scene and the tables are of (-1: of none yet). */
  private sceneFor = -1;
  private residencyFor = -1;
  /** Since when (ms) the scene is not whole (null: it is), and when it was last made of what there was. */
  private since: number | null = null;
  private partAt = -Infinity;
  private warned = false;

  constructor(
    device: TracerDevice,
    private readonly host: SurfaceCacheHost,
    private readonly tracer: GpuTracer,
    private readonly resolve: GpuResolve,
  ) {
    this.limit = Math.floor((device.limits?.maxStorageBufferBindingSize ?? DEFAULT_STORAGE_BINDING_BYTES) / 4);
    this.words = new GrowingGpuBuffer(device, 16, 'tracer scene');
    this.samples = new GrowingBrickAtlas(device);
    this.scene = new TraceSceneStore(gpuWords(this.words), this.samples, this.limit);
    this.tables = new SurfaceResolveTable(gpuWords(resolve.table), this.limit);
  }

  /** Whether there is a scene to trace, and the tables of its light. */
  get ready(): boolean {
    return this.sceneFor >= 0;
  }

  /** What a hit on a tile names it by (undefined: it is not traced). */
  indexOf(tile: ModelTile): number | undefined {
    return this.scene.indexOf(tile);
  }

  /** Whether light computed now would lack what is still coming in. */
  waits(now: number): boolean {
    return this.since !== null && now - this.since < SCENE_WAIT_MS;
  }

  /** Once a frame, after the host's update. */
  frame(now: number): void {
    const { host, scene, tables } = this;
    const { time } = host;
    const changed = host.traceVersion !== this.sceneFor;
    if (changed) {
      this.sceneFor = host.traceVersion;
      time.spend(() => scene.sync(host.tiles, (t) => host.layersOf(t)));
      if (scene.refused > 0) this.warn();
    }
    if (!scene.whole) this.comeIn(now);
    // Where a tile's light lies is read by the next probes and reflections: never a place another tile has by now.
    if (changed || tables.waiting > 0 || host.residencyVersion !== this.residencyFor) {
      this.residencyFor = host.residencyVersion;
      time.spend((more) => tables.pack(host.tiles, host.cache, (t) => this.indexOf(t), more));
    }
    this.words.frame(TABLE_COPY_BYTES);
    this.resolve.table.frame(TABLE_COPY_BYTES);
    this.tracer.bindScene(this.words.buffer!, this.samples.view);
  }

  /** What waits for its samples gets them; once the light waited long enough it has what there is. */
  private comeIn(now: number): void {
    const { host, scene } = this;
    this.since ??= now;
    const joined: ChangedBox[] = [];
    const late = !this.waits(now);
    const heard = (min: readonly number[], max: readonly number[]): void => void joined.push({ min, max });
    host.time.spend((more) => scene.step(more, heard));
    if (!scene.whole && late && now - this.partAt >= PART_MS) {
      this.partAt = now;
      scene.list(heard);
    }
    if (scene.whole) this.since = null;
    // The light went on without them.
    if (late && joined.length > 0) host.changes.geometriesChanged(joined);
  }

  /** All of it at once, for a caller that reads the light back. */
  finish(now = performance.now()): void {
    this.host.time.open(true);
    do this.frame(now);
    while (!this.scene.whole);
    this.host.time.close();
  }

  private warn(): void {
    if (this.warned) return;
    this.warned = true;
    console.warn(`surface light: ${this.scene.refused} static models are left out of the traced scene: with them it takes more than the ${(this.limit * 4) / 2 ** 20} MiB a storage binding holds, or the samples a texture does`);
  }

  dispose(): void {
    this.words.dispose();
    this.samples.dispose();
  }
}
