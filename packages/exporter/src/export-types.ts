/**
 * The exporter's shared public types (extracted from `export.ts`
 * so the pipeline modules and the injected-IO helpers can reference them
 * without an import cycle; `export.ts` re-exports both names unchanged, so the
 * package's public surface is identical).
 */
import type { WorkspaceService } from '@thirdlight/workspace';

import type { ClosureTextureSlots } from './closure-texture-slots';
import type { ContentClosureCompilerPort } from './content-closure';
import type { ExportVoxelWorlds } from './closure-voxel-worlds';

/** A blob a build ships beside its documents, by digest (`manifest.buffers`). */
export interface BuildBlob {
  readonly digest: string;
  readonly bytes: Uint8Array;
}

/** The host's gzip (node:zlib on the backend). */
export interface GzipPort {
  gzip(raw: Uint8Array): Uint8Array;
  /** At most `maxLength` bytes out (throws past it). */
  gunzip(stored: Uint8Array, maxLength: number): Uint8Array;
}

/**
 * The injected IO facade (export.md dependency-injection style — the
 * backend supplies it from its allowed `node:fs`/`node:path` edges). The
 * exporter never imports Node builtins itself.
 */
export interface ExportFs {
  join(...parts: string[]): string;
  realpath(p: string): string;
  isDirectory(p: string): boolean;
  exists(p: string): boolean;
  /** Recursive mkdir (node:fs.mkdirSync `{ recursive: true }`). */
  mkdir(p: string): void;
  write(p: string, data: Uint8Array): void;
  /** A file written chunk by chunk (node:fs openSync/writeSync/closeSync); `close` also ends a failed write. */
  openWrite(p: string): ExportFileWriter;
  rename(from: string, to: string): void;
  /** Recursive, force (node:fs.rmSync). */
  rm(p: string): void;
  /** node:fs.mkdtempSync (prefix must end in `-`). */
  mkdtemp(prefix: string): string;
  read(p: string): Uint8Array;
}

/** One file being written in parts. */
export interface ExportFileWriter {
  write(data: Uint8Array): void;
  close(): void;
}

export interface ExportContext {
  projectId: string;
  /** The game's name, the exported page's title (absent: the project's id). */
  title?: string;
  /**
   * The injected workspace service (types-only edge — the exporter never
   * constructs one; the backend passes its instance).
   */
  service: WorkspaceService;
  /** The injected IO facade (see `ExportFs`). */
  fs: ExportFs;
  /** The configured export root (`<exportRoot>`). */
  exportRoot: string;
  /** The engine repository tree (a forbidden export target). */
  repoRoot: string;
  /** The workspace data root (the authoring tree — a forbidden target). */
  authoringRoot: string;
  /** a — the configured authoring origin (scan pattern). */
  authoringOrigin: string;
  /** b — the configured preview origin (scan pattern). */
  previewOrigin: string;
  /** i — the configured admin/authoring token VALUES (scan pattern). */
  tokenValues: readonly string[];
  /** Absolute path of the installed three package.json (the recorded-exception identity). */
  threePackageJson: string;
  /** Absolute path of the installed typescript package.json (meta.json dependencies). */
  typescriptPackageJson: string;
  /** Absolute path of the workspace lockfile (the recorded registry integrity). */
  lockfile: string;
  /**
   * The export bundle entry
   * (`packages/exporter/src/export-bootstrap.ts`).
   */
  m3BootstrapEntry: string;
  /**
   * The injected behavior compiler (the shared `behavior-build` instance the
   * backend also uses for play).
   */
  compiler: ContentClosureCompilerPort;
  /** The backend's texture-array assembly for per-layer texture slots (the export ships the assembled arrays). */
  textureSlots?: ClosureTextureSlots;
  /**
   * The project's recorded list of its GPU programs (`shaders.bin` in its folder; null: none was recorded). Shipped,
   * with a warning when another engine build recorded it.
   */
  shaderList?: () => Uint8Array | null;
  /** How sharp the game's textures were needed when it was played (`textures.json` in its folder; null: not recorded). */
  textureLevels?: () => Uint8Array | null;
  /**
   * Makes a draft: an export nobody ships, for a tool that looks at one on this machine. Files that are on disk already
   * are put at their place by this (a link) and not read, so its files are not checked and its size is not known.
   */
  link?: (from: string, to: string) => void;
  /** The backend's gzip: block-layer cells ship as gzip-compressed chunk data (absent: uncompressed). */
  gzip?: GzipPort;
  /** The project's voxel worlds as the backend holds them (absent: a project whose scenes name a world cannot be exported). */
  voxelWorlds?: ExportVoxelWorlds;
  /**
   * The injectable wall clock (milliseconds since the epoch) used
   * for the manifest `capturedAt` and `meta.json.exportedAt`. Defaults to
   * `Date.now`. A fixed clock makes two exports of the same captured state
   * byte-identical except `exportedAt`; the backend passes no
   * clock, so a real export records the real capture second.
   */
  now?: () => number;
}
