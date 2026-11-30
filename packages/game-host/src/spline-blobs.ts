/**
 * The page side of splines' made data for the simulation: each spline's
 * `data` blob (`SplineComponent.data`: its meshes and pieces' copies) read,
 * verified and decoded here, then handed over by digest, so the simulation
 * builds their colliders. The simulation never touches the network.
 *
 * The start scenes' blobs are read before the game starts (their colliders
 * are there on its first step); a scene loaded later brings its own.
 */
import { decodeSplineMade, type SplineComponent, type SplineMade, type SplineSimData } from '@thirdlight/runtime';

export class PageSplineBlobs {
  private readonly made = new Map<string, SplineMade>();
  private readonly reading = new Map<string, Promise<void>>();
  private readonly listeners = new Set<(data: SplineSimData) => void>();

  constructor(private readonly read: ((digest: string) => Promise<ArrayBuffer>) | null) {}

  /** Read the made data of the splines of `entities`. */
  async preload(entities: readonly { readonly components?: unknown }[]): Promise<void> {
    const read = this.read;
    if (read === null) return;
    const work: Promise<void>[] = [];
    for (const e of entities) {
      const digest = (e.components as { spline?: SplineComponent } | undefined)?.spline?.data;
      if (digest === undefined || this.made.has(digest)) continue;
      let p = this.reading.get(digest);
      if (p === undefined) {
        p = read(digest).then(
          (bytes) => {
            const spline = decodeSplineMade(new Uint8Array(bytes));
            this.made.set(digest, spline);
            for (const l of this.listeners) l({ digest, spline });
          },
          (e: unknown) => console.warn(`spline ${digest.slice(0, 12)}…: ${e instanceof Error ? e.message : String(e)}`),
        );
        this.reading.set(digest, p);
      }
      work.push(p);
    }
    await Promise.all(work);
  }

  /** Hand the decoded data to a simulation: what is decoded now, and each one as it is; returns the stop. */
  feed(add: (data: readonly SplineSimData[]) => void): () => void {
    const now = [...this.made].map(([digest, spline]): SplineSimData => ({ digest, spline }));
    if (now.length > 0) add(now);
    const l = (d: SplineSimData): void => add([d]);
    this.listeners.add(l);
    return () => void this.listeners.delete(l);
  }
}
