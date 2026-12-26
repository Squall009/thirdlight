/**
 * The assets from Thirdlight Studio in the editor: what the backend knows of
 * them, updating them (with the question before something would stop working,
 * and what there is to say afterwards), the Scene view drawing an asset as
 * Studio makes it now before it is taken, and changing what one is made by
 * (`useStudioSettings`). The panels read it from `StudioContext`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

import type { StudioAsset, StudioConcern, StudioUpdateReport } from '@thirdlight/protocol';

import type { SessionClient } from '../../session/client';
import { filesOf, modelsOf, outOfDate, reportLines, studioAssetsById, studioName, updatedLine } from '../../session/studio-assets';
import type { ModelFiles } from '../../viewport/model-files';
import { editorRendererChoice } from '../../viewport/renderer-choice';
import { TileThumbnails } from '../../viewport/thumbnails';
import type { SetNotice, ViewportRef } from '../shell/commands';
import type { StudioModel } from './studio-context';
import { useStudioSettings, type ApplySaid } from './useStudioSettings';
import { useStudioShelf, type StudioShelfDeps } from './useStudioShelf';

/** What an update asks before it goes on, what changed settings ask before they are applied, and what an ended one leaves to say. */
export type StudioTalk =
  | { readonly kind: 'ask'; readonly paths: readonly string[]; readonly concerns: readonly StudioConcern[] }
  | { readonly kind: 'apply'; readonly said: ApplySaid; readonly concerns: readonly StudioConcern[] }
  | { readonly kind: 'whose'; readonly path: string; readonly games: readonly string[] }
  | { readonly kind: 'report'; readonly done: string | null; readonly lines: readonly string[] };

export interface StudioDialogsModel {
  readonly talk: StudioTalk | null;
  /** The names of the assets a talk is about, by their receipts. */
  readonly nameOf: (path: string) => string;
  /** Go on with all of them, or without the ones that raise a concern. */
  readonly goOn: (which: 'all' | 'others') => void;
  /** Apply the settings that are being changed, with what a person said to a question about them. */
  readonly apply: (said: ApplySaid) => void;
  readonly close: () => void;
  readonly setting: boolean;
  readonly closeSetting: () => void;
}

const NEVER = (): (() => void) => () => undefined;
const NOTHING = (): null => null;

/** Pictures of files that are not in the project, drawn like the tiles' and kept while the editor is open. */
function picturesOf(client: SessionClient): TileThumbnails {
  const kept = new Map<string, Blob>();
  return new TileThumbnails({
    read: (digest) => Promise.resolve(kept.get(digest) ?? null),
    store: async (digest, piece, png) => {
      if (piece === null) kept.set(digest, new Blob([png as BlobPart], { type: 'image/png' }));
    },
    // Asked for by their digest: such a file is no asset.
    modelBytes: (digest) => client.studio.file(digest),
    vertexColorsFor: () => 'data',
    renderer: editorRendererChoice,
  });
}

export interface StudioDeps extends Pick<StudioShelfDeps, 'client' | 'sceneId' | 'plane' | 'viewportRef' | 'selection' | 'selectLater' | 'isShown' | 'showTab' | 'setNotice'> {
  /** The scenes the Scene view shows. */
  readonly scenes: readonly string[];
  readonly modelFilesRef: RefObject<ModelFiles | null>;
  readonly notice: string | null;
}

export function useStudio(d: StudioDeps): { model: StudioModel | null; dialogs: StudioDialogsModel; openSetting: () => void } {
  const { client, viewportRef, modelFilesRef, notice, setNotice } = d;
  const view = useSyncExternalStore(client?.studio.subscribe ?? NEVER, client?.studio.get ?? NOTHING);
  const [talk, setTalk] = useState<StudioTalk | null>(null);
  const [setting, setSetting] = useState(false);
  /** The assets the Scene view draws from a new file, and that file (`wanted`: as last asked for). */
  const [standIns, setStandIns] = useState<ReadonlyMap<string, string>>(new Map());
  const wanted = useRef(new Map<string, string>());
  const pictures = useMemo(() => (client === null ? null : picturesOf(client)), [client]);
  useEffect(() => () => pictures?.dispose(), [pictures]);

  const byId = useMemo(() => studioAssetsById(view), [view]);
  const names = useMemo(() => new Map((view?.items ?? []).map((a) => [a.path, studioName(a)])), [view]);
  const namesRef = useRef(names);
  namesRef.current = names;
  /** What the last update's notice says, of which assets, and the files they had by it. */
  const told = useRef<{ readonly text: string; readonly paths: readonly string[]; readonly files: string } | null>(null);

  const finished = useCallback(
    async (report: StudioUpdateReport, applied: boolean): Promise<void> => {
      const [done, lines] = [updatedLine(report, namesRef.current, applied), reportLines(report, namesRef.current)];
      if (lines.length > 0) return setTalk({ kind: 'report', done, lines });
      if (done === null || client === null) return;
      const paths = report.updated.map((u) => u.path);
      await client.studio.read();
      told.current = { text: done, paths, files: filesOf(client.studio.get(), paths) };
      setNotice(done, 'info');
    },
    [client, setNotice],
  );
  // An update that was taken back, or is out of date again, no longer is what its notice says.
  useEffect(() => {
    const { current } = told;
    if (current === null) return;
    const due = outOfDate(view).some((a) => current.paths.includes(a.path));
    if (!due && filesOf(view, current.paths) === current.files) return;
    told.current = null;
    if (notice === current.text) setNotice(null);
  }, [notice, setNotice, view]);
  const run = useCallback(
    async (paths: readonly string[], anyway: readonly string[]): Promise<void> => {
      if (client === null || paths.length === 0) return;
      const r = await client.studio.update(paths, anyway);
      if (!r.ok) return setNotice(`Nothing was updated: ${r.error.message}`);
      if (r.update.confirm.length > 0) setTalk({ kind: 'ask', paths, concerns: r.update.confirm });
      else await finished(r.update, false);
    },
    [client, finished, setNotice],
  );

  const standIn = useCallback(
    async (assetId: string, digest: string | null): Promise<void> => {
      const { current } = wanted;
      if (digest === null) current.delete(assetId);
      else current.set(assetId, digest);
      setStandIns(new Map(current));
      if (digest === null) return viewportRef.current?.standIn(assetId, null);
      try {
        const bytes = await client!.studio.file(digest);
        // It may have been switched off, or another file asked for, while this one was on its way.
        if (current.get(assetId) === digest) viewportRef.current?.standIn(assetId, { digest, bytes });
      } catch (e) {
        current.delete(assetId);
        setStandIns(new Map(current));
        setNotice(`The new version could not be shown: ${client!.describeError(e).message}`);
      }
    },
    [client, setNotice, viewportRef],
  );
  // What was updated, or is no longer newer, is drawn as it is in the project again; another new file takes the last one's place.
  useEffect(() => {
    for (const [assetId, digest] of standIns) {
      const a = byId.get(assetId);
      const now = a === undefined ? null : (modelsOf(a).find((m) => m.assetId === assetId)?.newer ?? null);
      if (now !== digest) void standIn(assetId, now);
    }
  }, [byId, standIn, standIns]);
  const showInScene = useCallback(
    (a: StudioAsset, on: boolean): void => {
      for (const m of modelsOf(a)) if (m.newer !== null) void standIn(m.assetId, on ? m.newer : null);
    },
    [standIn],
  );
  const settings = useStudioSettings({ client, view, scenes: d.scenes, viewportRef, finished, setTalk, setNotice });

  const shelf = useStudioShelf({ client, view, sceneId: d.sceneId, plane: d.plane, viewportRef, selection: d.selection, selectLater: d.selectLater, isShown: d.isShown, showTab: d.showTab, setTalk, setNotice });

  const openSetting = useCallback(() => setSetting(true), []);
  const readFile = useCallback((digest: string) => client!.studio.file(digest), [client]);
  const model = useMemo((): StudioModel | null => {
    if (client === null || view === null || pictures === null || settings.tweaks === null) return null;
    const inScene = (a: StudioAsset): boolean => a.assetIds.some((id) => standIns.has(id));
    const said = (r: { ok: true } | { ok: false; error: { message: string } }): void => (r.ok ? undefined : setNotice(r.error.message));
    return {
      view,
      of: (assetId) => byId.get(assetId),
      look: (again) => void client.studio.look(again).then(said),
      update: (assets) => void run(assets.map((a) => a.path), []),
      leave: (a, leave) => void client.studio.leave([a.path], leave).then(said),
      inScene,
      showInScene,
      shown: view.items.filter(inScene),
      tweaks: settings.tweaks,
      settings: (a) => {
        // The Scene view draws one or the other.
        showInScene(a, false);
        settings.open(a);
      },
      apply: () => settings.apply({}),
      shelf,
      openSetting,
      pictures,
      readFile,
      files: modelFilesRef,
    };
  }, [byId, client, modelFilesRef, openSetting, pictures, readFile, run, setNotice, settings, shelf, showInScene, standIns, view]);

  const close = useCallback(() => setTalk(null), []);
  const dialogs: StudioDialogsModel = {
    talk,
    nameOf: (path) => names.get(path) ?? path,
    goOn: (which) => {
      if (talk?.kind !== 'ask') return;
      const asked = talk.concerns.map((c) => c.path);
      setTalk(null);
      void run(which === 'all' ? talk.paths : talk.paths.filter((p) => !asked.includes(p)), which === 'all' ? asked : []);
    },
    apply: (said) => {
      setTalk(null);
      settings.apply(said);
    },
    close,
    setting,
    closeSetting: useCallback(() => setSetting(false), []),
  };
  return { model, dialogs, openSetting };
}
