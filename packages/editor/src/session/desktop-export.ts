/**
 * The export dialog's desktop builds: which platforms are asked (remembered in this browser, none the first time),
 * the export route's body for them, and the route's answer read into what the dialog lists: the web export, each
 * build with its size, what was pruned, and a packaging failure with its platform and reason.
 */
import { DESKTOP_PLATFORMS, type DesktopPlatform } from '@thirdlight/protocol';
import { isPlainObject } from '@thirdlight/shared';

export type { DesktopPlatform };

/** What the dialog calls each platform (Linux x64 is also the Steam Deck's). */
export const DESKTOP_PLATFORM_LABELS: Readonly<Record<DesktopPlatform, string>> = {
  'windows-x64': 'Windows',
  'linux-x64': 'Linux and Steam Deck',
};

/** The storage key of the last choice (one per browser: the platforms are the owner's machines, not a game's). */
export const DESKTOP_CHOICE_KEY = 'thirdlight.export.desktop';

/** A choice as the route wants it: known platforms only, each once, in the protocol's order. */
export function sanitizeDesktopChoice(value: unknown): DesktopPlatform[] {
  if (!Array.isArray(value)) return [];
  return DESKTOP_PLATFORMS.filter((p) => value.includes(p));
}

/** The last choice (none stored, unreadable or malformed: no platform). */
export function loadDesktopChoice(storage: Pick<Storage, 'getItem'> | null): DesktopPlatform[] {
  try {
    const text = storage?.getItem(DESKTOP_CHOICE_KEY) ?? null;
    return text === null ? [] : sanitizeDesktopChoice(JSON.parse(text));
  } catch {
    return [];
  }
}

/** Remember a choice for the next export (no storage: it lasts for this page). */
export function saveDesktopChoice(storage: Pick<Storage, 'setItem'> | null, platforms: readonly DesktopPlatform[]): DesktopPlatform[] {
  const choice = sanitizeDesktopChoice(platforms);
  try {
    storage?.setItem(DESKTOP_CHOICE_KEY, JSON.stringify(choice));
  } catch {
    // no storage
  }
  return choice;
}

/** The choice with one platform turned on or off. */
export function toggleDesktopPlatform(choice: readonly DesktopPlatform[], platform: DesktopPlatform, on: boolean): DesktopPlatform[] {
  return sanitizeDesktopChoice(on ? [...choice, platform] : choice.filter((p) => p !== platform));
}

/** The export route's body: `{}` for the web export alone (as before desktop builds existed). */
export function exportRequestBody(platforms: readonly DesktopPlatform[]): { desktop?: { platforms: DesktopPlatform[] } } {
  const chosen = sanitizeDesktopChoice(platforms);
  return chosen.length === 0 ? {} : { desktop: { platforms: chosen } };
}

export interface DesktopBuildView {
  readonly platform: DesktopPlatform;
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
  readonly desktop: DesktopBuildView[];
  readonly pruned: PrunedBuildView[];
  /** Why the export, or one platform's build, failed. */
  readonly error?: { code: string; message: string; platform?: DesktopPlatform; reason?: string };
}

const isPlatform = (v: unknown): v is DesktopPlatform => (DESKTOP_PLATFORMS as readonly unknown[]).includes(v);

function readBuilds(value: unknown): DesktopBuildView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((d) => (isPlainObject(d) && isPlatform(d['platform']) && typeof d['file'] === 'string' && typeof d['bytes'] === 'number' ? [{ platform: d['platform'], file: d['file'], bytes: d['bytes'] }] : []));
}

function readPruned(value: unknown): PrunedBuildView[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((d) => (isPlainObject(d) && typeof d['file'] === 'string' && typeof d['bytes'] === 'number' ? [{ file: d['file'], bytes: d['bytes'] }] : []));
}

/**
 * The export route's answer (a success body, or an error body: `desktop_package_failed` still names the web export
 * and the builds made before the failing platform).
 */
export function readExportAnswer(body: unknown): ExportOutcome {
  const b = isPlainObject(body) ? body : {};
  const files = Array.isArray(b['files']) ? b['files'].length : isPlainObject(b['files']) ? Object.keys(b['files']).length : 0;
  const base = {
    ...(typeof b['outputDir'] === 'string' ? { outputDir: b['outputDir'] } : {}),
    ...(typeof b['revision'] === 'number' ? { revision: b['revision'] } : {}),
    files,
    desktop: readBuilds(b['desktop']),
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
      ...(isPlatform(e['platform']) ? { platform: e['platform'] } : {}),
      ...(typeof e['reason'] === 'string' ? { reason: e['reason'] } : {}),
    },
  };
}

/** A desktop build as the exports listing names it. */
export interface ListedDesktopBuild extends DesktopBuildView {
  readonly revision: number;
  readonly mtimeMs: number;
}

/** The exports listing's desktop builds, newest first. */
export function readDesktopListing(body: unknown): ListedDesktopBuild[] {
  const list = isPlainObject(body) && Array.isArray(body['desktop']) ? body['desktop'] : [];
  const out = list.flatMap((d) =>
    isPlainObject(d) && isPlatform(d['platform']) && typeof d['file'] === 'string' && typeof d['bytes'] === 'number' && typeof d['revision'] === 'number' && typeof d['mtimeMs'] === 'number'
      ? [{ platform: d['platform'], file: d['file'], bytes: d['bytes'], revision: d['revision'], mtimeMs: d['mtimeMs'] }]
      : [],
  );
  return out.sort((a, b) => b.revision - a.revision || b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file));
}

/** The file name a download is saved as (`@` is awkward in file names on Windows shares). */
export function desktopDownloadName(file: string): string {
  return file.replace('@', '-');
}
