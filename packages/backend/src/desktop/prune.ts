/**
 * Desktop builds on disk: `<exportRoot>/desktop/<projectId>@r<revision>-<platform>.<zip|tar.gz>`, beside the export
 * folders. A build is written under a dot-name and renamed into place, so the listing never shows a half-written
 * one. Each build is over a hundred megabytes and can be made again from its export and the cached Electron, so
 * only the newest few per project and platform are kept.
 */
import { readdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { DESKTOP_PLATFORMS, type DesktopPlatform } from './cache';

/** The folder under the export root that holds desktop builds. */
export const DESKTOP_BUILD_DIR = 'desktop';
/** How many builds of one project and platform stay after a new one is made. */
export const DESKTOP_BUILDS_KEPT = 1;

const EXTENSION: Record<DesktopPlatform, string> = { 'windows-x64': 'zip', 'linux-x64': 'tar.gz' };
const BUILD_RE = /^([a-z0-9][a-z0-9_-]{0,63})@r(\d+)-(windows-x64|linux-x64)\.(zip|tar\.gz)$/;

/** A build's file name. */
export function desktopBuildName(projectId: string, revision: number, platform: DesktopPlatform): string {
  return `${projectId}@r${revision}-${platform}.${EXTENSION[platform]}`;
}

/** The parts of a build's file name, or null when it is not one. */
export function parseDesktopBuildName(name: string): { projectId: string; revision: number; platform: DesktopPlatform } | null {
  const m = BUILD_RE.exec(name);
  if (m === null) return null;
  const platform = m[3] as DesktopPlatform;
  if (!DESKTOP_PLATFORMS.includes(platform) || m[4] !== EXTENSION[platform]) return null;
  return { projectId: m[1]!, revision: Number(m[2]), platform };
}

export interface DesktopBuildEntry {
  readonly file: string;
  readonly platform: DesktopPlatform;
  readonly revision: number;
  readonly bytes: number;
  readonly mtimeMs: number;
}

/** One project's desktop builds, newest first. */
export async function listDesktopBuilds(exportRoot: string, projectId: string): Promise<DesktopBuildEntry[]> {
  const dir = join(exportRoot, DESKTOP_BUILD_DIR);
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const out: DesktopBuildEntry[] = [];
  for (const file of names) {
    const parsed = parseDesktopBuildName(file);
    if (parsed === null || parsed.projectId !== projectId) continue;
    try {
      const st = await stat(join(dir, file));
      if (st.isFile()) out.push({ file, platform: parsed.platform, revision: parsed.revision, bytes: st.size, mtimeMs: st.mtimeMs });
    } catch {
      // deleted meanwhile
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs || b.revision - a.revision);
}

/**
 * Delete all but the newest `keep` builds of a project and platform (`justBuilt`, the build just made, counts as the
 * newest whatever its file time); what was deleted, with sizes.
 */
export async function pruneDesktopBuilds(exportRoot: string, projectId: string, platform: DesktopPlatform, justBuilt?: string, keep = DESKTOP_BUILDS_KEPT): Promise<{ file: string; bytes: number }[]> {
  const all = (await listDesktopBuilds(exportRoot, projectId)).filter((b) => b.platform === platform);
  const builds = [...all.filter((b) => b.file === justBuilt), ...all.filter((b) => b.file !== justBuilt)];
  const pruned: { file: string; bytes: number }[] = [];
  for (const b of builds.slice(keep)) {
    await rm(join(exportRoot, DESKTOP_BUILD_DIR, b.file), { force: true });
    pruned.push({ file: b.file, bytes: b.bytes });
  }
  return pruned;
}
