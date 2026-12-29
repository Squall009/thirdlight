/**
 * The editor's Play: the play session (started over HTTP, its snapshot over
 * WS), the isolated preview (a separate-origin iframe and the checked message
 * bridge), the backend's relays to the running game (screenshots,
 * diagnostics, input, control, observation) and the editor's own requests to
 * it (the Play debug view, the visual-script debugger, the Play label's
 * renderer and game mode, clearing the Play save).
 */
import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { BATCHING_URL_PARAM, OCCLUSION_URL_PARAM, occlusionFromUrl, BUILD_KEEP_URL_PARAM, buildKeepFromUrl, MERGING_URL_PARAM, RELEASED_BUILD_KEEP_MS, pageSearch, rendererPreferenceFromUrl, RENDERER_URL_PARAM, RENDER_URL_PARAMS, renderSettingsFromUrl, SHADOW_CACHE_URL_PARAM, SLOW_FRAMES_URL_PARAM, slowFramesFromUrl, UPSCALE_URL_PARAM, upscaleFilterFromUrl, TAAU_URL_PARAM, taauFlag, SURFACE_READ_URL_PARAM, VOLUME_SETTINGS_URL_PARAM, VOXEL_LIGHT_URL_PARAM, VOXEL_PATHS_URL_PARAM, VOXEL_GAS_URL_PARAM, VOXEL_LIQUID_URL_PARAM, VOXEL_SHADOWS_URL_PARAM, VOXEL_SUN_URL_PARAM, FAR_PASS_URL_PARAM, FAR_LIGHT_URL_PARAM, FAR_FEEDBACK_URL_PARAM, FINE_BRICKS_URL_PARAM, FINE_TEXTURE_URL_PARAM, FLUID_LOOK_URL_PARAM, FLUID_UNDERWATER_URL_PARAM, FOG_INTERACTIVE_URL_PARAM, PROP_CELLS_URL_PARAM, COVER_TINT_URL_PARAM } from '@thirdlight/three-adapter';
import { GRID_STAMP_URL_PARAM, VOXEL_DETAIL_URL_PARAM, VOXEL_GRIDS_URL_PARAM, VOXEL_RELIEF_URL_PARAM } from '@thirdlight/voxel';
import { pageFlagOn } from '@thirdlight/shared';
import { FRAME_RATE_CAP_URL_PARAM, frameRateCapFromUrl, SIM_DELAY_URL_PARAM, simDelayFromUrl } from '@thirdlight/runtime';
import type { readEditorConfig } from '../../config';
import type { SessionClient } from '../../session/client';
import { Bridge } from '../../preview/bridge';
import type { DebugRequest, DebugResult } from '../../preview/play-debug';
import type { GameplayBackendError } from '../GameplayPanel';
import { localRelayId } from './commands';
import { playRefusedNotice, startPlayOnce, watchPlayStart, type PlayStarting } from '../../session/play-start-watch';

export interface PlayInfo {
  playSessionId: string;
  playBase: string | null;
  snapshot: unknown | null;
  snapshotId: string;
  revision: number;
  /** The immutable locator capability + build identity. */
  contentId: string | null;
  buildId: string | null;
  contentPath: string | null;
}

/** A relay request's list of names (sections, UI view model keys), as the backend checked it; absent when not sent. */
const stringList = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined);

/** A relay's answer as the preview gave it: ok and the named keys, or its error. */
function outcome(r: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = { ok: r.ok };
  if (r.ok === true) for (const k of keys) if (r[k] !== undefined) out[k] = r[k];
  if (r.ok !== true) out.error = r.error;
  return out;
}

/** File a stopped recording's text in the game folder, then answer the control with the file (or why it was not filed). */
async function fileRecording(client: SessionClient, playSessionId: string, r: Record<string, unknown>, text: string, ack: (frame: Record<string, unknown>) => void): Promise<void> {
  const result = r.result as Record<string, unknown>;
  const filed = await client.playRecording(playSessionId, text);
  const recording = { ...(result.recording as Record<string, unknown>), ...(filed.ok ? { file: filed.file, bytes: filed.bytes } : { error: filed.message.slice(0, 512) }) };
  ack({ type: 'game.control.ack', relayId: r.relayId, ok: true, result: { ...result, recording } });
}

export function usePlaySession(
  cfg: MutableRefObject<ReturnType<typeof readEditorConfig>>,
  clientRef: MutableRefObject<SessionClient | null>,
  modesCount: number,
  setGameplayError: Dispatch<SetStateAction<GameplayBackendError | null>>,
  setNotice: (message: string | null) => void,
) {
  /** The page's ?renderer= flag (it overrides the project setting everywhere, Play included). */
  const urlRenderer = useRef(rendererPreferenceFromUrl(pageSearch()));
  /** The page's ?threads= flag (where Play runs its simulation), passed on to the play page. */
  const urlThreads = useRef(/[?&]threads=([A-Za-z0-9]{1,16})(?:[&#]|$)/.exec(pageSearch())?.[1] ?? null);
  /** The page's ?simDelayMs= flag (a slowed simulation worker, for debugging; the game page reads it), passed on likewise. */
  const urlSimDelay = useRef(simDelayFromUrl(pageSearch()));
  /** The page's ?frameRateCap= flag (pins the play's frame-rate cap: a measurement runs uncapped), passed on likewise. */
  const urlFrameRateCap = useRef(frameRateCapFromUrl(pageSearch()));
  const [playRenderer, setPlayRenderer] = useState<Record<string, unknown> | null>(null);
  const bridgeRef = useRef<Bridge | null>(null);
  const playIframeRef = useRef<HTMLIFrameElement | null>(null);
  const [playing, setPlaying] = useState(false);
  // The stage the backend prepares while a Play start is answered (null: none under way).
  const [playStarting, setPlayStarting] = useState<PlayStarting | null>(null);
  /** A Play start is open (a second press sends nothing). */
  const playStartOpen = useRef(false);
  const [playInfo, setPlayInfo] = useState<PlayInfo | null>(null);
  /** Forwards a backend relay request to the running preview (latest play state). */
  const forwardRelayRef = useRef<(req: Record<string, unknown>) => void>(() => undefined);
  useEffect(() => {
    forwardRelayRef.current = (req) => {
      const b = bridgeRef.current;
      const client = clientRef.current;
      if (!client) return;
      const type = String(req.type);
      if (b === null || playInfo === null) {
        const error = { code: 'not_ready', message: 'no play preview is running in the editor' };
        if (type === 'input.request') client.sendRelayAck({ type: 'input.result', requestId: req.requestId, ok: false, error });
        else {
          const ackType = { 'screenshot.request': 'screenshot.ack', 'play.diagnostics.request': 'play.diagnostics.ack', 'game.control.request': 'game.control.ack', 'game.observe.request': 'game.observe.ack' }[type];
          if (ackType !== undefined) client.sendRelayAck({ type: ackType, relayId: req.relayId, ok: false, error });
        }
        return;
      }
      const psid = playInfo.playSessionId;
      // Only the asked parts, when a tool named them (the backend checked the names).
      const sections = stringList(req.sections);
      if (type === 'screenshot.request') b.requestScreenshot(psid, String(req.relayId), typeof req.maxWidth === 'number' ? req.maxWidth : undefined, typeof req.answerWithinMs === 'number' ? req.answerWithinMs : undefined, req.ui === false ? false : undefined);
      else if (type === 'play.diagnostics.request') b.requestDiagnostics(psid, String(req.relayId), sections);
      else if (type === 'input.request') b.requestInput(psid, String(req.requestId), req.frames as never, req.restart === true, req.hold === true);
      else if (type === 'game.control.request') b.requestGameControl(psid, String(req.relayId), String(req.command), typeof req.sceneId === 'string' ? req.sceneId : undefined, typeof req.name === 'string' ? { name: req.name, args: (req.args ?? {}) as Record<string, unknown> } : undefined, typeof req.answerWithinMs === 'number' ? req.answerWithinMs : undefined, typeof req.level === 'string' ? req.level : undefined);
      else if (type === 'game.observe.request') b.requestGameObserve(psid, String(req.relayId), typeof req.entityId === 'string' ? req.entityId : undefined, sections, stringList(req.uiValues));
    };
  }, [clientRef, playInfo]);

  /**
   * One observation of the running Play with `entityId`'s script
   * property values (the Play debug view) — over the preview bridge, answered
   * by the preview from the running game; null when nothing answers in 2 s.
   */
  const observeEntity = useCallback(
    (entityId: string): Promise<Record<string, unknown> | null> =>
      new Promise((resolve) => {
        const b = bridgeRef.current;
        if (b === null || playInfo === null) {
          resolve(null);
          return;
        }
        const relayId = localRelayId();
        debugWaitersRef.current.set(relayId, resolve);
        b.requestGameObserve(playInfo.playSessionId, relayId, entityId);
        window.setTimeout(() => {
          if (debugWaitersRef.current.delete(relayId)) resolve(null);
        }, 2000);
      }),
    [playInfo],
  );

  /**
   * One poll of the visual-script debugger in the running Play —
   * over the preview bridge, answered by the preview from the running game
   * (the editor runs no game code); null when nothing answers in 2 s.
   */
  const debugPlay = useCallback(
    (req: DebugRequest): Promise<DebugResult | null> =>
      new Promise((resolve) => {
        const b = bridgeRef.current;
        if (b === null || playInfo === null) {
          resolve(null);
          return;
        }
        const relayId = localRelayId();
        debugWaitersRef.current.set(relayId, (r) => resolve(r as unknown as DebugResult | null));
        b.requestDebug(playInfo.playSessionId, relayId, req);
        window.setTimeout(() => {
          if (debugWaitersRef.current.delete(relayId)) resolve(null);
        }, 2000);
      }),
    [playInfo],
  );

  /**
   * One poll of the profiler panel: the running Play's frame profile taken in
   * since `after` (the cursor of the last answer; absent: all it keeps), with
   * the build and renderer a capture's header names — over the preview
   * bridge, answered by the play page; null when nothing answers in 2 s.
   * `gpu` starts (or stops) the page's GPU measurement with the read.
   */
  const profilePlay = useCallback(
    (after?: { page: number; sim: number; spikes: number }, gpu?: 'measure' | 'cancel'): Promise<Record<string, unknown> | null> =>
      new Promise((resolve) => {
        const b = bridgeRef.current;
        if (b === null || playInfo === null) {
          resolve(null);
          return;
        }
        const relayId = localRelayId();
        debugWaitersRef.current.set(relayId, resolve);
        b.requestProfile(playInfo.playSessionId, relayId, after, gpu);
        window.setTimeout(() => {
          if (debugWaitersRef.current.delete(relayId)) resolve(null);
        }, 2000);
      }),
    [playInfo],
  );

  // The play's renderer (backend, state, reason) for the Play label, from its
  // diagnostics (every play has them; the observation needs a game).
  const playDiagnostics = useCallback(
    (): Promise<Record<string, unknown> | null> =>
      new Promise((resolve) => {
        const b = bridgeRef.current;
        if (b === null || playInfo === null) {
          resolve(null);
          return;
        }
        const relayId = localRelayId();
        debugWaitersRef.current.set(relayId, resolve);
        b.requestDiagnostics(playInfo.playSessionId, relayId);
        window.setTimeout(() => {
          if (debugWaitersRef.current.delete(relayId)) resolve(null);
        }, 2000);
      }),
    [playInfo],
  );
  useEffect(() => {
    if (!playing || playInfo === null) {
      setPlayRenderer(null);
      return;
    }
    let alive = true;
    const tick = async (): Promise<void> => {
      const d = await playDiagnostics();
      const r = (d?.['renderer'] as { renderer?: unknown } | null | undefined)?.renderer;
      if (alive && typeof r === 'object' && r !== null && !Array.isArray(r)) setPlayRenderer(r as Record<string, unknown>);
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [playing, playInfo, playDiagnostics]);
  /** The running Play's current game mode (the toolbar shows it; null: none or not playing). */
  const [playMode, setPlayMode] = useState<{ current: string; name: string } | null>(null);
  // The running Play's game mode for the toolbar (from its diagnostics; a project with modes).
  useEffect(() => {
    if (!playing || playInfo === null || modesCount === 0) {
      setPlayMode(null);
      return;
    }
    let alive = true;
    const tick = async (): Promise<void> => {
      const d = await playDiagnostics();
      const m = d?.['mode'] as { current?: unknown; name?: unknown } | undefined;
      if (alive && m !== undefined && typeof m.current === 'string') setPlayMode((p) => (p !== null && p.current === m.current ? p : { current: m.current as string, name: typeof m.name === 'string' ? m.name : '' }));
    };
    void tick();
    const timer = window.setInterval(() => void tick(), 400);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [playing, playInfo, playDiagnostics, modesCount]);
  // The note of the editor's own Play control (clearing the Play save).
  const [playSaveNote, setPlaySaveNote] = useState<string | null>(null);
  const localRelaysRef = useRef(new Set<string>());
  /** The editor's own observation requests (the Play debug view), by relay id. */
  const debugWaitersRef = useRef(new Map<string, (r: Record<string, unknown> | null) => void>());
  // ---- the isolated play preview (separate-origin iframe + bridge) --------
  useEffect(() => {
    if (!playInfo || !playInfo.playBase || playInfo.snapshot === null || !playing) return;
    const config = cfg.current;
    if (!config.ok) return;
    const iframe = playIframeRef.current;
    if (!iframe) return;
    const previewOrigin = config.config.previewOrigin;
    const bridge = new Bridge({
      direction: 'editor',
      expectedOrigin: previewOrigin,
      targetOrigin: previewOrigin,
      post: (data, target) => iframe.contentWindow?.postMessage(data, target),
      isTrustedSource: (s) => s === iframe.contentWindow,
    });
    bridgeRef.current = bridge;

    let snapshotSent = false;
    // The preview's boot (its page loaded, its handshake answered) is load progress too: before the snapshot the
    // composition reports none, and on a loaded host the boot alone can outlast the backend's present timeout.
    const progress = (): void => void clientRef.current?.sendPlayPreviewProgress(playInfo.playSessionId);
    bridge.on('tl.handshake.ack', () => {
      if (snapshotSent) return;
      snapshotSent = true;
      progress();
      if (playInfo.contentId !== null && playInfo.buildId !== null) {
        bridge.sendPlayContentExpect(playInfo.playSessionId, playInfo.contentId, playInfo.buildId);
      }
      bridge.sendSnapshot(playInfo.playSessionId, playInfo.snapshot);
    });
    bridge.on('tl.ready', (m) => {
      const r = m as { snapshotId?: string; revision?: number };
      setPlayInfo((p) => (p ? { ...p, snapshotId: r.snapshotId ?? p.snapshotId, revision: r.revision ?? p.revision } : p));
      // The editor presented the preview and
      // received its `tl.ready` → send the WS `play.preview.ready` exactly
      // once; the backend marks the play `presented`
      // (lifting the 15 s present-timeout).
      clientRef.current?.sendPlayPreviewReady(playInfo.playSessionId);
    });
    // Load progress keeps the backend's present timeout from firing while the preview still moves.
    bridge.on('tl.load.progress', progress);
    // Play's key, pressed while the game had the keyboard.
    bridge.on('tl.stop.request', () => {
      bridge.requestStop(playInfo.playSessionId);
      void clientRef.current?.playStop(playInfo.playSessionId);
    });
    bridge.on('tl.stopped', (m) => {
      // Only the play still running ends here. When the backend stops a play and starts the next at once (a play-test's
      // runs), the session already holds the next play while this page has not re-rendered, and the stopped page's
      // report reaches this bridge (or the next one's, through the reused frame) late: it must not end the next play
      // before its page loads.
      const stopped = (m as { playSessionId?: unknown }).playSessionId;
      const active = clientRef.current?.getActivePlay()?.playSessionId ?? null;
      if (stopped !== playInfo.playSessionId || (active !== null && active !== stopped)) return;
      setPlaying(false);
      setPlayInfo(null);
    });
    // The preview could not
    // start → relay it over WS (`play.preview.failed`);
    // the backend stops the play `preview_failed` (truthful + immediate, not
    // the 15 s present-timeout). The editor also surfaces the code locally.
    bridge.on('tl.error', (m) => {
      const r = m as { code?: string; message?: string; phase?: string };
      const failure = { code: r?.code ?? 'play_content_not_ready', message: r?.message ?? `preview failed${r?.phase ? ` (${r.phase})` : ''}` };
      setGameplayError(failure);
      setNotice(`Play failed: ${failure.message}`);
      void clientRef.current?.sendPlayPreviewFailed(playInfo.playSessionId, r?.code ?? 'play_content_not_ready', r?.message);
    });
    // The running game's problems go to the backend's Problems log (it writes one line per kind and play).
    bridge.on('tl.play.problem', (m) => {
      const r = m as { code: string; message: string };
      clientRef.current?.sendPlayProblem(playInfo.playSessionId, r.code, r.message);
    });
    // Relay results: the preview's exact answer goes back to the backend.
    const ack = (frame: Record<string, unknown>): void => clientRef.current?.sendRelayAck(frame);
    bridge.on('tl.screenshot.result', (m) => {
      const r = m as Record<string, unknown>;
      ack({ type: 'screenshot.ack', relayId: r.relayId, ...outcome(r, ['dataUrl', 'width', 'height', 'stale']) });
    });
    bridge.on('tl.diagnostics.result', (m) => {
      const r = m as Record<string, unknown>;
      // The Play label's own diagnostics requests are not the backend's relays.
      const waiter = debugWaitersRef.current.get(String(r.relayId));
      if (waiter !== undefined) {
        debugWaitersRef.current.delete(String(r.relayId));
        waiter(r.ok === true && typeof r.diagnostics === 'object' && r.diagnostics !== null ? (r.diagnostics as Record<string, unknown>) : null);
        return;
      }
      ack({ type: 'play.diagnostics.ack', relayId: r.relayId, ...outcome(r, ['diagnostics']) });
    });
    bridge.on('tl.input.result', (m) => {
      const r = m as Record<string, unknown>;
      ack({ type: 'input.result', requestId: r.requestId, ...outcome(r, ['appliedFromStep', 'appliedToStep']) });
    });
    bridge.on('tl.game.control.result', (m) => {
      const r = m as Record<string, unknown>;
      // The editor's own requests (clear the Play save) are not the backend's relays.
      if (localRelaysRef.current.delete(String(r.relayId))) {
        setPlaySaveNote(r.ok === true ? 'The Play save was cleared (restart Play to start without it).' : 'Clearing the Play save failed.');
        return;
      }
      // A stopped recording: its text is filed in the game folder first, and the answer names the file (or why not).
      if (r.ok === true && typeof r.recording === 'string' && clientRef.current !== null) return void fileRecording(clientRef.current, playInfo.playSessionId, r, r.recording, ack);
      ack({ type: 'game.control.ack', relayId: r.relayId, ...outcome(r, ['result']) });
    });
    bridge.on('tl.game.observe.result', (m) => {
      const r = m as Record<string, unknown>;
      // The Play debug view's own observations are not the backend's relays.
      const waiter = debugWaitersRef.current.get(String(r.relayId));
      if (waiter !== undefined) {
        debugWaitersRef.current.delete(String(r.relayId));
        waiter(r.ok === true && typeof r.result === 'object' && r.result !== null ? (r.result as Record<string, unknown>) : null);
        return;
      }
      ack({ type: 'game.observe.ack', relayId: r.relayId, ...outcome(r, ['result']) });
    });
    // The visual-script debugger's and the profiler panel's polls (the editor's own; never a backend relay).
    const ownAnswer = (m: unknown): void => {
      const r = m as Record<string, unknown>;
      const waiter = debugWaitersRef.current.get(String(r.relayId));
      if (waiter === undefined) return;
      debugWaitersRef.current.delete(String(r.relayId));
      waiter(r.ok === true && typeof r.result === 'object' && r.result !== null ? (r.result as Record<string, unknown>) : null);
    };
    bridge.on('tl.debug.result', ownAnswer);
    bridge.on('tl.profile.result', ownAnswer);

    const onLoad = (): void => {
      // The editor holds the retained play.started snapshot; on the
      // iframe load it runs the handshake, then sends the snapshot. The v2
      // handshake also carries the locator capability + build identity.
      bridge.beginHandshake(playInfo.playSessionId, false, playInfo.contentId ?? '', playInfo.buildId ?? '');
    };
    const onMsg = (ev: MessageEvent): void => {
      bridge.handleMessage({ origin: ev.origin, source: ev.source, data: ev.data });
    };
    const onFrameLoad = (): void => {
      progress();
      onLoad();
    };
    iframe.addEventListener('load', onFrameLoad);
    window.addEventListener('message', onMsg);
    // The preview may finish loading before this listener exists (the load
    // event is then missed): keep offering the handshake until it is acked.
    const retry = window.setInterval(() => {
      if (snapshotSent) window.clearInterval(retry);
      else onLoad();
    }, 300);
    return () => {
      window.clearInterval(retry);
      iframe.removeEventListener('load', onFrameLoad);
      window.removeEventListener('message', onMsg);
      bridgeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the play bridge restarts only when the play session's identity changes
  }, [playing, playInfo?.playSessionId, playInfo?.playBase, playInfo?.snapshot, playInfo?.contentId, playInfo?.buildId]);
  const play = useCallback(async (start?: Parameters<SessionClient['playStart']>[1]) => {
    const c = clientRef.current;
    if (!c) return;
    // While the start is answered, the stage the backend prepares shows on the Play button; a refused (or timed-out)
    // start says why and the stage it was in; the Problems log keeps it.
    let last: PlayStarting | null = null;
    const r = await startPlayOnce(playStartOpen, setPlayStarting, () => {
      const unwatch = watchPlayStart(() => c.playProgress(), (s) => setPlayStarting((last = s)));
      return c
        .playStart(false, start)
        .catch((e: unknown) => void setNotice(playRefusedNotice(c.describeError(e).message, last)))
        .finally(unwatch);
    });
    if (r === undefined || r === null) return;
    // The snapshot arrives via the retained play.started WS event; the iframe
    // is created once both playBase (HTTP) and snapshot (WS) are present.
    setPlayInfo((p) => ({
      playSessionId: r.playSessionId,
      playBase: r.playBase,
      snapshot: p?.snapshot ?? null,
      snapshotId: r.snapshotId,
      revision: r.revision,
      contentId: r.playContent?.contentId ?? null,
      buildId: r.playContent?.buildId ?? null,
      contentPath: r.playContent?.path ?? null,
    }));
  }, [clientRef, setNotice]);
  const stop = useCallback(async () => {
    const c = clientRef.current;
    const b = bridgeRef.current;
    if (!c || !playInfo) return;
    b?.requestStop(playInfo.playSessionId);
    await c.playStop(playInfo.playSessionId);
  }, [clientRef, playInfo]);
  // The play loads from its own content locator on the preview origin.
  // The editor page's ?renderer= flag is passed on to the play page (and ?batching=off, ?threads=, ?simDelayMs=, ?frameRateCap=,
  // the render settings' ?ao=, ?renderScale=, ?dynamicResolution=, ?sharpPixels=, ?upscale=bilinear, ?slowFrames=, ?voxelPaths=,
  // ?voxelShadows=, ?voxelSun=, ?voxelLight=, ?farPass=, ?farLight=, ?fineBricks=, ?fineTexture=, ?voxelGrids=, ?gridStamp=, ?voxelDetail=, ?voxelRelief=, ?propCells= and ?coverTint=, and the culling
  // comparisons ?occlusion= and ?portals=off, which the Scene view draws with too).
  const previewSrc =
    playInfo?.playBase && playInfo.contentId !== null && playInfo.contentPath !== null
      ? `${playInfo.playBase.replace(/\/$/, '')}${playInfo.contentPath}?play=${playInfo.playSessionId}&content=${playInfo.contentId}${urlRenderer.current !== null ? `&${RENDERER_URL_PARAM}=${urlRenderer.current}` : ''}${pageFlagOn(pageSearch(), BATCHING_URL_PARAM) ? '' : `&${BATCHING_URL_PARAM}=off`}${pageFlagOn(pageSearch(), MERGING_URL_PARAM) ? '' : `&${MERGING_URL_PARAM}=off`}${pageFlagOn(pageSearch(), SHADOW_CACHE_URL_PARAM) ? '' : `&${SHADOW_CACHE_URL_PARAM}=off`}${urlThreads.current !== null ? `&threads=${urlThreads.current}` : ''}${urlSimDelay.current > 0 ? `&${SIM_DELAY_URL_PARAM}=${urlSimDelay.current}` : ''}${urlFrameRateCap.current !== undefined ? `&${FRAME_RATE_CAP_URL_PARAM}=${urlFrameRateCap.current ?? 'none'}` : ''}${upscaleFilterFromUrl(pageSearch()) === 'bilinear' ? `&${UPSCALE_URL_PARAM}=bilinear` : ''}${slowFramesFromUrl(pageSearch()) > 0 ? `&${SLOW_FRAMES_URL_PARAM}=${slowFramesFromUrl(pageSearch()) / 1000}` : ''}${renderFlags(pageSearch())}${cullingFlags(pageSearch())}${buildKeepFromUrl(pageSearch()) !== RELEASED_BUILD_KEEP_MS ? `&${BUILD_KEEP_URL_PARAM}=${buildKeepFromUrl(pageSearch())}` : ''}`
      : null;
  /** Clears the running Play's save (the Saves panel), or null when nothing is running. */
  const clearPlaySave =
    playInfo !== null && bridgeRef.current !== null
      ? () => {
          const relayId = localRelayId();
          localRelaysRef.current.add(relayId);
          bridgeRef.current?.requestGameControl(playInfo.playSessionId, relayId, 'clearSave');
        }
      : null;

  return {
    playing, setPlaying, playStarting, playInfo, setPlayInfo, bridgeRef, playIframeRef, forwardRelayRef, playRenderer, playMode, playSaveNote,
    observeEntity, debugPlay, profilePlay, play, stop, previewSrc, clearPlaySave,
  };
}

export type PlaySession = ReturnType<typeof usePlaySession>;

/** The page's culling comparisons (`?occlusion=`, its pyramid view included, and `?portals=off`) as Play's query part. */
function cullingFlags(search: string): string {
  const occlusion = occlusionFromUrl(search) !== null ? new URLSearchParams(search).get(OCCLUSION_URL_PARAM) : null;
  return `${occlusion !== null ? `&${OCCLUSION_URL_PARAM}=${encodeURIComponent(occlusion)}` : ''}`;
}

/** The page's render-setting flags (`?ao=`, `?renderScale=`, `?dynamicResolution=`, `?sharpPixels=`) as Play's query part. */
function renderFlags(search: string): string {
  const pinned = renderSettingsFromUrl(search);
  const taau = taauFlag(search);
  // The voxel surfaces' comparisons: every draw on the full program, the surfaces as static shadow casters, the far
  // bricks shaded per fragment, the far field without visibility feedback, fine far bricks past the detail ring and what they read of the texture sets;
  // the lighting store, its light lit but not read, and its settings laid over the tier's; a bench's structure grid placements;
  // the fluids' underwater stage left out of the post output and their look without its detail pattern; interactive fog on or off at any tier; how finely near walls are carved.
  const q = new URLSearchParams(search);
  const voxel = [VOXEL_PATHS_URL_PARAM, VOXEL_LIQUID_URL_PARAM, VOXEL_GAS_URL_PARAM, VOXEL_SHADOWS_URL_PARAM, VOXEL_SUN_URL_PARAM, VOXEL_LIGHT_URL_PARAM, SURFACE_READ_URL_PARAM, VOLUME_SETTINGS_URL_PARAM, FAR_PASS_URL_PARAM, FAR_LIGHT_URL_PARAM, FAR_FEEDBACK_URL_PARAM, FINE_BRICKS_URL_PARAM, FINE_TEXTURE_URL_PARAM, VOXEL_GRIDS_URL_PARAM, GRID_STAMP_URL_PARAM, FLUID_UNDERWATER_URL_PARAM, FLUID_LOOK_URL_PARAM, FOG_INTERACTIVE_URL_PARAM, VOXEL_DETAIL_URL_PARAM, VOXEL_RELIEF_URL_PARAM, PROP_CELLS_URL_PARAM, COVER_TINT_URL_PARAM].map((k) => (q.get(k) !== null ? `&${k}=${encodeURIComponent(q.get(k)!)}` : '')).join('');
  return `${voxel}${taau !== null ? `&${TAAU_URL_PARAM}=${taau}` : ''}${pinned.ambientOcclusion !== undefined ? `&${RENDER_URL_PARAMS.ao}=${pinned.ambientOcclusion}` : ''}${pinned.renderScale !== undefined ? `&${RENDER_URL_PARAMS.renderScale}=${pinned.renderScale}` : ''}${pinned.dynamicResolution !== undefined ? `&${RENDER_URL_PARAMS.dynamicResolution}=${pinned.dynamicResolution ? 'on' : 'off'}` : ''}${pinned.sharpPixels !== undefined ? `&${RENDER_URL_PARAMS.sharpPixels}=${pinned.sharpPixels ? 'on' : 'off'}` : ''}`;
}
