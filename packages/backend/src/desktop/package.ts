/**
 * What is packed from one published export, for the export route: programs to play the game with and dedicated servers,
 * each asked platform in turn (one release archive held in memory at a time), then the older builds of that kind and
 * platform pruned. The first failure stops the rest and names its platform; the web export and the builds already made
 * stay.
 */
import { join } from 'node:path';
import { statusFor, type AdminExportRequest } from '@thirdlight/protocol';
import type { BackendConfig } from '../config';
import { assembleDesktopBuild, type ShellScanPatterns } from './assemble';
import { defaultDesktopCacheRoot, electronZip, readElectronPin } from './cache';
import { defaultNodeCacheRoot, nodeRuntime, readNodePin } from './node-release';
import type { ReleasePin } from './pinned-file';
import { pruneBuilds, type BuildKind } from './prune';
import { assembleServerBuild } from './server-build';

/** The desktop shell's bundle in the engine's tree (`npm run build` writes it; the packager reads it as a file). */
export const DESKTOP_SHELL_BUNDLE = 'packages/desktop-shell/dist/shell/main.cjs';

/** Where a pinned release is kept, and the pin to check it against (absent: the engine's). */
export interface ReleaseSource {
  readonly cacheRoot: string;
  readonly pin?: ReleasePin;
}

export interface Packaging {
  readonly exportRoot: string;
  /** The published export folder's name in the export root. */
  readonly exportDir: string;
  readonly projectName: string;
  readonly asked: AdminExportRequest;
  /** How the game is played online (absent: on one machine only). */
  readonly online?: { readonly port: number; readonly settings: string };
  readonly engineRoot: string;
  readonly electron: ReleaseSource;
  readonly node: ReleaseSource;
  readonly scan: ShellScanPatterns;
}

export interface PackedBuild {
  readonly platform: string;
  readonly file: string;
  readonly bytes: number;
}

export interface PackagingAnswer {
  readonly made: Readonly<Record<BuildKind, readonly PackedBuild[]>>;
  readonly pruned: readonly { file: string; bytes: number }[];
  /** Why a platform could not be built (those after it were not tried). */
  readonly failed?: { kind: BuildKind; platform: string; code: string; message: string };
}

type Made = { ok: true; file: string; bytes: number } | { ok: false; code: string; message: string };

/** Pack everything asked from the published export, pruning older builds after each. */
export async function packageBuilds(p: Packaging): Promise<PackagingAnswer> {
  const made: Record<BuildKind, PackedBuild[]> = { desktop: [], server: [] };
  const pruned: { file: string; bytes: number }[] = [];
  const projectId = p.exportDir.slice(0, p.exportDir.lastIndexOf('@r'));
  const common = { exportRoot: p.exportRoot, exportDir: p.exportDir, projectName: p.projectName, engineRoot: p.engineRoot, scan: p.scan };
  const pins = new Map<BuildKind, ReleasePin>();
  const pinOf = async (kind: BuildKind): Promise<ReleasePin> => {
    const known = pins.get(kind) ?? (kind === 'desktop' ? (p.electron.pin ?? (await readElectronPin(p.engineRoot))) : (p.node.pin ?? (await readNodePin(p.engineRoot))));
    pins.set(kind, known);
    return known;
  };
  const jobs: { kind: BuildKind; platform: string; make: () => Promise<Made> }[] = [
    ...(p.asked.desktop?.platforms ?? []).map((platform) => ({
      kind: 'desktop' as const,
      platform,
      make: async (): Promise<Made> => {
        const zip = await electronZip({ cacheRoot: p.electron.cacheRoot, platform, pin: await pinOf('desktop') });
        if (!zip.ok) return zip;
        return assembleDesktopBuild({ ...common, platform, electronZip: zip.bytes, shellBundle: join(p.engineRoot, DESKTOP_SHELL_BUNDLE), ...(p.online !== undefined ? { onlinePort: p.online.port } : {}) });
      },
    })),
    ...(p.asked.server?.platforms ?? []).map((platform) => ({
      kind: 'server' as const,
      platform,
      make: async (): Promise<Made> => {
        if (p.online === undefined) return { ok: false, code: 'server_not_online', message: "this game is played on one machine only; turn on Online play in the project's settings" };
        const runtime = await nodeRuntime({ cacheRoot: p.node.cacheRoot, platform, pin: await pinOf('server') });
        if (!runtime.ok) return runtime;
        return assembleServerBuild({ ...common, platform, runtime: runtime.files, online: p.online });
      },
    })),
  ];
  for (const { kind, platform, make } of jobs) {
    // What a build itself did not see coming (a pin or a program of the engine's tree that is not there).
    const built = await make().catch((e: unknown): Made => ({ ok: false, code: `${kind}_build_failed`, message: e instanceof Error ? e.message : String(e) }));
    if (!built.ok) return { made, pruned, failed: { kind, platform, code: built.code, message: built.message } };
    made[kind].push({ platform, file: built.file, bytes: built.bytes });
    pruned.push(...(await pruneBuilds(p.exportRoot, projectId, kind, platform, built.file)));
  }
  return { made, pruned };
}

/** What a build of each kind is called in a sentence. */
const NAMED: Readonly<Record<BuildKind, string>> = { desktop: 'desktop build', server: 'dedicated server' };

/**
 * The export route's answer when something was asked beside the web export: the export's answer with `desktop` and
 * `server` (each when asked) and `pruned`, or `desktop_package_failed` / `server_package_failed` naming the platform (the
 * web export stands: `outputDir` names it, and the builds made before the failure are listed). `problem` is the line for
 * the project's Problems when one failed.
 */
export async function packagedExportAnswer(
  config: BackendConfig,
  engineRoot: string,
  exported: { readonly outputDir: string; readonly revision: number; readonly online?: Packaging['online'] },
  projectName: string,
  asked: AdminExportRequest,
): Promise<{ status: number; body: Record<string, unknown>; problem?: { code: string; message: string } }> {
  const { online, ...answer } = exported;
  const source = (cacheRoot: string, pin: ReleasePin | undefined): ReleaseSource => ({ cacheRoot, ...(pin !== undefined ? { pin } : {}) });
  const packed = await packageBuilds({
    exportRoot: config.exportRoot!,
    exportDir: exported.outputDir,
    projectName,
    asked,
    ...(online !== undefined ? { online } : {}),
    engineRoot,
    electron: source(config.desktopCacheRoot ?? defaultDesktopCacheRoot(), config.desktopElectronPin),
    node: source(config.desktopCacheRoot !== undefined ? join(config.desktopCacheRoot, 'node') : defaultNodeCacheRoot(), config.serverNodePin),
    scan: { authoringOrigin: config.authoringOrigin, previewOrigin: config.previewOrigin, tokenValues: config.tokens.map((t) => t.token) },
  });
  const rows = { ...(asked.desktop !== undefined ? { desktop: packed.made.desktop } : {}), ...(asked.server !== undefined ? { server: packed.made.server } : {}), pruned: packed.pruned };
  const f = packed.failed;
  if (f === undefined) return { status: 200, body: { ...answer, ...rows } };
  const code = `${f.kind}_package_failed`;
  return {
    status: statusFor('unavailable'),
    body: {
      ok: false,
      error: { code, cls: 'unavailable', message: `the ${f.platform} ${NAMED[f.kind]} failed: ${f.message}`, platform: f.platform, reason: f.code },
      outputDir: exported.outputDir,
      revision: exported.revision,
      ...rows,
    },
    problem: { code, message: `${f.kind === 'desktop' ? 'Desktop build' : 'Dedicated server'} (${f.platform}) failed: ${f.message}` },
  };
}
