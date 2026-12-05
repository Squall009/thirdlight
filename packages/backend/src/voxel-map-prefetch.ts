/**
 * The voxel materials' map files started as soon as a material binds a
 * texture set: a command that can name a set (a material set, a texture
 * imported or published that a set already names) starts, in the
 * background, the encode of every (map, texture) the project's voxel
 * materials name and that is not made yet, so a Play started after it finds
 * the files made. The command's answer never waits for it: the check runs
 * after the command, each file asked for without waiting (`wait: false`),
 * and the encodes queue on the encoder's pool like any other.
 *
 * Each (map, texture version) is asked for once a backend run: a file found
 * made costs a cache lookup, a file whose encode already runs joins it. A Play or export still asks for every file itself, so anything
 * not made by then is made at that need.
 */
import { voxelMapUses } from '@thirdlight/exporter';
import type { MaterialDef, VoxelTextureMap } from '@thirdlight/project-model';
import { resolveMaterialInstances } from '@thirdlight/project-model/material-reads';
import type { WorkspaceService } from '@thirdlight/workspace';

import type { VoxelMapFiles } from './voxel-map-files';

/** The changes after which a voxel set may name a texture with no file made yet. */
const RELEVANT = new Set(['setMaterial', 'applySurfacePreset', 'importAssets', 'publishAsset', 'batch']);

/** How long after a change the check runs (a burst of commands is checked once). */
const SETTLE_MS = 25;

export interface VoxelMapPrefetch {
  /** A command was applied: a relevant change schedules the check of its project. */
  changed(projectId: string, change: unknown): void;
  /** Check now: the files asked for (made, joined or started), by (map, texture). */
  check(projectId: string): Promise<readonly { readonly map: VoxelTextureMap; readonly texture: string }[]>;
  /** Files asked for since start (diagnostics and tests). */
  readonly stats: { asked: number; checks: number };
}

export function createVoxelMapPrefetch(deps: {
  readonly service: Pick<WorkspaceService, 'readCapturedV3'>;
  readonly file: VoxelMapFiles['file'] | undefined;
  /** The backend is closing: nothing is checked or started (reading a project would open it again). */
  readonly closed: () => boolean;
  readonly log?: (message: string) => void;
}): VoxelMapPrefetch {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const stats = { asked: 0, checks: 0 };
  /** The (map, texture version) pairs asked for once already: made, or being made (a failure is the build's to tell). */
  const done = new Set<string>();

  const check: VoxelMapPrefetch['check'] = async (projectId) => {
    stats.checks += 1;
    const file = deps.file;
    if (file === undefined || deps.closed()) return [];
    const captured = deps.service.readCapturedV3(projectId);
    if (!captured.ok) return [];
    const content = captured.read.content as { materials?: MaterialDef[]; assets?: { assetId: string; kind?: string; currentVersion?: number; versions?: { version: number; sourceDigest: string }[] }[] } | null;
    const uses = voxelMapUses(resolveMaterialInstances(content?.materials ?? []) as never);
    if (uses.length === 0) return [];
    const assets = new Map((content?.assets ?? []).map((a) => [a.assetId, a]));
    const asked: { map: VoxelTextureMap; texture: string }[] = [];
    for (const u of uses) {
      const a = assets.get(u.texture);
      const v = a?.kind === 'texture' ? a.versions?.find((x) => x.version === a.currentVersion) : undefined;
      // A set naming a texture not imported yet: its import is a change of its own, checked then.
      if (v === undefined) continue;
      const key = `${projectId}\u0000${u.map}\u0000${v.sourceDigest}`;
      if (done.has(key)) continue;
      done.add(key);
      stats.asked += 1;
      asked.push({ map: u.map, texture: u.texture });
      void file(projectId, { assetId: u.texture, version: v.version, sourceDigest: v.sourceDigest }, u.map, { wait: false }).catch(() => undefined);
    }
    return asked;
  };

  return {
    stats,
    check,
    changed(projectId, change) {
      const type = (change as { type?: unknown } | null)?.type;
      if (typeof type !== 'string' || !RELEVANT.has(type) || timers.has(projectId) || deps.closed()) return;
      const t = setTimeout(() => {
        timers.delete(projectId);
        check(projectId).catch((e: unknown) => deps.log?.(`voxel map files of ${projectId} not started: ${e instanceof Error ? e.message : String(e)}`));
      }, SETTLE_MS);
      (t as { unref?: () => void }).unref?.();
      timers.set(projectId, t);
    },
  };
}
