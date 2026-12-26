/**
 * The assets from Thirdlight Studio in the editor: what the backend knows of
 * them, updating them (with the question before something would stop working,
 * and what there is to say afterwards), and the Scene view drawing an asset
 * as Studio makes it now before it is taken. The panels read it from
 * `StudioContext`.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';

import type { StudioAsset, StudioConcern, StudioUpdateReport } from '@thirdlight/protocol';

import type { SessionClient } from '../../session/client';
import { outOfDate, reportLines, studioAssetsById, studioName, updatedLine } from '../../session/studio-assets';
import type { ModelFiles } from '../../viewport/model-files';
import { editorRendererChoice } from '../../viewport/renderer-choice';
import { TileThumbnails } from '../../viewport/thumbnails';
import type { SetNotice, ViewportRef } from '../shell/commands';
import type { StudioModel } from './studio-context';

/** What an update asks before it goes on, and what an ended one leaves to say. */
export type StudioTalk =
  | { readonly kind: 'ask'; readonly paths: readonly string[]; readonly concerns: readonly StudioConcern[] }
  | { readonly kind: 'report'; readonly done: string | null; readonly lines: readonly string[] };

export interface StudioDialogsModel {
  readonly talk: StudioTalk | null;
  /** The names of the assets a talk is about, by their receipts. */
  readonly nameOf: (path: string) => string;
  /** Go on with all of them, or without the ones that raise a concern. */
  readonly goOn: (which: 'all' | 'others') => void;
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

export function useStudio(d: { client: SessionClient | null; viewportRef: ViewportRef; modelFilesRef: RefObject<ModelFiles | null>; notice: string | null; setNotice: SetNotice }): { model: StudioModel | null; dialogs: StudioDialogsModel; openSetting: () => void } {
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
  /** What the last update's notice says, of which assets, and whether they were seen up to date since. */
  const told = useRef<{ readonly text: string; readonly paths: readonly string[]; held: boolean } | null>(null);

  const finished = useCallback(
    (report: StudioUpdateReport): void => {
      const [done, lines] = [updatedLine(report, namesRef.current), reportLines(report, namesRef.current)];
      if (lines.length > 0) setTalk({ kind: 'report', done, lines });
      else if (done !== null) {
        told.current = { text: done, paths: report.updated.map((u) => u.path), held: false };
        setNotice(done, 'info');
      }
    },
    [setNotice],
  );
  // An update that was taken back, or is out of date again, no longer is what its notice says.
  useEffect(() => {
    const { current } = told;
    if (current === null) return;
    const due = outOfDate(view).some((a) => current.paths.includes(a.path));
    if (!due) current.held = true;
    else if (current.held) {
      told.current = null;
      if (notice === current.text) setNotice(null);
    }
  }, [notice, setNotice, view]);
  const run = useCallback(
    async (paths: readonly string[], anyway: readonly string[]): Promise<void> => {
      if (client === null || paths.length === 0) return;
      const r = await client.studio.update(paths, anyway);
      if (!r.ok) return setNotice(`Nothing was updated: ${r.error.message}`);
      if (r.update.confirm.length > 0) setTalk({ kind: 'ask', paths, concerns: r.update.confirm });
      else finished(r.update);
    },
    [client, finished, setNotice],
  );

  /** The new file of an asset's model, by the asset (null: it has none). */
  const newModels = useCallback(
    (a: StudioAsset): { assetId: string; digest: string }[] =>
      a.assetIds.flatMap((assetId) => {
        const asset = client?.content.getAsset(assetId);
        const path = asset?.kind !== 'model' ? undefined : (asset.convertedFrom?.sourcePath ?? asset.sourcePath);
        const after = a.files.find((f) => f.path === path)?.after;
        return after === undefined || after === null ? [] : [{ assetId, digest: after.sha256 }];
      }),
    [client],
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
      const now = a?.state === 'changed' ? newModels(a).find((m) => m.assetId === assetId)?.digest : undefined;
      if (now !== digest) void standIn(assetId, now ?? null);
    }
  }, [byId, newModels, standIn, standIns]);

  const openSetting = useCallback(() => setSetting(true), []);
  const readFile = useCallback((digest: string) => client!.studio.file(digest), [client]);
  const model = useMemo((): StudioModel | null => {
    if (client === null || view === null || pictures === null) return null;
    const inScene = (a: StudioAsset): boolean => a.assetIds.some((id) => standIns.has(id));
    const said = (r: { ok: true } | { ok: false; error: { message: string } }): void => (r.ok ? undefined : setNotice(r.error.message));
    return {
      view,
      of: (assetId) => byId.get(assetId),
      look: (again) => void client.studio.look(again).then(said),
      update: (assets) => void run(assets.map((a) => a.path), []),
      leave: (a, leave) => void client.studio.leave([a.path], leave).then(said),
      inScene,
      showInScene: (a, on) => {
        for (const m of newModels(a)) void standIn(m.assetId, on ? m.digest : null);
      },
      shown: view.items.filter(inScene),
      openSetting,
      pictures,
      readFile,
      files: modelFilesRef,
    };
  }, [byId, client, modelFilesRef, newModels, openSetting, pictures, readFile, run, setNotice, standIn, standIns, view]);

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
    close,
    setting,
    closeSetting: useCallback(() => setSetting(false), []),
  };
  return { model, dialogs, openSetting };
}
