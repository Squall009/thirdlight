/**
 * The Lighting window's bake of the active scene: "Bake lighting" running
 * with its progress and outcome, and clearing a bake. The same run answers
 * an agent's request through the backend (`lighting.bake.request`).
 *
 * "Bake far light" of the scene's voxel worlds shares its progress and message (one bake at a time).
 *
 * Also the Scene view's lighting preview and debug views (the Lighting
 * window's level and live switches, the View menu's views and pass times):
 * view only, held here so they outlive the window.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { SceneHeaderView } from '../Hierarchy';
import { lightingBakeSummary, runLightingBake } from '../../viewport/lighting-bake-run';
import { clearFarLight, runFarLightBake } from '../../viewport/far-light-run';
import { SCENE_LIGHTING_DEFAULT, type SceneLightingState } from '../../viewport/lighting-view';
import { refusal, type ClientRef, type ViewportRef } from './commands';

/** Why this view cannot bake lighting (null: it can). */
export function lightingBakeUnavailable(api: string | null): string | null {
  return api === 'webgpu' ? null : 'baking lighting needs WebGPU; the Scene view draws with WebGL 2 (saved lighting still draws)';
}

/** `sceneApi`: the Scene view's graphics API (lighting bakes on WebGPU only). */
export function useLightingBake(clientRef: ClientRef, viewportRef: ViewportRef, activeScene: SceneHeaderView | null, sceneApi: string | null) {
  const [bakeBusy, setBakeBusy] = useState<{ text: string; fraction: number } | null>(null);
  const [bakeMessage, setBakeMessage] = useState<string | null>(null);
  const bakeAbortRef = useRef<AbortController | null>(null);
  const lightingUnavailable = lightingBakeUnavailable(sceneApi);
  const [sceneLighting, setSceneLighting] = useState<SceneLightingState>(SCENE_LIGHTING_DEFAULT);
  useEffect(() => void viewportRef.current?.sceneLighting.set(sceneLighting), [sceneLighting, viewportRef]);
  /** "Bake lighting" of the active scene (the button, and an agent's request through the backend): the outcome in words. */
  const bakeLighting = useCallback(async (): Promise<{ ok: true; message: string } | { ok: false; message: string }> => {
    const c = clientRef.current;
    const v = viewportRef.current;
    if (!c || !v || activeScene === null) return { ok: false, message: 'the editor has no scene open' };
    const abort = new AbortController();
    bakeAbortRef.current = abort;
    setBakeMessage(null);
    setBakeBusy({ text: 'preparing…', fraction: 0 });
    const r = await runLightingBake({ client: c, viewport: v, sceneId: activeScene.sceneId, sceneName: activeScene.name, onProgress: (text, fraction) => setBakeBusy({ text, fraction }), signal: abort.signal });
    bakeAbortRef.current = null;
    setBakeBusy(null);
    const message = r.ok ? lightingBakeSummary(r.bake.surface!) : `Bake failed: ${r.message}`;
    setBakeMessage(message);
    return r.ok ? { ok: true, message } : { ok: false, message: r.message };
  }, [activeScene, clientRef, viewportRef]);
  /** "Bake far light" of the active scene, `near`: with the near light (the button, and an agent's request): the outcome in words. */
  const bakeFarLight = useCallback(async (near = false): Promise<{ ok: true; message: string } | { ok: false; message: string }> => {
    const c = clientRef.current;
    const v = viewportRef.current;
    if (!c || !v || activeScene === null) return { ok: false, message: 'the editor has no scene open' };
    const abort = new AbortController();
    bakeAbortRef.current = abort;
    setBakeMessage(null);
    setBakeBusy({ text: 'preparing…', fraction: 0 });
    const r = await runFarLightBake({ client: c, viewport: v, sceneId: activeScene.sceneId, near, onProgress: (text, fraction) => setBakeBusy({ text, fraction }), signal: abort.signal }).catch((e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    bakeAbortRef.current = null;
    setBakeBusy(null);
    setBakeMessage(r.ok ? r.message : `The far light was not baked: ${r.message}`);
    return r;
  }, [activeScene, clientRef, viewportRef]);
  /** Take the scene's far light bakes away. */
  const clearFar = useCallback(async () => {
    const c = clientRef.current;
    const v = viewportRef.current;
    if (!c || !v || activeScene === null) return;
    const err = await clearFarLight({ client: c, viewport: v, sceneId: activeScene.sceneId });
    setBakeMessage(err === null ? 'The far light was cleared.' : `Clear failed: ${err}`);
  }, [activeScene, clientRef, viewportRef]);
  /** Clear the scene's whole bake (saved lighting, or the earlier bakers' lightmaps and probes). */
  const clearBake = useCallback(async () => {
    const c = clientRef.current;
    if (!c || activeScene === null || c.getLighting()[activeScene.sceneId] === undefined) return;
    const err = refusal(await c.command('setLighting', { sceneId: activeScene.sceneId, lighting: null }, c.projection.revision));
    setBakeMessage(err === null ? 'The bake was cleared.' : `Clear failed: ${err}`);
  }, [activeScene, clientRef]);

  return { bakeBusy, bakeMessage, bakeAbortRef, bakeLighting, bakeFarLight, clearFar, lightingUnavailable, clearBake, sceneLighting, setSceneLighting };
}

export type LightingBakeState = ReturnType<typeof useLightingBake>;
