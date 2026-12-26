/**
 * What the export dialog packs beside the web export, programs to play the game with and dedicated servers: which
 * platforms are asked (remembered in this browser, none the first time), the export route's body for them, and the
 * route's answer read into what the dialog lists: the web export, each build with its size, what was pruned, and a
 * packaging failure with what failed and why.
 */
import { DESKTOP_PLATFORMS, SERVER_PLATFORMS, type AdminExportRequest, type DesktopPlatform, type ServerPlatform } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';

/** The platforms asked, of each kind. */
export interface BuildChoice {
  readonly desktop: readonly DesktopPlatform[];
  readonly server: readonly ServerPlatform[];
}
export type BuildKind = keyof BuildChoice;

export const NO_BUILDS: BuildChoice = { desktop: [], server: [] };
export const BUILD_PLATFORMS: { readonly [K in BuildKind]: BuildChoice[K] } = { desktop: DESKTOP_PLATFORMS, server: SERVER_PLATFORMS };

/** What the dialog calls each platform (Linux x64 is also the Steam Deck's). */
export const PLATFORM_LABELS: Readonly<Record<BuildKind, Readonly<Record<string, string>>>> = {
  desktop: { 'windows-x64': 'Windows', 'linux-x64': 'Linux and Steam Deck' } satisfies Record<DesktopPlatform, string>,
  server: { 'windows-x64': 'Windows', 'linux-x64': 'Linux', 'linux-arm64': 'Linux on ARM (a Raspberry Pi)' } satisfies Record<ServerPlatform, string>,
};

/** A build's name in a list of both kinds. */
export const buildLabel = (kind: BuildKind, platform: string): string => `${kind === 'server' ? 'Server for ' : ''}${PLATFORM_LABELS[kind][platform] ?? platform}`;

/** The storage key of the last choice (one per browser: the platforms are the owner's machines, not a game's). */
export const choiceKey = (kind: BuildKind): string => `thirdlight.export.${kind}`;

/** A choice as the route wants it: known platforms only, each once, in the protocol's order. */
function known<K extends BuildKind>(kind: K, value: unknown): BuildChoice[K] {
  const list: readonly string[] = BUILD_PLATFORMS[kind];
  return (Array.isArray(value) ? list.filter((p) => value.includes(p)) : []) as unknown as BuildChoice[K];
}
const both = (of: (kind: BuildKind) => unknown): BuildChoice => ({ desktop: known('desktop', of('desktop')), server: known('server', of('server')) });

/** The last choice (none stored, unreadable or malformed: no platform). */
export function loadBuildChoice(storage: Pick<Storage, 'getItem'> | null): BuildChoice {
  return both((kind) => {
    try {
      return JSON.parse(storage?.getItem(choiceKey(kind)) ?? 'null');
    } catch {
      return null;
    }
  });
}

/** Remember a choice for the next export (no storage: it lasts for this page). */
export function saveBuildChoice(storage: Pick<Storage, 'setItem'> | null, asked: BuildChoice): BuildChoice {
  const choice = both((kind) => asked[kind]);
  try {
    for (const kind of ['desktop', 'server'] as const) storage?.setItem(choiceKey(kind), JSON.stringify(choice[kind]));
  } catch {
    // no storage
  }
  return choice;
}

/** The choice with one platform turned on or off. */
export function toggleBuild(choice: BuildChoice, kind: BuildKind, platform: string, on: boolean): BuildChoice {
  const others = (choice[kind] as readonly string[]).filter((p) => p !== platform);
  return both((k) => (k === kind ? [...others, ...(on ? [platform] : [])] : choice[k]));
}

/** What an export of this game asks for: a game played on one machine has no server, whatever was ticked for another. */
export const askedBuilds = (choice: BuildChoice, online: boolean): BuildChoice => (online ? choice : { ...choice, server: [] });

/** The export route's body: `{}` for the web export alone. */
export function exportRequestBody(asked: BuildChoice): AdminExportRequest {
  const { desktop, server } = both((kind) => asked[kind]);
  return { ...(desktop.length > 0 ? { desktop: { platforms: [...desktop] } } : {}), ...(server.length > 0 ? { server: { platforms: [...server] } } : {}) };
}

export interface BuildView {
  readonly kind: BuildKind;
  readonly platform: string;
  readonly file: string;
  readonly bytes: number;
}

export interface PrunedBuildView {
  readonly file: string;
  readonly bytes: number;
}

/** What one export made, as the dialog lists it. */
export interface ExportOutcome {
  /** The web export's folder (absent when the export itself failed). */
  readonly outputDir?: string;
  readonly revision?: number;
  /** The web export's file count (0 when the answer did not carry them). */
  readonly files: number;
  readonly builds: BuildView[];
  readonly pruned: PrunedBuildView[];
  /** Why the export, or one build, failed (`build`: which one, as the dialog calls it). */
  readonly error?: { code: string; message: string; build?: string; reason?: string };
}

/** The rows of one kind in an answer: those that name a platform of it, a file and its size. */
function readRows(body: Record<string, unknown>, kind: BuildKind): (BuildView & { readonly row: Record<string, unknown> })[] {
  const list = body[kind];
  if (!Array.isArray(list)) return [];
  return list.flatMap((d) =>
    isPlainObject(d) && (BUILD_PLATFORMS[kind] as readonly unknown[]).includes(d['platform']) && typeof d['file'] === 'string' && typeof d['bytes'] === 'number'
      ? [{ kind, platform: d['platform'] as string, file: d['file'], bytes: d['bytes'], row: d }]
      : [],
  );
}
const KINDS: readonly BuildKind[] = ['desktop', 'server'];

function readPruned(value: unknown): PrunedBuildView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((d) => (isPlainObject(d) && typeof d['file'] === 'string' && typeof d['bytes'] === 'number' ? [{ file: d['file'], bytes: d['bytes'] }] : []));
}

/**
 * The export route's answer (a success body, or an error body: `desktop_package_failed` and `server_package_failed`
 * still name the web export and the builds made before the one that failed).
 */
export function readExportAnswer(body: unknown): ExportOutcome {
  const b = isPlainObject(body) ? body : {};
  const files = Array.isArray(b['files']) ? b['files'].length : isPlainObject(b['files']) ? Object.keys(b['files']).length : 0;
  const base = {
    ...(typeof b['outputDir'] === 'string' ? { outputDir: b['outputDir'] } : {}),
    ...(typeof b['revision'] === 'number' ? { revision: b['revision'] } : {}),
    files,
    builds: KINDS.flatMap((kind) => readRows(b, kind).map(({ row: _row, ...view }) => view)),
    pruned: readPruned(b['pruned']),
  };
  if (b['ok'] === true) return base;
  const e = isPlainObject(b['error']) ? b['error'] : {};
  const code = typeof e['code'] === 'string' ? e['code'] : 'network';
  const message = typeof e['message'] === 'string' ? e['message'] : code === 'network' ? 'the backend was unreachable' : code;
  return {
    ...base,
    error: {
      code,
      message,
      ...(typeof e['platform'] === 'string' ? { build: buildLabel(code === 'server_package_failed' ? 'server' : 'desktop', e['platform']) } : {}),
      ...(typeof e['reason'] === 'string' ? { reason: e['reason'] } : {}),
    },
  };
}

/** A build as the exports listing names it. */
export interface ListedBuild extends BuildView {
  readonly revision: number;
  readonly mtimeMs: number;
}

/** The exports listing's builds, newest first. */
export function readBuildListing(body: unknown): ListedBuild[] {
  const b = isPlainObject(body) ? body : {};
  const out = KINDS.flatMap((kind) =>
    readRows(b, kind).flatMap(({ row, ...view }) => (typeof row['revision'] === 'number' && typeof row['mtimeMs'] === 'number' ? [{ ...view, revision: row['revision'], mtimeMs: row['mtimeMs'] }] : [])),
  );
  return out.sort((a, c) => c.revision - a.revision || c.mtimeMs - a.mtimeMs || a.file.localeCompare(c.file));
}

/** The file name a download is saved as (`@` is awkward in file names on Windows shares). */
export function buildDownloadName(file: string): string {
  return file.replace('@', '-');
}
