/**
 * What is shown of one asset from Thirdlight Studio wherever it is shown: how
 * it stands and why, what can be done about it, and the mark on its tile.
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';

import { isOutOfDate, type StudioAsset } from '@thirdlight/protocol';

import { modelsOf, newLook, standing, studioLines, studioPage, updateSize } from '../../session/studio-assets';
import { useStudioModel, useTweak, type StudioModel } from './studio-context';

/** How it stands, and what a person may want to know besides. */
export function StudioStanding(p: { asset: StudioAsset; studio: StudioModel }): JSX.Element {
  const { asset } = p;
  const updating = p.studio.view.updating.includes(asset.path);
  const size = isOutOfDate(asset) ? updateSize(asset) : null;
  return (
    <span className="tl-studio__standing">
      <b className={`tl-studio__state is-${asset.left ? 'left' : asset.state}`}>{updating ? 'Being updated…' : standing(asset)}</b>
      {size !== null && <span className="tl-studio__size"> · {size}</span>}
      {studioLines(asset).map((line) => (
        <span key={line} className="tl-studio__line">
          {line}
        </span>
      ))}
    </span>
  );
}

/** What can be done about it. `onShow`: show an asset in the Inspector first, where its settings are (absent: it is shown there). */
export function StudioActions(p: { asset: StudioAsset; studio: StudioModel; onShow?: (assetId: string) => void }): JSX.Element {
  const { asset, studio } = p;
  const tweak = useTweak(studio);
  const busy = studio.view.updating.includes(asset.path) || tweak?.path === asset.path;
  const model = asset.hasSettings ? modelsOf(asset)[0] : undefined;
  const due = isOutOfDate(asset);
  const small = 'tl-btn tl-btn--small';
  return (
    <span className="tl-studio__actions">
      {due && (
        <button className={`${small} tl-btn--primary`} disabled={busy} onClick={() => studio.update([asset])} title="Put the new version in the place of the old one. Everything that uses it stays where and as it is, and one undo takes it back">
          Update
        </button>
      )}
      {due && newLook(asset)?.kind === 'model' && (
        <button className={small} aria-pressed={studio.inScene(asset)} disabled={busy} onClick={() => studio.showInScene(asset, !studio.inScene(asset))} title="Draw the new version in the Scene view, where the asset is used. Nothing in the project changes">
          {studio.inScene(asset) ? 'Show the old one' : 'Show in the scene'}
        </button>
      )}
      {due && (
        <button className={small} disabled={busy} onClick={() => studio.leave(asset, true)} title="Keep it as it is in this project. It is offered again when Studio makes it differently once more">
          Keep as it is
        </button>
      )}
      {model !== undefined && (
        <button
          className={small}
          disabled={busy || tweak?.differs === true}
          onClick={() => {
            p.onShow?.(model.assetId);
            studio.settings(asset);
          }}
          title={tweak?.differs === true ? 'Another asset has settings that are not applied: apply or cancel them first' : 'Change what it is made by and see it in the scene. Nothing in the project changes until you apply it'}
        >
          Change its settings
        </button>
      )}
      {asset.left && (
        <button className={small} onClick={() => studio.leave(asset, false)} title="Offer the new version again">
          Offer again
        </button>
      )}
      {asset.state === 'failed' && (
        <button className={small} onClick={() => studio.look([asset.path])} title="Have Studio make it once more">
          Try again
        </button>
      )}
      <a className={small} href={studioPage(studio.view.url, asset)} target="_blank" rel="noreferrer" title="Open it in Thirdlight Studio, in a tab of its own">
        Open in Studio
      </a>
    </span>
  );
}

/** The mark on the tile of an asset that is out of date. */
export function StudioMark(p: { assetId: string }): JSX.Element | null {
  const asset = useStudioModel()?.of(p.assetId);
  if (asset === undefined || !isOutOfDate(asset)) return null;
  return (
    <span className="tl-tile__studio" role="img" aria-label="out of date" title={['Studio makes it differently now', ...asset.why].join('\n')}>
      ↻
    </span>
  );
}
