/**
 * The Inspector's part about an asset that came from Thirdlight Studio, or
 * about the model of an object that did: how it stands and why, the old look
 * beside the new, what can be done, and its settings while they are changed.
 * Nothing for any other asset, or without a Studio.
 *
 * Browser-only (React).
 */
import { useEffect, useRef, useState, type JSX } from 'react';

import { modelsOf, newLook, studioName } from '../../session/studio-assets';
import type { TileThumbnails } from '../../viewport/thumbnails';
import { StudioActions, StudioStanding } from './StudioAssetParts';
import { StudioCompare } from './StudioCompare';
import { StudioPictures } from './StudioPictures';
import { StudioSettings } from './StudioSettings';
import { useStudioModel, useTweak } from './studio-context';

/** `ofObject`: it is shown for an object that uses the asset. */
export function StudioSection(p: { assetId: string; thumbnails: TileThumbnails | null; ofObject?: boolean }): JSX.Element | null {
  const studio = useStudioModel();
  const tweak = useTweak(studio);
  const asset = studio?.of(p.assetId);
  const [comparing, setComparing] = useState(false);
  useEffect(() => setComparing(false), [p.assetId]);
  // Its settings are as long as the Inspector: they start at its top, and once they are gone their place is still in sight.
  const here = useRef<HTMLElement | null>(null);
  const changing = asset !== undefined && tweak?.path === asset.path;
  const was = useRef(changing);
  useEffect(() => {
    if (was.current !== changing) here.current?.scrollIntoView({ block: changing ? 'start' : 'nearest' });
    was.current = changing;
  }, [changing]);
  if (studio === null || asset === undefined) return null;
  // What is about its model is said of that alone (its pictures are assets of their own).
  const model = modelsOf(asset).find((m) => m.assetId === p.assetId);
  const after = model?.newer ?? null;
  const open = model !== undefined && tweak?.path === asset.path ? tweak : null;
  return (
    <section ref={here} className="tl-inspector__section tl-studio" aria-label="from Studio">
      <div className="tl-panel__subtitle">From Studio</div>
      {p.ofObject === true && <p className="tl-inspector__hint">{studioName(asset)}: every object that uses it changes with it.</p>}
      <div className="tl-studio__card">
        {newLook(asset) !== null && <StudioPictures asset={asset} studio={studio} thumbnails={p.thumbnails} />}
        <StudioStanding asset={asset} studio={studio} />
      </div>
      {open !== null ? (
        <StudioSettings tweak={open} studio={studio} assetId={p.assetId} />
      ) : (
        <>
          <StudioActions asset={asset} studio={studio} />
          {after !== null && (
            <button className="tl-btn tl-btn--small" aria-pressed={comparing} onClick={() => setComparing((v) => !v)} title="The old and the new model next to each other at one scale, to be turned together">
              {comparing ? 'Close the comparison' : 'Compare in 3D'}
            </button>
          )}
          {comparing && after !== null && <StudioCompare key={`${p.assetId}:${after}`} assetId={p.assetId} digest={after} files={studio.files} read={studio.readFile} />}
        </>
      )}
    </section>
  );
}

/** Over the Scene view while it draws an asset by settings that are being changed, or assets as Studio makes them now. */
export function StudioSceneHint(p: { onShow: (assetId: string) => void }): JSX.Element | null {
  const studio = useStudioModel();
  const tweak = useTweak(studio);
  if (studio === null) return null;
  const tweaked = tweak?.differs === true ? studio.view.items.find((a) => a.path === tweak.path) : undefined;
  if (tweak !== null && tweaked !== undefined) {
    const [model] = modelsOf(tweaked);
    return (
      <div className="tl-studio-hint" role="status" data-testid="studio-scene-hint">
        <span>
          You are trying settings of {studioName(tweaked)}{tweak.placed?.stage === 'rough' ? ' (a rough shape so far)' : ''}. The project has not changed.
        </span>
        <button className="tl-btn tl-btn--small tl-btn--primary" disabled={tweak.applying || tweak.problem !== null} onClick={studio.apply}>
          {tweak.applying ? 'Applying…' : 'Apply'}
        </button>
        <button className="tl-btn tl-btn--small" disabled={tweak.applying} onClick={studio.tweaks.close}>
          Cancel
        </button>
        {model !== undefined && (
          <button className="tl-btn tl-btn--small" onClick={() => p.onShow(model.assetId)} title="Show its settings in the Inspector">
            Settings
          </button>
        )}
      </div>
    );
  }
  const { shown } = studio;
  if (shown.length === 0) return null;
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
