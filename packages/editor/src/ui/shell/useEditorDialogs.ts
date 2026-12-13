/**
 * The editor's modal dialogs' state and actions: which one is open, Export
 * game (and its zip), Play from… (a scene, script variables, a save slot, a
 * game mode), the instance-set scatter and the snapping settings' draft.
 */
import { useCallback, useState } from 'react';
import { INSTANCE_DENSITY_MIN_NEW } from '@thirdlight/project-model/limits';
import { SessionClient } from '../../session/client';
import { scatterProblem, scatterTransforms } from '../../session/instances';
import { editorWorkers } from '../../workers/editor-workers';
import type { ClientRef } from './commands';
import {
  desktopDownloadName,
  loadDesktopChoice,
  saveDesktopChoice,
  toggleDesktopPlatform,
  type DesktopPlatform,
  type ExportOutcome,
  type ListedDesktopBuild,
} from '../../session/desktop-export';

/** File → Export game…'s state: the desktop choice, the last export's outcome, the server's desktop builds. */
export interface ExportDialogState {
  busy: boolean;
  outcome: ExportOutcome | null;
  /** A download that failed. */
  error: string | null;
  choice: DesktopPlatform[];
  /** null until the listing has been read. */
  listing: ListedDesktopBuild[] | null;
}

/** This browser's storage, or none (a page without it keeps the choice in memory only). */
function browserStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export interface EditorDialogsDeps {
  clientRef: ClientRef;
  play: (start?: Parameters<SessionClient['playStart']>[1]) => Promise<void>;
  createEntityAt: (what: string, args: Record<string, unknown>, position?: number[]) => Promise<void>;
}

export function useEditorDialogs(deps: EditorDialogsDeps) {
  const { clientRef, play, createEntityAt } = deps;
  /** The open modal (File → Export…, Help → Shortcuts / About). */
  const [dialog, setDialog] = useState<'export' | 'shortcuts' | 'about' | 'instances' | 'playFrom' | 'snapping' | null>(null);
  /** The "Play from…" form (a scene, script variables as JSON, a save slot). */
  const [playFromForm, setPlayFromForm] = useState({ sceneId: '', variables: '', saveSlot: '', mode: '', link: '', busy: false, error: null as string | null });
  /**
   * The scatter dialog's form (an instance set of one model).
   * A 20 × 20 m square (it was a 40 × 8 m side-scroller strip) —
   * no view direction assumed; 200 copies at 0.7–1.3× with a random turn read
   * as a natural scatter of props at any scale.
   */
  const [scatter, setScatter] = useState({ assetId: '', count: '200', width: '20', depth: '20', scaleMin: '0.7', scaleMax: '1.3', randomYaw: true, seed: '1', busy: false, error: null as string | null });
  const [exportState, setExportState] = useState<ExportDialogState>(() => ({ busy: false, outcome: null, error: null, choice: loadDesktopChoice(browserStorage()), listing: null }));
  /** File → Export game…: a fresh dialog with the last desktop choice, and the desktop builds already on the server. */
  const openExport = useCallback(() => {
    setExportState({ busy: false, outcome: null, error: null, choice: loadDesktopChoice(browserStorage()), listing: null });
    setDialog('export');
    const c = clientRef.current;
    if (!c) return;
    void c.listDesktopBuilds().then((r) => {
      if (r.ok) setExportState((st) => ({ ...st, listing: r.builds }));
    });
  }, [clientRef]);
  /** Turn one desktop platform on or off (remembered for the next export). */
  const setDesktopPlatform = useCallback((platform: DesktopPlatform, on: boolean) => {
    setExportState((st) => ({ ...st, choice: saveDesktopChoice(browserStorage(), toggleDesktopPlatform(st.choice, platform, on)) }));
  }, []);
  /** The admin export route with the chosen desktop platforms, then the listing again (builds made and pruned). */
  const exportGame = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    const choice = exportState.choice;
    setExportState((st) => ({ ...st, busy: true, outcome: null, error: null }));
    const outcome = await c.exportProject(choice);
    setExportState((st) => ({ ...st, busy: false, outcome }));
    const listed = await c.listDesktopBuilds();
    if (listed.ok) setExportState((st) => ({ ...st, listing: listed.builds }));
  }, [clientRef, exportState.choice]);
  const saveBlob = useCallback(async (fetchBlob: () => Promise<Blob>, name: string) => {
    try {
      const url = URL.createObjectURL(await fetchBlob());
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      setExportState((st) => ({ ...st, error: e instanceof Error ? e.message : String(e) }));
    }
  }, []);
  const downloadExport = useCallback(async (dir: string) => {
    const c = clientRef.current;
    if (c) await saveBlob(() => c.fetchExportZip(dir), `${dir.replace('@', '-')}.zip`);
  }, [clientRef, saveBlob]);
  const downloadDesktopBuild = useCallback(async (file: string) => {
    const c = clientRef.current;
    if (c) await saveBlob(() => c.fetchDesktopBuild(file), desktopDownloadName(file));
  }, [clientRef, saveBlob]);
  /** Scatter copies of one model into a new instance set at the point the camera looks at. */
  const createInstanceSet = useCallback(async () => {
    const c = clientRef.current;
    if (!c) return;
    const opts = {
      count: Number(scatter.count),
      width: Number(scatter.width),
      depth: Number(scatter.depth),
      scaleMin: Number(scatter.scaleMin),
      scaleMax: Number(scatter.scaleMax),
      randomYaw: scatter.randomYaw,
      seed: Number(scatter.seed),
    };
    const problem = scatter.assetId === '' ? 'choose a model' : scatterProblem(opts);
    if (problem !== null) {
      setScatter((f) => ({ ...f, error: problem }));
      return;
    }
    setScatter((f) => ({ ...f, busy: true, error: null }));
    // The placements are computed in the editor worker (inline without one: the same function).
    let floats: Float32Array;
    try {
      floats = await editorWorkers().run('scatter', () => ({ input: opts }), { inline: () => scatterTransforms(opts) });
    } catch (e) {
      setScatter((f) => ({ ...f, busy: false, error: e instanceof Error ? e.message : String(e) }));
      return;
    }
    const published = await c.publishInstanceBuffer(floats);
    if (!published.ok) {
      setScatter((f) => ({ ...f, busy: false, error: published.error.message }));
      return;
    }
    const name = `${c.content.getAsset(scatter.assetId)?.displayName ?? 'Model'} ×${published.count}`;
    await createEntityAt('Instance set', { kind: 'group', name, components: { instances: { asset: { assetId: scatter.assetId }, buffer: published.digest, count: published.count, densityMin: INSTANCE_DENSITY_MIN_NEW } } });
    setScatter((f) => ({ ...f, busy: false }));
    setDialog(null);
  }, [clientRef, scatter.count, scatter.width, scatter.depth, scatter.scaleMin, scatter.scaleMax, scatter.randomYaw, scatter.seed, scatter.assetId, createEntityAt]);
  /**
   * "Play from…" — the same play start as the Play button with
   * start options (the backend resolves them; `tl_play_start` sends the same).
   */
  const playFrom = useCallback(async () => {
    const f = playFromForm;
    let variables: Record<string, unknown> | undefined;
    if (f.variables.trim() !== '') {
      try {
        const v = JSON.parse(f.variables) as unknown;
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('not an object');
        variables = v as Record<string, unknown>;
      } catch {
        setPlayFromForm((x) => ({ ...x, error: 'Variables must be a JSON object, e.g. {"gold": 100}' }));
        return;
      }
    }
    let link: Record<string, unknown> | undefined;
    if (f.link.trim() !== '') {
      try {
        const v = JSON.parse(f.link) as unknown;
        if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('not an object');
        link = v as Record<string, unknown>;
      } catch {
        setPlayFromForm((x) => ({ ...x, error: 'The network link must be a JSON object, e.g. {"delayMs": 100, "jitterMs": 50}' }));
        return;
      }
    }
    const start = {
      ...(f.sceneId !== '' ? { sceneId: f.sceneId } : {}),
      // The network link conditions (the backend checks them).
      ...(link !== undefined ? { link } : {}),
      ...(variables !== undefined ? { variables } : {}),
      ...(f.saveSlot !== '' ? { saveSlot: f.saveSlot } : {}),
      // The game mode the run starts in.
      ...(f.mode !== '' ? { mode: f.mode } : {}),
    };
    setPlayFromForm((x) => ({ ...x, busy: true, error: null }));
    try {
      await play(start);
      setPlayFromForm((x) => ({ ...x, busy: false }));
      setDialog(null);
    } catch (e) {
      const body = (e as { body?: { error?: { message?: unknown } } }).body;
      const message = typeof body?.error?.message === 'string' ? body.error.message : e instanceof Error ? e.message : 'Play could not start';
      setPlayFromForm((x) => ({ ...x, busy: false, error: message }));
    }
  }, [playFromForm, play]);
  // The snapping settings' form while the dialog is open.
  const [snapDraft, setSnapDraft] = useState<{ translateM: string; rotateDeg: string; scale: string } | null>(null);

  return { dialog, setDialog, playFromForm, setPlayFromForm, scatter, setScatter, exportState, openExport, setDesktopPlatform, snapDraft, setSnapDraft, exportGame, downloadExport, downloadDesktopBuild, createInstanceSet, playFrom };
}

export type EditorDialogsState = ReturnType<typeof useEditorDialogs>;
