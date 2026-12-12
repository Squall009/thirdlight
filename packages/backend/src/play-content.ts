/**
 * The scoped play-content locator store and the helpers a Play build shares.
 *
 * A Play's artifact set is built by `buildPlayContentM3` (`play-m3.ts`), a
 * thin consumer of the closure builder the export pipeline uses
 * (`buildContentClosureM3` in `@thirdlight/exporter`), so Play and export
 * derive one manifest and closure. This module owns what is served:
 *
 * - `PlayContentStore` holds one immutable artifact set per play start and
 *   serves reads only through the exact locator route set; a set is readable
 *   while its play runs (at least `PLAY_CONTENT_TTL`, renewed with the play's
 *   own expiry) and `PLAY_CONTENT_GRACE` after the play ended (never past
 *   that expiry), and the contentId is a redacted secret-equivalent.
 * - The artifact kinds (`PlayArtifact` in memory, `PlayFileArtifact` served
 *   from disk), the content id and the byte digests a build uses.
 *
 * No authoritative or project write ever happens here. What a Play build
 * generates (the manifest, scene files, compiled scripts, content files) is
 * held in memory, each at most 32 MiB; the project's files (assets, instance
 * buffers) are not held at all: a set names where the workspace found each
 * one, and it is served from disk, verified while it is sent. So a Play's
 * memory does not grow with the project's assets, and a locator read can only
 * reach a file the build located, never a directory, a temp file or a listing.
 */
import { createHash, createHmac, randomBytes as nodeRandomBytes } from 'node:crypto';

import { PLAY_CONTENT_ARTIFACT_MAX_BYTES, PLAY_CONTENT_GRACE_SECONDS, PLAY_CONTENT_TTL_SECONDS, type LocatorPath, type SessionError } from '@thirdlight/protocol';
import type { BlobFile } from '@thirdlight/workspace';

/** SHA-256 (lowercase hex) of one byte string. */
export function sha256HexBytes(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function limitError(code: string, message: string, limit?: string, current?: number, max?: number): SessionError {
  return {
    code: code as SessionError['code'],
    cls: code === 'internal' ? 'internal' : 'validation',
    message: message.slice(0, 256),
    ...(limit !== undefined ? { limit } : {}),
    ...(current !== undefined ? { current } : {}),
    ...(max !== undefined ? { max } : {}),
  };
}

export interface PlayArtifact {
  /** The locator-relative path (the map key). */
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly digest: string;
  readonly contentType: string;
}

/** An artifact served from its file on disk (never held in memory). */
export interface PlayFileArtifact {
  readonly path: string;
  readonly digest: string;
  readonly byteLength: number;
  readonly contentType: string;
  readonly file: BlobFile;
}

/** What a set serves at one path: bytes it holds, or a file. */
export type PlayServed = PlayArtifact | PlayFileArtifact;

export function isFileArtifact(a: PlayServed): a is PlayFileArtifact {
  return (a as PlayFileArtifact).file !== undefined;
}

export interface PlayContentSet {
  readonly contentId: string;
  readonly playSessionId: string;
  readonly projectId: string;
  readonly revision: number;
  readonly snapshotId: string;
  readonly buildId: string;
  readonly contentDigest: string;
  readonly manifestBytes: Uint8Array;
  readonly artifacts: ReadonlyMap<string, PlayServed>;
  /** The page needs the Basis transcoder (a shipped KTX2 texture, or a model that uses it). */
  readonly needsBasis: boolean;
  /** The voxel worlds the play's scenes name: the only ones its locator serves. */
  readonly voxelWorlds: ReadonlySet<string>;
  /** The addresses the play may connect to, by endpoint id (its policy lists them exactly). */
  readonly netAddresses: Readonly<Record<string, string>>;
  /** The endpoint ids whose address the player chooses (its policy then allows typed addresses: `playConnectSources`). */
  readonly netPlayer: readonly string[];
  readonly issuedAtMs: number;
  /** Until when it is readable while its play runs: `PLAY_CONTENT_TTL` from publish at least, then its play's own expiry. */
  expiresAtMs: number;
  terminalAtMs: number | null;
}

export interface PlayContentStoreOptions {
  now?: () => number;
  ttlMs?: number;
  graceMs?: number;
  randomId?: () => string;
  maxArtifactBytes?: number;
  /** The prune sweep interval (one timer for the whole store). */
  sweepMs?: number;
}

export interface PublishPlayContentInput {
  playSessionId: string;
  projectId: string;
  revision: number;
  snapshotId: string;
  buildId: string;
  contentDigest: string;
  manifestBytes: Uint8Array;
  artifacts: ReadonlyArray<PlayServed>;
  /** The page needs the Basis transcoder. */
  needsBasis?: boolean;
  /** The voxel worlds the play's scenes name (none when absent). */
  voxelWorlds?: readonly string[];
  /** The play's network addresses by endpoint id (none when absent). */
  netAddresses?: Readonly<Record<string, string>>;
  /** The endpoint ids whose address the player chooses (none when absent). */
  netPlayer?: readonly string[];
}

export type PublishPlayContentResult =
  | { ok: true; set: PlayContentSet; contentId: string }
  | { ok: false; error: SessionError };

export type PlayContentStatus = 'live' | 'grace' | 'expired';

/** 32 CSPRNG bytes as unpadded base64url (43 chars). */
export function randomContentId(): string {
  return base64Url(nodeRandomBytes(32));
}

const B64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Unpadded base64url of a byte string (the `contentId` form). */
export function base64Url(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    out += B64URL_ALPHABET[b0 >> 2];
    out += B64URL_ALPHABET[((b0 & 0x03) << 4) | ((b1 ?? 0) >> 4)];
    if (b1 !== undefined) out += B64URL_ALPHABET[((b1 & 0x0f) << 2) | ((b2 ?? 0) >> 6)];
    if (b2 !== undefined) out += B64URL_ALPHABET[b2 & 0x3f];
  }
  return out;
}

export class PlayContentStore {
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly graceMs: number;
  private readonly randomId: () => string;
  private readonly maxArtifactBytes: number;
  private readonly sets = new Map<string, PlayContentSet>();
  private readonly byPlay = new Map<string, string>();
  /**
   * Every artifact once by its digest (a Play of unchanged
   * content shares the bytes of the Plays before it instead of holding a
   * copy), with the sets that declare it.
   */
  private readonly blobs = new Map<string, { artifact: PlayServed; holders: Set<string> }>();
  /** The per-project cache root ids (a keyed hash of the project id) → the project. */
  private readonly cacheIds = new Map<string, string>();
  private readonly cacheSecret = nodeRandomBytes(32);
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  /** Counters for the lifecycle/leak tests. */
  published = 0;
  pruned = 0;
  reads = 0;
  private disposed = false;

  constructor(opts: PlayContentStoreOptions = {}) {
    this.now = opts.now ?? (() => Date.now());
    this.ttlMs = opts.ttlMs ?? PLAY_CONTENT_TTL_SECONDS * 1000;
    this.graceMs = opts.graceMs ?? PLAY_CONTENT_GRACE_SECONDS * 1000;
    this.randomId = opts.randomId ?? randomContentId;
    this.maxArtifactBytes = opts.maxArtifactBytes ?? PLAY_CONTENT_ARTIFACT_MAX_BYTES;
    const sweepMs = opts.sweepMs ?? 30_000;
    if (sweepMs > 0) {
      this.sweepTimer = setInterval(() => this.prune(), sweepMs);
      // Never keep the process alive for the sweep (Node-only timer handle).
      (this.sweepTimer as unknown as { unref?: () => void }).unref?.();
    }
  }

  /** Publish one immutable set (the play build's completion point). */
  publish(input: PublishPlayContentInput): PublishPlayContentResult {
    // Only what the set holds in memory is bounded here (per file); files are served from disk.
    for (const a of input.artifacts) {
      if (!isFileArtifact(a) && a.bytes.length > this.maxArtifactBytes) {
        return {
          ok: false,
          error: limitError('play_build_unavailable', `artifact ${a.path} exceeds the single-artifact cap`, 'artifact_bytes', a.bytes.length, this.maxArtifactBytes),
        };
      }
    }
    const nowMs = this.now();
    let contentId = this.randomId();
    while (this.sets.has(contentId)) contentId = this.randomId();
    const artifacts = new Map<string, PlayServed>();
    for (const a of input.artifacts) {
      // What is already held under this digest is shared, not kept twice (a file's newest location wins).
      const held = this.blobs.get(a.digest);
      if (held !== undefined && !isFileArtifact(a) && !isFileArtifact(held.artifact) && held.artifact.bytes.length === a.bytes.length) {
        artifacts.set(a.path, held.artifact.path === a.path && held.artifact.contentType === a.contentType ? held.artifact : { ...a, bytes: held.artifact.bytes });
        held.holders.add(contentId);
      } else {
        artifacts.set(a.path, a);
        if (held === undefined) this.blobs.set(a.digest, { artifact: a, holders: new Set([contentId]) });
        else {
          held.artifact = a;
          held.holders.add(contentId);
        }
      }
    }
    const set: PlayContentSet = {
      contentId,
      playSessionId: input.playSessionId,
      projectId: input.projectId,
      revision: input.revision,
      snapshotId: input.snapshotId,
      buildId: input.buildId,
      contentDigest: input.contentDigest,
      manifestBytes: input.manifestBytes,
      artifacts,
      needsBasis: input.needsBasis === true,
      voxelWorlds: new Set(input.voxelWorlds ?? []),
      netAddresses: Object.freeze({ ...(input.netAddresses ?? {}) }),
      netPlayer: Object.freeze([...(input.netPlayer ?? [])]),
      issuedAtMs: nowMs,
      expiresAtMs: nowMs + this.ttlMs,
      terminalAtMs: null,
    };
    this.sets.set(contentId, set);
    this.byPlay.set(input.playSessionId, contentId);
    this.published += 1;
    return { ok: true, set, contentId };
  }

  get(contentId: string): PlayContentSet | undefined {
    return this.sets.get(contentId);
  }

  /**
   * The project's cache root id — a keyed hash of the project
   * id (43 base64url characters, the contentId shape), the same for every
   * Play of the project while this backend runs, unguessable without the
   * store's secret. Under it the project's declared artifacts are served by
   * digest (`content/sha256/<digest>`, `behaviors/<digest>.js`, `libraries/<digest>.js`) at URLs that
   * stay the same from Play to Play, so the browser's cache hits.
   */
  cacheIdFor(projectId: string): string {
    const id = base64Url(new Uint8Array(createHmac('sha256', this.cacheSecret).update(`play-cache:${projectId}`).digest()));
    this.cacheIds.set(id, projectId);
    return id;
  }

  /** The project of a cache root id (undefined: not one). */
  cacheProject(cacheId: string): string | undefined {
    return this.cacheIds.get(cacheId);
  }

  /**
   * An artifact by its digest under a project's cache root —
   * only while a set of that project that declares it can still be read
   * (live, or in its grace window).
   */
  artifactByDigest(projectId: string, digest: string): PlayServed | undefined {
    this.reads += 1;
    const held = this.blobs.get(digest);
    if (held === undefined) return undefined;
    for (const contentId of held.holders) {
      const set = this.sets.get(contentId);
      if (set !== undefined && set.projectId === projectId && this.status(set) !== 'expired') return held.artifact;
    }
    return undefined;
  }

  /** The set issued for one play session (a play has at most one). */
  forPlay(playSessionId: string): PlayContentSet | undefined {
    const id = this.byPlay.get(playSessionId);
    return id === undefined ? undefined : this.sets.get(id);
  }

  /** Every live contentId (redaction sweeps; never a listing route). */
  allContentIds(): string[] {
    return [...this.sets.keys()];
  }

  /** The play became terminal: start the in-flight-read grace window. */
  markTerminal(playSessionId: string): void {
    const set = this.forPlay(playSessionId);
    if (set !== undefined && set.terminalAtMs === null) set.terminalAtMs = this.now();
  }

  /**
   * The play's activity pushed its expiry to `untilMs`: its content stays
   * readable that long too (never shortened; a terminal play's grace stands).
   */
  renew(playSessionId: string, untilMs: number): void {
    const set = this.forPlay(playSessionId);
    if (set !== undefined && set.terminalAtMs === null && untilMs > set.expiresAtMs) set.expiresAtMs = untilMs;
  }

  /**
   * The time a set stops being readable (as `status` says): its expiry, or the
   * end of the grace after its play ended, whichever is first. The grace never
   * reaches past the expiry, so a set that expired before its play ended (the
   * play's inactivity timer fires at or after the expiry it renewed the set to)
   * stays expired instead of becoming readable again.
   */
  deadline(set: PlayContentSet): number {
    return set.terminalAtMs !== null ? Math.min(set.expiresAtMs, set.terminalAtMs + this.graceMs) : set.expiresAtMs;
  }

  /** `live` (TTL running), `grace` (terminal grace), `expired`. */
  status(set: PlayContentSet, nowMs = this.now()): PlayContentStatus {
    if (nowMs > this.deadline(set)) return 'expired';
    return set.terminalAtMs !== null ? 'grace' : 'live';
  }

  /** `Cache-Control: private, max-age=<remaining>, immutable` remaining seconds. */
  remainingMaxAge(set: PlayContentSet, nowMs = this.now()): number {
    return Math.max(0, Math.floor((this.deadline(set) - nowMs) / 1000));
  }

  /** Resolve one locator path within a set (declared paths only). */
  artifactFor(set: PlayContentSet, locator: LocatorPath): PlayServed | undefined {
    this.reads += 1;
    switch (locator.kind) {
      case 'manifest':
        return { path: 'manifest.json', bytes: set.manifestBytes, digest: sha256HexBytes(set.manifestBytes), contentType: 'application/json; charset=utf-8' };
      case 'game':
        return set.artifacts.get('game.js');
      case 'asset':
        return set.artifacts.get(`content/${locator.assetId}/${locator.version}`);
      case 'asset-digest':
        return set.artifacts.get(`content/sha256/${locator.digest}`);
      case 'behavior':
        return set.artifacts.get(`behaviors/${locator.outputDigest}.js`);
      case 'library':
        return set.artifacts.get(`libraries/${locator.outputDigest}.js`);
      case 'scene':
        return set.artifacts.get(`scenes/${locator.sceneId}.json`);
      default:
        return undefined;
    }
  }

  /**
   * Drop sets whose deadline plus one extra TTL has passed (expired reads keep
   * resolving to `play_locator_expired` for a bounded retention window before
   * they become unknown).
   */
  prune(nowMs = this.now()): number {
    let dropped = 0;
    for (const [id, set] of this.sets) {
      if (this.deadline(set) + this.ttlMs <= nowMs) {
        this.sets.delete(id);
        if (this.byPlay.get(set.playSessionId) === id) this.byPlay.delete(set.playSessionId);
        this.release(id, set);
        dropped += 1;
      }
    }
    this.pruned += dropped;
    return dropped;
  }

  /** A dropped set no longer holds its blobs (a blob no set holds is let go). */
  private release(contentId: string, set: PlayContentSet): void {
    for (const a of set.artifacts.values()) {
      const held = this.blobs.get(a.digest);
      if (held === undefined) continue;
      held.holders.delete(contentId);
      if (held.holders.size === 0) this.blobs.delete(a.digest);
    }
  }

  /** Leak/accounting counters for the lifecycle tests (`bytes` counts each blob once; `blobs` held). */
  counters(): { sets: number; plays: number; bytes: number; blobs: number; timers: number; published: number; pruned: number; reads: number } {
    let bytes = 0;
    for (const set of this.sets.values()) bytes += set.manifestBytes.length;
    const unique = new Set<Uint8Array>();
    for (const set of this.sets.values()) for (const a of set.artifacts.values()) if (!isFileArtifact(a)) unique.add(a.bytes);
    for (const b of unique) bytes += b.length;
    return {
      sets: this.sets.size,
      plays: this.byPlay.size,
      bytes,
      blobs: this.blobs.size,
      timers: this.sweepTimer === undefined ? 0 : 1,
      published: this.published,
      pruned: this.pruned,
      reads: this.reads,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.sweepTimer !== undefined) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    this.sets.clear();
    this.byPlay.clear();
    this.blobs.clear();
    this.cacheIds.clear();
  }
}

// ---- the play build (the shared closure + the prebuilt play bundle) ----------
