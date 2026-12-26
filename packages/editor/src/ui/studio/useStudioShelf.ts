/**
 * What is saved in Thirdlight Studio, to be added to the project from the
 * editor: the list as it was read last, the ones that are on their way (Studio
 * makes each anew, which takes it seconds, and work goes on meanwhile), and
 * what there was to say of the ones that came.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { StudioSavedAsset, StudioShelf, StudioView } from '@thirdlight/protocol';

import type { SessionClient } from '../../session/client';
import { asSentence, studioName } from '../../session/studio-assets';
import { addedLine, shelfUses } from '../../session/studio-shelf';
import type { PlayHerePlane } from '../../viewport/play-here';
import type { SetNotice, ViewportRef } from '../shell/commands';
import { waitFor } from '../wait-for';
import type { StudioTalk } from './useStudio';

/** How long an object that was placed is waited for, to be selected: a big project takes a while to be read. */
const READ_AGAIN_MS = 20_000;

export interface ShelfModel {
  /** The Studio tab lists what can be added (false: what is in the project already). */
  readonly open: boolean;
  readonly show: (open: boolean) => void;
  /** What is saved (null: it was not read yet), and why it could not be read. */
  readonly list: StudioShelf | null;
  readonly problem: string | null;
  readonly reading: boolean;
  readonly read: () => void;
  /** The ones on their way, by name, and since when. */
  readonly adding: ReadonlyMap<string, number>;
  /** A scene is open to place something in. */
  readonly canPlace: boolean;
  /** Bring one into a folder of its own in `folder`; `place`: and to where the camera looks. */
  readonly add: (asset: StudioSavedAsset, folder: string, place: boolean) => void;
  /** What is done with the ones that came, by name. */
  readonly uses: ReadonlyMap<string, readonly string[]>;
  /** The address of a saved one's small picture (null: there is none). */
  readonly picture: (asset: StudioSavedAsset) => Promise<string | null>;
}

export interface StudioShelfDeps {
  readonly client: SessionClient | null;
  readonly view: StudioView | null;
  /** The scene something is placed in (null: none is open), and its default plane. */
  readonly sceneId: string | null;
  readonly plane: PlayHerePlane | undefined;
  readonly viewportRef: ViewportRef;
  /** What is selected; another value: somebody selected something else. */
  readonly selection: unknown;
  /** Asked for before something is made: selects it once it is there. */
  readonly selectLater: () => (ids: readonly string[]) => Promise<void>;
  /** Whether the panels have an object by now. */
  readonly isShown: (id: string) => boolean;
  /** Bring the Studio tab to the front. */
  readonly showTab: () => void;
  readonly setTalk: (talk: StudioTalk) => void;
  readonly setNotice: SetNotice;
}

/** The pictures of saved assets, each read once and kept while the editor is open. */
function usePictures(client: SessionClient | null): ShelfModel['picture'] {
  const pictures = useMemo(() => ({ client, urls: new Map<string, Promise<string | null>>() }), [client]);
  useEffect(() => () => void [...pictures.urls.values()].forEach((u) => void u.then((url) => url !== null && URL.revokeObjectURL(url))), [pictures]);
  return useCallback(
    (asset) => {
      const key = `${asset.name}@${asset.version}`;
      const known = pictures.urls.get(key);
      if (known !== undefined || pictures.client === null || !asset.picture) return known ?? Promise.resolve(null);
      const url = pictures.client.studio.picture(asset).then((bytes) => URL.createObjectURL(new Blob([bytes as BlobPart])), () => null);
      pictures.urls.set(key, url);
      return url;
    },
    [pictures],
  );
}

export function useStudioShelf(d: StudioShelfDeps): ShelfModel {
  const { client, view, sceneId, plane, viewportRef, selectLater, isShown, showTab, setTalk, setNotice } = d;
  /** Null: nobody has said yet which list to show. */
  const [chosen, setChosen] = useState<boolean | null>(null);
  const [list, setList] = useState<StudioShelf | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const [adding, setAdding] = useState<ReadonlyMap<string, number>>(new Map());
  const [uses, setUses] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const picture = usePictures(client);
  const selection = useRef(d.selection);
  selection.current = d.selection;

  const read = useCallback(async (): Promise<void> => {
    if (client === null) return;
    setReading(true);
    const r = await client.studio.saved();
    setReading(false);
    if (r.ok) setList(r.shelf);
    setProblem(r.ok ? null : asSentence(r.error.message));
  }, [client]);

  // A project without anything from Studio starts with what there is to be had.
  const open = chosen ?? (view !== null && view.items.length === 0 && view.state !== 'never');
  // What of it is here is known anew when the project's own list changes: something came, or was taken back.
  const here = view?.items.map((a) => a.path).join('\n');
  const url = view?.url;
  useEffect(() => {
    if (open && url !== undefined) void read();
  }, [open, url, here, read]);

  const add = useCallback(
    async (asset: StudioSavedAsset, folder: string, place: boolean): Promise<void> => {
      if (client === null) return;
      const [select, selected] = [selectLater(), selection.current];
      setAdding((m) => new Map(m).set(asset.name, Date.now()));
      // Where the camera looks now, not where it looks once the asset is there.
      const position = place && sceneId !== null ? await viewportRef.current?.playHere.spot(plane) : undefined;
      const r = await client.studio.add(asset.name, folder, sceneId !== null && position !== undefined ? { sceneId, position } : null);
      setAdding((m) => new Map([...m].filter(([name]) => name !== asset.name)));
      if (!r.ok) return setNotice(`${studioName(asset)} was not added: ${r.error.message}`);
      const { added } = r;
      await Promise.all([client.studio.read(), read()]);
      const how = shelfUses(added);
      setUses((m) => new Map(m).set(asset.name, how));
      const done = [addedLine(asset, added), ...how].join(' ');
      if (added.notes.length > 0) setTalk({ kind: 'report', done, lines: added.notes });
      else setNotice(done, 'info');
      // Files of some kinds have the project read again, and the object is there once that is done. Somebody who went
      // on with something else meanwhile keeps that in hand.
      const { placed } = added;
      if (placed === null || (await waitFor(() => (isShown(placed) ? true : null), READ_AGAIN_MS)) === null) return;
      if (selection.current === selected) await select([placed]);
    },
    [client, isShown, plane, read, sceneId, selectLater, setNotice, setTalk, viewportRef],
  );

  const show = useCallback(
    (to: boolean): void => {
      setChosen(to);
      showTab();
    },
    [showTab],
  );
  return useMemo(
    () => ({ open, show, list, problem, reading, read: () => void read(), adding, canPlace: sceneId !== null, add: (asset, folder, place) => void add(asset, folder, place), uses, picture }),
    [add, adding, list, open, picture, problem, read, reading, sceneId, show, uses],
  );
}
