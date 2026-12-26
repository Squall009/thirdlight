/**
 * Builds on disk: `<exportRoot>/desktop/<projectId>@r<revision>-[server-]<platform>.<zip|tar.gz>`, beside the export
 * folders: the programs a game is played with, and its dedicated servers. A build is written under a dot-name and
 * renamed into place, so the listing never shows a half-written one. Each build is tens of megabytes or more and can
 * be made again from its export and the cached releases, so only the newest few per project, kind and platform are
 * kept.
 */
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DESKTOP_PLATFORMS, SERVER_PLATFORMS } from '@thirdlight/protocol';

/** The folder under the export root that holds the builds. */
export const DESKTOP_BUILD_DIR = 'desktop';
/** How many builds of one project, kind and platform stay after a new one is made. */
export const DESKTOP_BUILDS_KEPT = 1;

/** What a build is: a program to play the game with, or a dedicated server. */
export type BuildKind = 'desktop' | 'server';
const PLATFORMS: Readonly<Record<BuildKind, readonly string[]>> = { desktop: DESKTOP_PLATFORMS, server: SERVER_PLATFORMS };

/** The archive a platform's people unpack without thinking about it. */
export const buildFormat = (platform: string): 'zip' | 'tar.gz' => (platform.startsWith('windows-') ? 'zip' : 'tar.gz');

const BUILD_RE = /^([a-z0-9][a-z0-9_-]{0,63})@r(\d+)-(server-)?([a-z0-9]+-[a-z0-9]+)\.(zip|tar\.gz)$/;

/** A build's file name. */
export function buildName(projectId: string, revision: number, kind: BuildKind, platform: string): string {
  return `${projectId}@r${revision}-${kind === 'server' ? 'server-' : ''}${platform}.${buildFormat(platform)}`;
}

/** The parts of a build's file name, or null when it is not one. */
export function parseBuildName(name: string): { projectId: string; revision: number; kind: BuildKind; platform: string } | null {
  const m = BUILD_RE.exec(name);
  if (m === null) return null;
  const kind = m[3] === undefined ? 'desktop' : 'server';
  const platform = m[4]!;
  if (!PLATFORMS[kind].includes(platform) || m[5] !== buildFormat(platform)) return null;
  return { projectId: m[1]!, revision: Number(m[2]), kind, platform };
}

export interface BuildEntry {
  readonly file: string;
  readonly kind: BuildKind;
  readonly platform: string;
  readonly revision: number;
  readonly bytes: number;
  readonly mtimeMs: number;
}

/** One project's builds, newest first. */
export async function listBuilds(exportRoot: string, projectId: string): Promise<BuildEntry[]> {
  const dir = join(exportRoot, DESKTOP_BUILD_DIR);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: BuildEntry[] = [];
  for (const file of names) {
    const parsed = parseBuildName(file);
    if (parsed === null || parsed.projectId !== projectId) continue;
    try {
      const st = await stat(join(dir, file));
      if (st.isFile()) out.push({ file, kind: parsed.kind, platform: parsed.platform, revision: parsed.revision, bytes: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // deleted meanwhile
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs || b.revision - a.revision);
}

/** The builds as the listing route answers them, by kind. */
export async function buildListing(exportRoot: string, projectId: string): Promise<Record<BuildKind, Omit<BuildEntry, 'kind'>[]>> {
  const all = await listBuilds(exportRoot, projectId);
  const of = (kind: BuildKind): Omit<BuildEntry, 'kind'>[] => all.filter((b) => b.kind === kind).map(({ kind: _kind, ...row }) => row);
  return { desktop: of('desktop'), server: of('server') };
}

/**
 * Delete all but the newest `keep` builds of a project, kind and platform (`justBuilt`, the build just made, counts as
 * the newest whatever its file time); what was deleted, with sizes.
 */
export async function pruneBuilds(exportRoot: string, projectId: string, kind: BuildKind, platform: string, justBuilt?: string, keep = DESKTOP_BUILDS_KEPT): Promise<{ file: string; bytes: number }[]> {
  const all = (await listBuilds(exportRoot, projectId)).filter((b) => b.kind === kind && b.platform === platform);
  const builds = [...all.filter((b) => b.file === justBuilt), ...all.filter((b) => b.file !== justBuilt)];
  const pruned: { file: string; bytes: number }[] = [];
  for (const b of builds.slice(keep)) {
    await rm(join(exportRoot, DESKTOP_BUILD_DIR, b.file), { force: true });
    pruned.push({ file: b.file, bytes: b.bytes });
  }
  return pruned;
}
