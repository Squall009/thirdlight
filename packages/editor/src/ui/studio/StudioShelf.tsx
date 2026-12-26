/**
 * What is saved in Thirdlight Studio, to be picked from: pictures to look
 * through, and beside them the chosen one with the folder it goes into and
 * the buttons that bring it.
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import type { StudioSavedAsset } from '@thirdlight/protocol';

import { kindIcon } from '../../session/item-icons';
import { ago, studioName } from '../../session/studio-assets';
import { shelfGames, shelfList, type ShelfFilter } from '../../session/studio-shelf';
import type { StudioModel } from './studio-context';
import type { ShelfModel } from './useStudioShelf';

/** How many are shown at a time: each has a picture of its own to be read. */
const STEP = 60;

function Picture(p: { asset: StudioSavedAsset; shelf: ShelfModel }): JSX.Element {
  const { asset } = p;
  const { picture } = p.shelf;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setUrl(null);
    void picture(asset).then((u) => live && setUrl(u));
    return () => void (live = false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the same version of it has the same picture, whenever the list was read
  }, [asset.name, asset.version, asset.picture, picture]);
  return <img className="tl-studio-shelf__picture" src={url ?? kindIcon('model')!} alt="" draggable={false} data-thumb={url === null ? 'pending' : 'ready'} />;
}

/** How long something has been on its way. */
function Waiting(p: { since: number }): JSX.Element {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  return <>{Math.max(0, Math.round((now - p.since) / 1000))} s</>;
}

/** The chosen one, and what can be done with it. */
function Chosen(p: { asset: StudioSavedAsset; studio: StudioModel; folder: string; onShow: (assetId: string) => void }): JSX.Element {
  const { asset, studio } = p;
  const { shelf } = studio;
  const [folder, setFolder] = useState(p.folder);
  useEffect(() => setFolder(p.folder), [p.folder]);
  const since = shelf.adding.get(asset.name);
  const first = asset.here === null ? undefined : studio.view.items.find((a) => a.path === asset.here)?.assetIds[0];
  const small = 'tl-btn tl-btn--small';
  const into = folder.trim().replace(/^\/+|\/+$/g, '');
  return (
    <div className="tl-studio-shelf__chosen" data-studio-saved={asset.name}>
      <div className="tl-studio__card">
        <Picture asset={asset} shelf={shelf} />
        <div className="tl-studio-shelf__facts">
          <b>{studioName(asset)}</b>
          <span className="tl-studio__sort">{asset.label}</span>
          <span className="tl-studio__sort">
            Version {asset.version}, saved {ago(asset.savedAt, Date.now())}
          </span>
          {asset.game !== null && <span className="tl-studio__sort">For the game {asset.game}</span>}
        </div>
      </div>
      {since !== undefined ? (
        <p className="tl-studio-shelf__line" role="status">
          Studio is making it: <Waiting since={since} />. You can go on working, it comes by itself.
        </p>
      ) : asset.here !== null ? (
        <>
          <p className="tl-studio-shelf__line">
            <b className="tl-studio__state is-same">In this project</b>, in {asset.here.slice(0, Math.max(0, asset.here.lastIndexOf('/'))) || 'the game folder itself'}.
          </p>
          {(shelf.uses.get(asset.name) ?? []).map((line) => (
            <p key={line} className="tl-studio-shelf__line">
              {line}
            </p>
          ))}
          {first !== undefined && (
            <button className={small} onClick={() => p.onShow(first)} title="Show it in the Inspector">
              Show it
            </button>
          )}
        </>
      ) : (
        <>
          <label className="tl-studio-shelf__folder" title="It gets a folder of its own in this one">
            Into the folder
            <input className="tl-input" aria-label="folder it goes into" value={folder} spellCheck={false} onChange={(e) => setFolder(e.target.value)} />
          </label>
          <span className="tl-studio-shelf__buttons">
            <button className={`${small} tl-btn--primary`} disabled={into === '' || !shelf.canPlace} onClick={() => shelf.add(asset, into, true)} title={shelf.canPlace ? 'Bring it into the project, set up as it is meant to be used, and put it where the camera looks. One undo takes it back' : 'Open a scene to place it in'}>
              Add and place
            </button>
            <button className={small} disabled={into === ''} onClick={() => shelf.add(asset, into, false)} title="Bring it into the project, set up as it is meant to be used. One undo takes it back">
              Add
            </button>
          </span>
        </>
      )}
    </div>
  );
}

/** What is looked for, beside the switch between the two lists. */
export function ShelfSearch(p: { shelf: ShelfModel; filter: ShelfFilter; onFilter: (f: ShelfFilter) => void }): JSX.Element {
  const { filter, onFilter } = p;
  const { list } = p.shelf;
  const games = list === null ? [] : shelfGames(list);
  const choice = (what: 'family' | 'game', every: string, options: readonly string[]): JSX.Element => (
    <select className="tl-input tl-input--small" aria-label={what} value={filter[what] ?? ''} onChange={(e) => onFilter({ ...filter, [what]: e.target.value === '' ? null : e.target.value })}>
      <option value="">{every}</option>
      {options.map((o) => (
        <option key={o} value={o}>
          {what === 'game' && o === list?.game ? `${o} (this one)` : o}
        </option>
      ))}
    </select>
  );
  return (
    <>
      <input className="tl-input tl-input--small tl-studio-shelf__search" type="search" placeholder="search" aria-label="search what is saved in Studio" value={filter.search} onChange={(e) => onFilter({ ...filter, search: e.target.value })} />
      {choice('family', 'every family', list?.families ?? [])}
      {games.length > 0 && choice('game', 'every game', games)}
    </>
  );
}

export function StudioShelfList(p: { studio: StudioModel; filter: ShelfFilter; folder: string; onShow: (assetId: string) => void }): JSX.Element {
  const { studio, filter } = p;
  const { shelf } = studio;
  const [name, setName] = useState<string | null>(null);
  const [shown, setShown] = useState(STEP);
  useEffect(() => setShown(STEP), [filter]);
  if (shelf.list === null) {
    return (
      <div className="tl-studio-shelf__empty" role="status">
        {shelf.problem ?? 'Asking Studio what is saved there…'}
      </div>
    );
  }
  const fitting = shelfList(shelf.list, filter);
  const chosen = shelf.list.assets.find((a) => a.name === name);
  return (
    <div className="tl-studio-shelf">
      <div className="tl-studio-shelf__list" role="listbox" aria-label="saved in Studio">
        {fitting.slice(0, shown).map((a) => {
          const coming = shelf.adding.has(a.name);
          return (
            <button key={a.name} role="option" aria-selected={a.name === name} className={`tl-tile tl-studio-shelf__tile${a.name === name ? ' is-selected' : ''}`} data-studio-tile={a.name} onClick={() => setName(a.name)} title={`${studioName(a)} · ${a.label}`}>
              <Picture asset={a} shelf={shelf} />
              <span className="tl-tile__name">{studioName(a)}</span>
              <span className={`tl-studio-shelf__sort${a.here !== null ? ' is-here' : ''}`}>{coming ? 'on its way…' : a.here !== null ? 'in this project' : a.label}</span>
            </button>
          );
        })}
        {fitting.length === 0 && <p className="tl-studio-shelf__empty">{shelf.list.assets.length === 0 ? 'Nothing is saved in Studio yet. What is saved there can be picked here.' : 'Nothing that is saved in Studio fits that.'}</p>}
        {fitting.length > shown && (
          <button className="tl-btn--link tl-studio-shelf__more" onClick={() => setShown(shown + STEP)}>
            Show {Math.min(STEP, fitting.length - shown)} more
          </button>
        )}
      </div>
      {chosen !== undefined ? (
        <Chosen key={chosen.name} asset={chosen} studio={studio} folder={p.folder} onShow={p.onShow} />
      ) : (
        <div className="tl-studio-shelf__chosen">
          <p className="tl-studio-shelf__line">Pick something to add it. It comes ready to use: a lamp with its light, a car in its parts, a building kit with its walls. One undo takes it back.</p>
        </div>
      )}
    </div>
  );
}
