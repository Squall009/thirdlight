/**
 * The Inspector's part about an asset that came from Thirdlight Studio: how
 * it stands and why, the old look beside the new, and what can be done.
 * Nothing for any other asset, or without a Studio.
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import { newLook } from '../../session/studio-assets';
import type { TileThumbnails } from '../../viewport/thumbnails';
import { StudioActions, StudioStanding } from './StudioAssetParts';
import { StudioCompare } from './StudioCompare';
import { StudioPictures } from './StudioPictures';
import { useStudioModel } from './studio-context';

export function StudioSection(p: { assetId: string; kind: string; path: string | undefined; thumbnails: TileThumbnails | null }): JSX.Element | null {
  const studio = useStudioModel();
  const asset = studio?.of(p.assetId);
  const [comparing, setComparing] = useState(false);
  useEffect(() => setComparing(false), [p.assetId]);
  if (studio === null || asset === undefined) return null;
  // The new file of this very asset (a kit's pictures are assets of their own).
  const after = asset.state === 'changed' && p.kind === 'model' ? asset.files.find((f) => f.path === p.path)?.after : undefined;
  return (
    <section className="tl-inspector__section tl-studio" aria-label="from Studio">
      <div className="tl-panel__subtitle">From Studio</div>
      <div className="tl-studio__card">
        {newLook(asset) !== null && <StudioPictures asset={asset} studio={studio} thumbnails={p.thumbnails} />}
        <StudioStanding asset={asset} studio={studio} />
      </div>
      <StudioActions asset={asset} studio={studio} />
      {after !== undefined && after !== null && (
        <button className="tl-btn tl-btn--small" aria-pressed={comparing} onClick={() => setComparing((v) => !v)} title="The old and the new model next to each other at one scale, to be turned together">
          {comparing ? 'Close the comparison' : 'Compare in 3D'}
        </button>
      )}
      {comparing && after !== undefined && after !== null && <StudioCompare key={`${p.assetId}:${after.sha256}`} assetId={p.assetId} digest={after.sha256} files={studio.files} read={studio.readFile} />}
    </section>
  );
}

/** Over the Scene view while it draws assets as Studio makes them now. */
export function StudioSceneHint(): JSX.Element | null {
  const studio = useStudioModel();
  if (studio === null || studio.shown.length === 0) return null;
  const { shown } = studio;
  return (
    <div className="tl-studio-hint" role="status" data-testid="studio-scene-hint">
      <span>
        {shown.length === 1 ? 'One asset is' : `${shown.length} assets are`} drawn as Studio makes {shown.length === 1 ? 'it' : 'them'} now. The project has not changed.
      </span>
      <button className="tl-btn tl-btn--small tl-btn--primary" onClick={() => studio.update(shown)}>
        Update {shown.length === 1 ? 'it' : 'them'}
      </button>
      <button className="tl-btn tl-btn--small" onClick={() => shown.forEach((a) => studio.showInScene(a, false))}>
        Show the old {shown.length === 1 ? 'one' : 'ones'}
      </button>
    </div>
  );
}
