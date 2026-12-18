/**
 * What a host shows and writes of the page's profile: capture files with what the host knows of the run in their
 * header (the game's build and the renderer that drew it), the stats overlay a project opts into, and the capture
 * windows a page's query asks for (`?capture=<seconds>`, the desktop shell's `--tl-capture`).
 */
import type { FramePacingStats } from '@thirdlight/runtime';

import type { HostDom, HostDomNode } from './dom';
import { captureWindowsFor, downloadProfileCapture, type CaptureWindow } from './capture-window';
import { pageProfile } from './page-profile';
import { makeProfileCapture, rendererOf, type ProfileCapture } from './profile-capture';
import { createStatsOverlay, statsOverlayModeOf, type StatsOverlay } from './stats-overlay';

/** The page's profile now as a capture (the editor's Play page and an export alike: the build names which). */
export function profileCapture(buildId: string, adapter: () => { diagnostics?(): unknown } | null): ProfileCapture {
  // An exported game's page is its own top-level page; Play runs inside the editor's frame.
  const source = (globalThis as { self?: unknown; top?: unknown }).self !== (globalThis as { top?: unknown }).top ? 'play' : 'export';
  return makeProfileCapture(pageProfile.read(), { build: buildId, renderer: rendererOf(adapter()), source });
}

/** A host's stats overlay (null: the project has none) and capture windows (null: the page did not ask). */
export interface HostProfileViews {
  readonly overlay: StatsOverlay | null;
  readonly captures: CaptureWindow | null;
  dispose(): void;
}

/** The stats overlay the project's `stats_overlay` setting asks for, and the capture windows the page's query asks for. */
export function hostProfileViews(o: { dom: HostDom; container: HostDomNode; settings: unknown; buildId: string; adapter: () => { diagnostics?(): unknown; gpuMeasure?(): unknown } | null; pacing?: () => FramePacingStats | null }): HostProfileViews {
  const capture = (): ProfileCapture => profileCapture(o.buildId, o.adapter);
  const mode = statsOverlayModeOf(o.settings);
  const overlay = mode !== 'off' ? createStatsOverlay({ dom: o.dom, container: o.container, shown: mode === 'shown', profile: { read: () => pageProfile.read(), capture, measureGpu: () => void pageProfile.measureGpu() } }) : null;
  const asked = captureWindowsFor((globalThis as { location?: { search?: string } }).location?.search ?? '', { frames: (after) => pageProfile.frames(after), capture, save: (c) => downloadProfileCapture(o.dom, o.container, c), ...(o.pacing !== undefined ? { pacing: o.pacing } : {}) });
  if (asked.problem !== null) console.warn(`[game-host] ${asked.problem}`);
  return {
    overlay,
    captures: asked.window,
    dispose() {
      overlay?.dispose();
      asked.window?.dispose();
    },
  };
}
