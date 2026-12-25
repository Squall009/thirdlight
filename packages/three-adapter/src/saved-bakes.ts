/**
 * The scenes' bakes as they are read from their files: each once, ahead of
 * its scene where that is being prepared, kept while its scene is loaded, and
 * those of scenes left as far as there is room for them, so that walking back
 * in reads nothing again.
 */
import type { SavedSurfaceLight, SavedSurfaceRead } from './surface-bake-file';

/** A scene's bake as the adapter carries it (`LightingBake.surface`, structurally). */
export interface SurfaceBakeLike {
  readonly files: readonly string[];
  readonly createdAt: string;
}

/** The project's bakes by scene. */
export type SceneBakes = Readonly<Record<string, { surface?: SurfaceBakeLike } | undefined>>;

/** Reads a bake's files, by their asset ids in order. */
export type BakeReader = (files: readonly string[]) => Promise<SavedSurfaceRead>;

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
  /** Scenes that are being prepared. */
  private readonly expected = new Set<string>();
  /** By their keys, those of the scenes followed or expected last (a promise: being read, and done with it then). */
  private readonly loads = new Map<string, Loaded | Promise<void>>();
  /** What {@link read} answers (null: something changed since). */
  private known: BakesRead | null = null;

  /** `readBake` absent: this page reads none. `changed` hears of each bake that was read, or could not be; `keptBytes`: what is kept of those of scenes left. */
  constructor(
    private readonly readBake: BakeReader | undefined,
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

  /**
   * Read a scene's bake before the scene is followed: `ready` once it is read or cannot be. It is kept until the
   * scenes that are followed change after `release`.
   */
  prepare(sceneId: string): { readonly ready: Promise<void>; release(): void } {
    this.expected.add(sceneId);
    const loads = [...this.wants([sceneId])].map(({ bake, key }) => this.loads.get(key) ?? this.load(key, bake));
    return { ready: Promise.all(loads).then(() => undefined), release: () => void this.expected.delete(sceneId) };
  }

  /** The bakes of these scenes (the followed ones), whether read or not. */
  private *wants(sceneIds: Iterable<string> = this.followed): Generator<{ sceneId: string; bake: SurfaceBakeLike; key: string }> {
    for (const sceneId of sceneIds) {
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
    for (const { key } of this.wants()) if (!this.loads.has(key) || this.loads.get(key) instanceof Promise) return true;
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
      if (l instanceof Promise) continue;
      if ('failed' in l) error = l.failed;
      else {
        ready.push([sceneId, l.saved]);
        keys.push(key);
      }
    }
    return (this.known = { ready, key: keys.join('|'), ...(error !== undefined ? { error } : {}) });
  }

  private load(key: string, bake: SurfaceBakeLike): Loaded | Promise<void> {
    const l = this.readBake === undefined ? { failed: 'this page reads no lighting files' } : this.loaded(this.readBake(bake.files), key);
    this.loads.set(key, l);
    return l;
  }

  private async loaded(reading: Promise<SavedSurfaceRead>, key: string): Promise<void> {
    const r = await reading.catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    this.loads.set(key, r.ok ? { saved: r.saved } : { failed: r.message });
    // One read ahead changes nothing yet.
    if (![...this.wants()].some((w) => w.key === key)) return;
    this.known = null;
    this.changed();
  }

  /** Bakes of scenes left go, the longest left first, where they are more than what is kept of them; one that could not be read is asked for again next time. */
  private letGo(): void {
    const wanted = new Set<string>();
    for (const { key } of this.wants([...this.expected, ...this.followed])) {
      wanted.add(key);
      const l = this.loads.get(key);
      if (l === undefined) continue;
      this.loads.delete(key);
      this.loads.set(key, l);
    }
    let kept = 0;
    for (const [key, l] of [...this.loads].reverse()) {
      if (wanted.has(key) || l instanceof Promise) continue;
      // Its arrays are views of its file.
      if ('saved' in l) kept += l.saved.texels.buffer.byteLength;
      if ('failed' in l || kept > this.keptBytes) this.loads.delete(key);
    }
  }
}
