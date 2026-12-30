/**
 * "Bake far light" of a scene: the light of each voxel world's far view baked once a look, the scene's own and one an
 * environment preset (a game's locked times of day). The Scene view shows each look in turn and tells what lights it
 * (`farLightLook`: the sun, the sky, the lamps, the materials' colours); the backend bakes from that beside the world's
 * far cache (`POST …/voxels/<world>/light`), on the processor's threads, and this follows it to its end. Derived files:
 * no command, no undo step. The same run answers the Lighting window's button and an agent's
 * `tl_bake_lighting {far: true}`. With `near` the light near the camera is baked with it.
 *
 * Browser-only.
 */
import type { FarLightLook, FarLightManifest } from '@thirdlight/voxel';

import type { SessionClient } from '../session/client';
import type { ProjectedEntity } from '../session/projection';
import type { Viewport } from './viewport';
import type { EnvironmentPreview } from './viewport-look';

/** A world's bakes and the one running, as the backend tells them. */
export interface FarLightInfo {
  readonly world: string;
  /** The world's revision now (a bake names the one it was made from). */
  readonly revision: number;
  readonly manifest: FarLightManifest | null;
  readonly job: { readonly state: 'waiting' | 'baking' | 'done' | 'failed' | 'stopped'; readonly done: number; readonly total: number; readonly millis: number; readonly looks: number; readonly why?: string } | null;
}

/** How often a running bake is asked for (ms). */
const POLL_MS = 700;
/** How often, and how far apart (ms), the materials' colours are read until two reads agree (their textures are still coming). */
const COLOUR_READS = 12;
const COLOUR_READ_MS = 800;

/** The voxel worlds a scene draws. */
export function voxelWorldsOf(entities: readonly ProjectedEntity[], sceneId: string): string[] {
  const names = entities.filter((e) => e.active && (e.sceneId ?? sceneId) === sceneId).map((e) => (e.components['voxelWorld'] as { world?: unknown } | undefined)?.world);
  return [...new Set(names.filter((n): n is string => typeof n === 'string'))].sort();
}

/** A bake's looks in words: "3 looks, 10.4 MB". */
export function farLightSummary(infos: readonly FarLightInfo[], sceneId: string): string | null {
  const bakes = infos.flatMap((i) => i.manifest?.bakes ?? []).filter((b) => b.sceneId === sceneId);
  if (bakes.length === 0) return null;
  // Looks lit the same share their files.
  const files = new Map(bakes.flatMap((b) => [...b.files, ...(b.near ?? [])].map((f) => [f.name, f.bytes] as const)));
  const bytes = [...files.values()].reduce((n, b) => n + b, 0);
  const looks = new Set(bakes.map((b) => b.presetId)).size;
  return `${looks} look${looks === 1 ? '' : 's'}${bakes.some((b) => b.near !== undefined) ? ' with near light' : ''}, ${(bytes / 1048576).toFixed(1)} MB`;
}

/** Why the scene's bakes no longer say all of what is drawn (null: they do): a look with no bake yet, or a world edited since. */
export function farLightBehind(infos: readonly FarLightInfo[], sceneId: string, presets: readonly { readonly id: string; readonly name: string }[]): string | null {
  const parts: string[] = [];
  const missing = [{ id: '', name: "the scene's own look" }, ...presets].filter((p) => infos.some((i) => i.manifest?.bakes.some((b) => b.sceneId === sceneId && b.presetId === p.id) !== true));
  if (missing.length > 0) parts.push(`no bake for ${missing.map((m) => m.name).join(', ')}`);
  const edited = infos.filter((i) => i.manifest?.bakes.some((b) => b.sceneId === sceneId && b.revision !== i.revision) === true);
  if (edited.length > 0) parts.push(`${edited.map((i) => i.world).join(', ')} edited since`);
  return parts.length === 0 ? null : parts.join('; ');
}

export interface FarLightRunDeps {
  readonly client: Pick<SessionClient, 'projection' | 'getEnvironment' | 'getTags' | 'farLight'>;
  readonly viewport: Pick<Viewport, 'getLighting' | 'setLighting' | 'previewEnvironmentBlend' | 'voxelWorlds'>;
  readonly sceneId: string;
  /** Bake the near light too. */
  readonly near?: boolean;
  readonly onProgress: (text: string, fraction: number) => void;
  readonly signal?: AbortSignal;
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const STOPPED = { ok: false, message: 'stopped' } as const;

export async function runFarLightBake(deps: FarLightRunDeps): Promise<{ ok: true; message: string } | { ok: false; message: string }> {
  const { client, viewport, sceneId, signal } = deps;
  const worlds = voxelWorldsOf(client.projection.listEntities() as ProjectedEntity[], sceneId);
  if (worlds.length === 0) return { ok: false, message: 'the scene has no voxel world' };
  const presets = (client.getEnvironment()?.presets ?? []).map((p) => ({ id: p.presetId, name: p.name }));
  const looks = [{ id: '', name: "the scene's own look" }, ...presets];
  const asks = new Map(worlds.map((w) => [w, [] as Array<{ sceneId: string; presetId: string; look: FarLightLook }>]));
  const tags = new Map(client.getTags().map((t) => [t.name, t.bit]));
  let before: EnvironmentPreview | undefined;
  const mode = viewport.getLighting();
  if (mode !== 'game') viewport.setLighting('game');
  try {
    let colours = '';
    for (const [i, l] of looks.entries()) {
      deps.onProgress(`looking at ${l.name}`, (0.15 * i) / looks.length);
      const was = viewport.previewEnvironmentBlend(l.id === '' ? null : { weights: [[l.id, 1]] }, tags);
      if (before === undefined) before = was;
      for (const w of worlds) {
        let look = await viewport.voxelWorlds.farLightLook(w);
        for (let n = 0; i === 0 && n < COLOUR_READS && typeof look !== 'string'; n++) {
          const now = JSON.stringify(look.materials);
          if (now === colours) break;
          colours = now;
          if (signal?.aborted === true) return STOPPED;
          await wait(COLOUR_READ_MS);
          look = await viewport.voxelWorlds.farLightLook(w);
        }
        if (signal?.aborted === true) return STOPPED;
        if (typeof look === 'string') return { ok: false, message: look };
        asks.get(w)!.push({ sceneId, presetId: l.id, look });
      }
    }
  } finally {
    viewport.previewEnvironmentBlend(before ?? null, tags);
    if (mode !== 'game') viewport.setLighting(mode);
  }
  const infos: FarLightInfo[] = [];
  let millis = 0;
  for (const [i, w] of worlds.entries()) {
    const at = (f: number): number => 0.15 + (0.85 * (i + f)) / worlds.length;
    let info = await client.farLight(w, { looks: asks.get(w)!, ...(deps.near === true ? { near: true } : {}) });
    for (;;) {
      if (typeof info === 'string') return { ok: false, message: info };
      const j = info.job;
      if (j === null || j.state === 'stopped') return STOPPED;
      if (j.state === 'failed') return { ok: false, message: j.why ?? 'the bake failed' };
      if (j.state === 'done') {
        millis += j.millis;
        break;
      }
      deps.onProgress(j.state === 'waiting' ? 'the far view is being brought up to date' : `baking ${looks.length} look${looks.length === 1 ? '' : 's'} of ${w}: ${Math.floor((100 * j.done) / Math.max(1, j.total))} %`, at(j.total > 0 ? j.done / j.total : 0));
      await wait(POLL_MS);
      info = await client.farLight(w, signal?.aborted === true ? { cancel: true } : undefined);
    }
    infos.push(info);
    viewport.voxelWorlds.lightBaked(w);
  }
  deps.onProgress('done', 1);
  return { ok: true, message: `Baked the far light in ${(millis / 1000).toFixed(0)} s: ${farLightSummary(infos, sceneId) ?? 'nothing to light'}.` };
}

/** Takes the scene's far light bakes away (null: done; else why not). */
export async function clearFarLight(deps: Pick<FarLightRunDeps, 'client' | 'viewport' | 'sceneId'>): Promise<string | null> {
  for (const w of voxelWorldsOf(deps.client.projection.listEntities() as ProjectedEntity[], deps.sceneId)) {
    const r = await deps.client.farLight(w, { clear: true, sceneId: deps.sceneId });
    if (typeof r === 'string') return r;
    deps.viewport.voxelWorlds.lightBaked(w);
  }
  return null;
}
