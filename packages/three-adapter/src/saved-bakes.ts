/**
 * The scenes' bakes as they are read from their files: each once, kept while
 * its scene is loaded, and those of scenes left as far as there is room for
 * them, so that walking back in reads nothing again.
 */
import { savedSurfaceFromFiles, type SavedSurfaceLight } from './surface-bake-file';

/** A scene's bake as the adapter carries it (`LightingBake.surface`, structurally). */
export interface SurfaceBakeLike {
  readonly files: readonly string[];
  readonly createdAt: string;
}

/** The project's bakes by scene. */
export type SceneBakes = Readonly<Record<string, { surface?: SurfaceBakeLike } | undefined>>;

/** A scene and its bake, read. */
export type ReadBake = readonly [sceneId: string, saved: SavedSurfaceLight];

/** What is read of the followed scenes' bakes. */
export interface BakesRead {
  /** Those read so far, in the scenes' order. */
  readonly ready: readonly ReadBake[];
  /** What they are, as one text: another one says that a bake came, went or was made again. */
  readonly key: string;
  /** Why one of them could not be read. */
  readonly error?: string;
}

type Loaded = { readonly saved: SavedSurfaceLight } | { readonly failed: string };

/** Bytes kept of the bakes of scenes left, the last left first. */
const KEPT_BYTES = 64 * 1024 * 1024;

/** A scene's bake as read once: its scene, time and files. */
const loadKey = (sceneId: string, s: SurfaceBakeLike): string => `${sceneId}@${s.createdAt}@${s.files.join(',')}`;

export class SavedBakes {
  private bakes: SceneBakes = {};
  private followed: readonly string[] = [];
  /** By their keys, those of the followed scenes last. */
  private readonly loads = new Map<string, Loaded | 'loading'>();
  /** What {@link read} answers (null: something changed since). */
  private known: BakesRead | null = null;

  /** `changed` hears of each bake that was read, or could not be; `keptBytes`: what is kept of those of scenes left. */
  constructor(
    private readonly loadBytes: ((assetId: string) => Promise<Uint8Array>) | undefined,
    private readonly changed: () => void,
    private readonly keptBytes = KEPT_BYTES,
  ) {}

  /** The project's bakes (an editing host replaces them). */
  setBakes(bakes: SceneBakes | null): void {
    this.bakes = bakes ?? {};
    this.known = null;
  }

  /** The scenes whose bakes are wanted now. */
  follow(sceneIds: Iterable<string>): void {
    this.followed = [...sceneIds];
    this.known = null;
    this.letGo();
  }

  /** The followed scenes' bakes, whether read or not. */
  private *wants(): Generator<{ sceneId: string; bake: SurfaceBakeLike; key: string }> {
    for (const sceneId of this.followed) {
      const bake = this.bakes[sceneId]?.surface;
      if (bake !== undefined) yield { sceneId, bake, key: loadKey(sceneId, bake) };
    }
  }

  /** Whether a followed scene has saved light. */
  get wanted(): boolean {
    return this.followed.some((id) => this.bakes[id]?.surface !== undefined);
  }

  /** Whether a followed scene's bake is still being read (or not asked for yet). */
  get loading(): boolean {
    for (const { key } of this.wants()) if ((this.loads.get(key) ?? 'loading') === 'loading') return true;
    return false;
  }

  /** Whether a bake came, went or was made again since {@link read} was asked last. */
  get news(): boolean {
    return this.known === null;
  }

  /** The followed scenes' bakes read so far; those that were not asked for yet are now. */
  read(): BakesRead {
    if (this.known !== null) return this.known;
    const ready: ReadBake[] = [];
    const keys: string[] = [];
    let error: string | undefined;
    for (const { sceneId, bake, key } of this.wants()) {
      const l = this.loads.get(key) ?? this.load(key, bake);
      if (l === 'loading') continue;
      if ('failed' in l) error = l.failed;
      else {
        ready.push([sceneId, l.saved]);
        keys.push(key);
      }
    }
    return (this.known = { ready, key: keys.join('|'), ...(error !== undefined ? { error } : {}) });
  }

  private load(key: string, bake: SurfaceBakeLike): Loaded | 'loading' {
    const read = this.loadBytes;
    const at: Loaded | 'loading' = read === undefined ? { failed: 'this page reads no lighting files' } : 'loading';
    this.loads.set(key, at);
    if (read === undefined) return at;
    void Promise.all(bake.files.map((f) => read(f)))
      .then((files) => savedSurfaceFromFiles(files))
      .then(
        (r): Loaded => (r.ok ? { saved: r.saved } : { failed: r.message }),
        (e: unknown): Loaded => ({ failed: e instanceof Error ? e.message : String(e) }),
      )
      .then((l) => {
        this.loads.set(key, l);
        this.known = null;
        this.changed();
      });
    return at;
  }

  /** Bakes of scenes left go, the longest left first, where they are more than what is kept of them; one that could not be read is asked for again next time. */
  private letGo(): void {
    const followed = new Set<string>();
    for (const { key } of this.wants()) {
      followed.add(key);
      const l = this.loads.get(key);
      if (l === undefined) continue;
      this.loads.delete(key);
      this.loads.set(key, l);
    }
    let kept = 0;
    for (const [key, l] of [...this.loads].reverse()) {
      if (followed.has(key) || l === 'loading') continue;
      // Its arrays are views of its file.
      if ('saved' in l) kept += l.saved.texels.buffer.byteLength;
      if ('failed' in l || kept > this.keptBytes) this.loads.delete(key);
    }
  }
}
