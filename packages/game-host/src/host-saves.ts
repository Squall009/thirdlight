/**
 * The game host's side of project saves: the save service over the page's
 * storage (IndexedDB slots, the settings document in localStorage, the
 * browser's storage manager), what observers and Play diagnostics see of
 * it, the game shell's save seam and the UI's slot pictures. Kept apart from
 * `host.ts` so the host only wires it in.
 */
import { ambientOcclusionOf, isPadBinding, padStrengthOf, renderScaleOf, type Runtime, type SaveSchema, type SaveStorageInfo, type SettingsFieldValue, type SettingsPadBinding, type SettingsVolumeBinding } from '@thirdlight/runtime';

import { padStyleOf, type PadStyle } from '@thirdlight/project-model';

import type { ShellDeps } from './shell';
import { createProjectSaveService, memoryProjectSaveBackend, type DeviceStorage, type ProjectSaveBackend, type ProjectSaveService, type ProjectSlotObservation, type SaveStorageKind, type ThumbnailCapture } from './project-saves';
import type { SaveStorage } from './storage';

/** The project saves as observers see them (a project with a save schema). */
export interface ProjectSavesObservation extends SaveStorageInfo {
  readonly slotCount: number;
  readonly storage: SaveStorageKind;
  /** Whether persistent storage was asked for (at the first save). */
  readonly persistAsked: boolean;
  /** The first 32 used slots. */
  readonly slots: readonly ProjectSlotObservation[];
  readonly settings: Readonly<Record<string, boolean | number | string>>;
}

export interface HostSavesConfig {
  readonly schema: SaveSchema;
  readonly runtime: Runtime;
  readonly namespace: string;
  readonly backend?: ProjectSaveBackend;
  readonly device?: DeviceStorage;
  readonly settingsStorage?: SaveStorage;
  readonly captureThumbnail: ThumbnailCapture;
  readonly pictureWaits: () => boolean;
  /** Apply a player's quality level (false: the project has no such level). */
  readonly setQuality?: (level: string) => boolean;
  readonly setVolume?: (bus: SettingsVolumeBinding, value: number) => void;
  /** Apply a player's frame-rate cap (30, 60, 120 or 'none'). */
  readonly setFrameRateCap?: (fps: string) => void;
  /** Apply a player's render settings (AO kind, render scale, dynamic resolution, sharp pixels). */
  readonly setRenderSettings?: (settings: { readonly ambientOcclusion?: 'off' | 'ssao' | 'gtao'; readonly renderScale?: number; readonly dynamicResolution?: boolean; readonly sharpPixels?: boolean }) => void;
  /** Apply a player's "texture memory" (a scale of the cache-like GPU budgets, 1 to `MEMORY_SCALE_MAX`). */
  readonly setTextureMemory?: (scale: number) => void;
  /** Apply a player's pad button style (the labels glyphs show). */
  readonly setPadStyle?: (style: PadStyle) => void;
  /** Apply how strongly a player's gamepad answers (its rumble, its triggers; 0–1, 0: off). */
  readonly setPadStrength?: (of: SettingsPadBinding, strength: number) => void;
  /** True once the host is gone (answers are dropped). */
  readonly disposed: () => boolean;
}

/** Start the save service of a mounted game (it reads the slot list at once). */
export function startHostSaves(c: HostSavesConfig): ProjectSaveService {
  const service = createProjectSaveService({
    schema: c.schema,
    backend: c.backend ?? memoryProjectSaveBackend(),
    namespace: c.namespace,
    queue: (event) => {
      if (c.disposed()) return;
      const r = c.runtime.queueSaveEvent?.(event);
      if (r !== undefined && !r.ok) console.warn('[game-host] save answer refused:', r.error.message);
    },
    ...(c.settingsStorage !== undefined ? { settingsStorage: c.settingsStorage } : {}),
    ...(c.device !== undefined ? { device: c.device } : {}),
    captureThumbnail: c.captureThumbnail,
    pictureWaits: c.pictureWaits,
    applyEngine: (binding, value) => {
      if (binding === 'quality') {
        if (typeof value === 'string' && c.setQuality?.(value) === false) console.warn(`[game-host] the quality setting names no level of the project: ${value}`);
      } else if (binding === 'frameRateCap') {
        if (typeof value === 'string') c.setFrameRateCap?.(value);
      } else if (binding === 'ambientOcclusion') {
        const kind = ambientOcclusionOf(value);
        if (kind !== undefined) c.setRenderSettings?.({ ambientOcclusion: kind });
      } else if (binding === 'renderScale') {
        const scale = renderScaleOf(value);
        if (scale !== undefined) c.setRenderSettings?.({ renderScale: scale });
      } else if (binding === 'dynamicResolution') {
        if (typeof value === 'boolean') c.setRenderSettings?.({ dynamicResolution: value });
      } else if (binding === 'sharpPixels') {
        if (typeof value === 'boolean') c.setRenderSettings?.({ sharpPixels: value });
      } else if (binding === 'textureMemory') {
        if (typeof value === 'number' && Number.isFinite(value)) c.setTextureMemory?.(value);
      } else if (binding === 'padStyle') {
        const style = padStyleOf(value);
        if (style !== undefined) c.setPadStyle?.(style);
      } else if (isPadBinding(binding)) {
        const strength = padStrengthOf(value);
        if (strength !== undefined) c.setPadStrength?.(binding, strength);
      } else if (typeof value === 'number') c.setVolume?.(binding, value);
    },
    log: (message) => console.warn(`[game-host] ${message}`),
  });
  void service.start();
  return service;
}

/** The observation of a game's saves (none without a save schema). */
export function savesObservation(service: ProjectSaveService | null, schema: SaveSchema | undefined, settingsNow: Readonly<Record<string, SettingsFieldValue>> | undefined): { saves?: ProjectSavesObservation } {
  if (service === null || schema === undefined) return {};
  return { saves: { slotCount: schema.slots, storage: service.storage, ...service.storageInfo(), persistAsked: service.persistAsked(), slots: service.slots().slice(0, 32), settings: { ...(settingsNow ?? service.settings()) } } };
}

/** The game shell's seam to the saves (null without a save schema). */
export function shellSaves(service: () => ProjectSaveService | null, schema: SaveSchema | undefined, rt: Runtime): ShellDeps['saves'] {
  if (service() === null || schema === undefined) return null;
  return {
    slotCount: schema.slots,
    slots: () => service()?.slots() ?? [],
    save: (slot, meta, done) => {
      const r = rt.requestSave?.(slot, meta);
      const problem = r === undefined ? 'this runtime cannot save' : r.ok ? null : r.error.message;
      const saves = service();
      if (problem === null && done !== undefined && saves !== null) {
        // The simulation answers the request a frame or more later; the first outcome for this slot is this save's.
        const off = saves.onSaved((a) => {
          if (a.slot !== slot) return;
          off();
          done(a.ok ? null : (a.reason ?? 'storage refused the save'));
        });
      }
      return problem;
    },
    load: (slot) => void service()?.loadSlot(slot),
  };
}

/** What the UI layer needs to show a slot's picture (an image widget's `saveSlot`). */
export function slotPictures(service: () => ProjectSaveService | null): {
  saveThumbnail: (slot: number) => { stamp: string; picture: () => Promise<string | null> } | null;
  saveThumbnailsKey: () => string;
} {
  return {
    saveThumbnail: (slot) => {
      const saves = service();
      const known = saves?.slots().find((s) => s.slot === slot);
      if (saves === null || known?.thumbnail === undefined) return null;
      return { stamp: `${known.savedAt}|${known.bytes}|${known.thumbnail.bytes}`, picture: () => saves.thumbnail(slot) };
    },
    saveThumbnailsKey: () => {
      const saves = service();
      return saves === null ? '' : saves.slots().map((s) => `${s.slot}:${s.savedAt}:${s.thumbnail?.bytes ?? 0}`).join(',');
    },
  };
}
