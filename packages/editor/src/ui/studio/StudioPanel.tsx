/**
 * The Studio tab: what came into the project from Thirdlight Studio, the ones
 * that are out of date first, each with its old and new look and why, and one
 * button for all of them; or what else is saved there, to be added
 * (`StudioShelf`). It is there only while a Studio is set up.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';

import type { StudioAsset } from '@thirdlight/protocol';

import { outOfDate, studioLists, studioName, studioSort, studioState } from '../../session/studio-assets';
import { EVERYTHING } from '../../session/studio-shelf';
import type { TileThumbnails } from '../../viewport/thumbnails';
import { Segmented } from '../editmode/controls';
import { StudioActions, StudioStanding } from './StudioAssetParts';
import { StudioPictures } from './StudioPictures';
import { ShelfSearch, StudioShelfList } from './StudioShelf';
import type { StudioModel } from './studio-context';

/** How many of the ones that need nothing are listed at a time. */
const REST_STEP = 50;

/** `folder`: where something that is added goes when nobody says otherwise. */
export function StudioPanel(p: { studio: StudioModel; thumbnails: TileThumbnails | null; folder: string; onShow: (assetId: string) => void }): JSX.Element {
  const { studio } = p;
  const { view, shelf } = studio;
  const [open, setOpen] = useState(0);
  const [filter, setFilter] = useState(EVERYTHING);
  const { due, rest } = studioLists(view);
  const ready = outOfDate(view).filter((a) => !view.updating.includes(a.path));
  const row = (a: StudioAsset): JSX.Element => {
    const [first] = a.assetIds;
    return (
      <li key={a.path} className="tl-studio__row" data-studio-asset={a.name} data-state={a.left ? 'left' : a.state}>
        <button className="tl-studio__what" disabled={first === undefined} onClick={() => first !== undefined && p.onShow(first)} title={first === undefined ? `${a.path}: its files are here, but no asset of this project is made of them` : `${a.path}: show it in the Inspector`}>
          <StudioPictures asset={a} studio={studio} thumbnails={p.thumbnails} />
          <span className="tl-studio__name">
            {studioName(a)}
            <span className="tl-studio__sort">{studioSort(a)}</span>
          </span>
        </button>
        <StudioStanding asset={a} studio={studio} />
        <StudioActions asset={a} studio={studio} onShow={p.onShow} />
      </li>
    );
  };
  return (
    <div className="tl-studio" aria-label="assets from Studio">
      <div className="tl-studio__head">
        <Segmented
          aria="what of Studio is listed"
          value={shelf.open ? 'add' : 'here'}
          onChange={(v) => shelf.show(v === 'add')}
          options={[
            { id: 'here', label: `In this project${view.items.length > 0 ? ` (${view.items.length})` : ''}`, hint: 'What came from Studio, and what of it is out of date' },
            { id: 'add', label: 'Add from Studio', hint: 'What is saved in Studio, to bring it into this project' },
          ]}
        />
        {shelf.open ? (
          <>
            <ShelfSearch shelf={shelf} filter={filter} onFilter={setFilter} />
            <span className="tl-studio__summary" role="status">
              {shelf.list !== null && shelf.problem}
            </span>
            <button className="tl-btn tl-btn--small" disabled={shelf.reading} onClick={shelf.read} title="Ask Studio again what is saved there">
              Read again
            </button>
          </>
        ) : (
          <>
            <span className="tl-studio__summary" role="status" data-studio-state={view.state}>
              {studioState(view, Date.now())}
            </span>
            {ready.length > 1 && (
              <button className="tl-btn tl-btn--small tl-btn--primary" onClick={() => studio.update(ready)} title="Bring all of them up to date. One undo takes all of it back">
                Update all {ready.length}
              </button>
            )}
            <button className="tl-btn tl-btn--small" disabled={view.state === 'looking'} onClick={() => studio.look()} title="Compare the project's assets with what Studio makes now">
              Look again
            </button>
          </>
        )}
        <button className="tl-btn tl-btn--small" onClick={studio.openSetting} title={`Studio is at ${view.url}`}>
          Address…
        </button>
      </div>
      {shelf.open ? (
        <StudioShelfList studio={studio} filter={filter} folder={p.folder} onShow={p.onShow} />
      ) : (
        <ul className="tl-studio__list">
          {due.map(row)}
          {rest.length > 0 && (
            <li className="tl-studio__fold">
              <button className="tl-btn--link" aria-expanded={open > 0} onClick={() => setOpen(open > 0 ? 0 : REST_STEP)}>
                {open > 0 ? '▾' : '▸'} {rest.length === 1 ? 'One needs' : `${rest.length} need`} nothing
              </button>
            </li>
          )}
          {rest.slice(0, open).map(row)}
          {open > 0 && open < rest.length && (
            <li className="tl-studio__fold">
              <button className="tl-btn--link" onClick={() => setOpen(open + REST_STEP)}>
                Show {Math.min(REST_STEP, rest.length - open)} more
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}
