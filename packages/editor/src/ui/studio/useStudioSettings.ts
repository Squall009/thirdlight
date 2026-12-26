/**
 * Changing what an asset from Thirdlight Studio is made by, in the editor:
 * the asset that is open (`StudioTweaks`), the Scene view drawing it by its
 * settings as they move, and taking it into the project, with the questions
 * that come before that.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';

import type { StudioAsset, StudioKeep, StudioUpdateReport, StudioView } from '@thirdlight/protocol';

import type { SessionClient } from '../../session/client';
import { asSentence, fileOf, modelsOf } from '../../session/studio-assets';
import { StudioTweaks } from '../../session/studio-tweak';
import type { SetNotice, ViewportRef } from '../shell/commands';
import type { StudioTalk } from './useStudio';

/** What a person said to the questions about applying settings: whose the change is, and that something may stop working. */
export interface ApplySaid {
  readonly keep?: StudioKeep;
  readonly anyway?: boolean;
}

export interface StudioSettingsModel {
  readonly tweaks: StudioTweaks | null;
  readonly open: (asset: StudioAsset) => void;
  readonly apply: (said: ApplySaid) => void;
}

export function useStudioSettings(d: {
  client: SessionClient | null;
  view: StudioView | null;
  /** The scenes the Scene view shows. */
  scenes: readonly string[];
  viewportRef: ViewportRef;
  finished: (report: StudioUpdateReport, applied: boolean) => Promise<void>;
  setTalk: (talk: StudioTalk) => void;
  setNotice: SetNotice;
}): StudioSettingsModel {
  const { client, view, viewportRef, finished, setTalk, setNotice } = d;
  const scenes = useRef(d.scenes);
  scenes.current = d.scenes;
  const tweaks = useMemo(
    () =>
      client === null
        ? null
        : new StudioTweaks({
            open: (path) => client.studio.open(path),
            shape: (path, recipe, of) => client.studio.shape(path, recipe, of),
            make: (path, recipe) => client.studio.make(path, recipe),
            file: (digest) => client.studio.file(digest),
            scenes: () => scenes.current,
            later: (ms, run) => {
              const t = setTimeout(run, ms);
              return () => clearTimeout(t);
            },
          }),
    [client],
  );

  /** The project's asset of the model that is changed, and the model the Scene view draws it from (null: its own). */
  const drawn = useRef<{ readonly assetId: string; digest: string | null } | null>(null);
  useEffect(() => {
    if (tweaks === null) return undefined;
    const follow = (): void => {
      const { current } = drawn;
      const placed = tweaks.get()?.placed ?? null;
      if (current === null || current.digest === (placed?.digest ?? null)) return;
      current.digest = placed?.digest ?? null;
      viewportRef.current?.standIn(current.assetId, placed);
    };
    const stop = tweaks.subscribe(follow);
    return () => {
      tweaks.close();
      stop();
    };
  }, [tweaks, viewportRef]);
  // Without a Studio there is nothing to change by, and an asset that is no longer in the project is not changed.
  useEffect(() => {
    const path = tweaks?.get()?.path;
    if (view === null || (view.state !== 'never' && !view.items.some((a) => a.path === path))) tweaks?.close();
  }, [tweaks, view]);

  const open = useCallback(
    (asset: StudioAsset): void => {
      const [model] = modelsOf(asset);
      if (tweaks === null || model === undefined) return;
      tweaks.close();
      drawn.current = { assetId: model.assetId, digest: null };
      void tweaks.open(asset.path, asset.state === 'changed');
    },
    [tweaks],
  );

  const apply = useCallback(
    async (said: ApplySaid): Promise<void> => {
      const tweak = tweaks?.get();
      if (client === null || tweaks === null || tweak == null || tweak.recipe === null || tweak.opened === null || tweak.applying) return;
      const { path, recipe, opened, changed } = tweak;
      const { current } = drawn;
      const file = (): string | undefined => (current === null ? undefined : fileOf(client.studio.get(), current.assetId));
      const had = file();
      tweaks.applying(true);
      // With its settings untouched it is only brought up to date: there is nothing new to save, or to ask about.
      const r = changed ? await client.studio.change(path, recipe, opened.saved?.version ?? null, said) : await client.studio.update([path], said.anyway === true ? [path] : []);
      if (tweaks.get()?.path !== path) return;
      const { update } = r.ok ? r : { update: null };
      if (update === null || update.updated.length === 0) tweaks.applying(false);
      if (!r.ok) return setNotice(`The settings were not applied. ${asSentence(r.error.message)}`);
      if (r.update.sharedWith !== undefined && r.update.sharedWith.length > 0) return setTalk({ kind: 'whose', path, games: r.update.sharedWith });
      if (r.update.confirm.length > 0) return setTalk({ kind: 'apply', said, concerns: r.update.confirm });
      if (r.update.updated.length === 0) return finished(r.update, changed);
      // The Scene view goes on drawing what was tried until the asset has its new file; settings that make the very same file bring none.
      drawn.current = null;
      tweaks.close();
      await finished(r.update, changed);
      await client.studio.read();
      if (current !== null && file() === had) viewportRef.current?.standIn(current.assetId, null);
    },
    [client, finished, setNotice, setTalk, tweaks, viewportRef],
  );
  return useMemo(() => ({ tweaks, open, apply: (said) => void apply(said) }), [apply, open, tweaks]);
}
