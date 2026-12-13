/**
 * Desktop builds of one published export, for the export route: each asked platform in turn (one Electron zip held
 * in memory at a time), then the older builds of that platform pruned. The first failure stops the rest and names
 * its platform; the web export and the builds already made stay.
 */
import { join } from 'node:path';
import { statusFor } from '@thirdlight/protocol';
import type { BackendConfig } from '../config';
import { assembleDesktopBuild, type ShellScanPatterns } from './assemble';
import { defaultDesktopCacheRoot, electronZip, readElectronPin, type DesktopPlatform, type ElectronPin } from './cache';
import { pruneDesktopBuilds } from './prune';

/** The desktop shell's bundle in the engine's tree (`npm run build` writes it; the packager reads it as a file). */
export const DESKTOP_SHELL_BUNDLE = 'packages/desktop-shell/dist/shell/main.cjs';

export interface DesktopPackaging {
  readonly exportRoot: string;
  /** The published export folder's name in the export root. */
  readonly exportDir: string;
  readonly projectName: string;
  readonly platforms: readonly DesktopPlatform[];
  readonly engineRoot: string;
  readonly cacheRoot: string;
  /** The pin to check the release zips against (absent: the engine's). */
  readonly pin?: ElectronPin;
  readonly scan: ShellScanPatterns;
}

export interface DesktopPackagingAnswer {
  readonly desktop: { platform: DesktopPlatform; file: string; bytes: number }[];
  readonly pruned: { file: string; bytes: number }[];
  /** Why a platform could not be built (the platforms after it were not tried). */
  readonly failed?: { platform: DesktopPlatform; code: string; message: string };
}

/** Build each platform of `p.platforms` from the published export, pruning older builds after each. */
export async function packageDesktopBuilds(p: DesktopPackaging): Promise<DesktopPackagingAnswer> {
  const desktop: DesktopPackagingAnswer['desktop'] = [];
  const pruned: DesktopPackagingAnswer['pruned'] = [];
  let pin: ElectronPin;
  try {
    pin = p.pin ?? (await readElectronPin(p.engineRoot));
  } catch (e) {
    return { desktop, pruned, failed: { platform: p.platforms[0]!, code: 'desktop_build_failed', message: `the Electron pin cannot be read: ${e instanceof Error ? e.message : String(e)}` } };
  }
  for (const platform of p.platforms) {
    const zip = await electronZip({ cacheRoot: p.cacheRoot, platform, pin });
    if (!zip.ok) return { desktop, pruned, failed: { platform, code: zip.code, message: zip.message } };
    const built = await assembleDesktopBuild({ platform, electronZip: zip.bytes, exportRoot: p.exportRoot, exportDir: p.exportDir, projectName: p.projectName, shellBundle: join(p.engineRoot, DESKTOP_SHELL_BUNDLE), scan: p.scan });
    if (!built.ok) return { desktop, pruned, failed: { platform, code: built.code, message: built.message } };
    desktop.push({ platform, file: built.file, bytes: built.bytes });
    const projectId = p.exportDir.slice(0, p.exportDir.lastIndexOf('@r'));
    pruned.push(...(await pruneDesktopBuilds(p.exportRoot, projectId, platform, built.file)));
  }
  return { desktop, pruned };
}

/**
 * The export route's answer when desktop builds were asked: the export's answer with `desktop` and `pruned`, or
 * `desktop_package_failed` naming the platform (the web export stands: `outputDir` names it, and the builds made
 * before the failure are listed). `problem` is the line for the project's Problems when one failed.
 */
export async function desktopExportAnswer(
  config: BackendConfig,
  engineRoot: string,
  exported: { readonly outputDir: string; readonly revision: number },
  projectName: string,
  platforms: readonly DesktopPlatform[],
): Promise<{ status: number; body: Record<string, unknown>; problem?: string }> {
  const packaged = await packageDesktopBuilds({
    exportRoot: config.exportRoot!,
    exportDir: exported.outputDir,
    projectName,
    platforms,
    engineRoot,
    cacheRoot: config.desktopCacheRoot ?? defaultDesktopCacheRoot(),
    ...(config.desktopElectronPin !== undefined ? { pin: config.desktopElectronPin } : {}),
    scan: { authoringOrigin: config.authoringOrigin, previewOrigin: config.previewOrigin, tokenValues: config.tokens.map((t) => t.token) },
  });
  const f = packaged.failed;
  if (f === undefined) return { status: 200, body: { ...exported, desktop: packaged.desktop, pruned: packaged.pruned } };
  return {
    status: statusFor('unavailable'),
    body: {
      ok: false,
      error: { code: 'desktop_package_failed', cls: 'unavailable', message: `the ${f.platform} desktop build failed: ${f.message}`, platform: f.platform, reason: f.code },
      outputDir: exported.outputDir,
      revision: exported.revision,
      desktop: packaged.desktop,
      pruned: packaged.pruned,
    },
    problem: `Desktop build (${f.platform}) failed: ${f.message}`,
  };
}
