/**
 * Small pictures of an asset as it is and as Studio makes it now: a model's
 * are drawn like the tiles in the project window, a picture is its own.
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import type { StudioAsset } from '@thirdlight/protocol';

import { kindIcon } from '../../session/item-icons';
import { newLook } from '../../session/studio-assets';
import type { TileThumbnails } from '../../viewport/thumbnails';
import { TileImage } from '../assets/TileImage';
import { useAssetSummaries } from '../catalog/catalog-context';
import type { StudioModel } from './studio-context';

/** The picture of a new file while the caller is on screen (null: none yet, or there is nothing to see). */
function useNewPicture(a: StudioAsset, studio: Pick<StudioModel, 'pictures' | 'readFile'>): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const { pictures, readFile } = studio;
  const look = newLook(a);
  const [digest, kind] = [look?.digest, look?.kind];
  useEffect(() => {
    setUrl(null);
    if (digest === undefined) return;
    let live = true;
    if (kind === 'model') {
      const ref = { assetId: digest, kind: 'model', version: 1, digest, piece: null };
      void pictures.url(ref).then((u) => live && setUrl(u));
      const release = pictures.hold(ref);
      return () => {
        live = false;
        release();
      };
    }
    let made: string | null = null;
    void readFile(digest).then(
      (bytes) => {
        if (!live) return;
        made = URL.createObjectURL(new Blob([bytes as BlobPart]));
        setUrl(made);
      },
      () => undefined,
    );
    return () => {
      live = false;
      if (made !== null) URL.revokeObjectURL(made);
    };
  }, [digest, kind, pictures, readFile]);
  return url;
}

/** The project's asset that shows what an asset from Studio looks like: the one whose file is new, else its first. */
export function shownAssetId(a: StudioAsset, pathOf: (assetId: string) => string | undefined): string | undefined {
  const path = newLook(a)?.file.path;
  return a.assetIds.find((id) => path !== undefined && pathOf(id) === path) ?? a.assetIds[0];
}

export function StudioPictures(p: { asset: StudioAsset; studio: Pick<StudioModel, 'pictures' | 'readFile'>; thumbnails: TileThumbnails | null }): JSX.Element {
  const { asset } = p;
  const summaries = useAssetSummaries(asset.assetIds);
  const shown = shownAssetId(asset, (id) => {
    const s = summaries.find((x) => x?.assetId === id);
    return s?.convertedFrom?.sourcePath ?? s?.sourcePath;
  });
  const summary = summaries.find((s) => s?.assetId === shown);
  const next = useNewPicture(asset, p.studio);
  const kind = summary?.kind ?? 'model';
  return (
    <span className="tl-studio__pictures" aria-hidden="true">
      <TileImage summary={summary} kind={kind} piece={null} thumbnails={p.thumbnails} />
      {newLook(asset) !== null && (
        <>
          <span className="tl-studio__arrow">▸</span>
          <img className={next !== null ? 'tl-tile__img tl-tile__img--thumb' : 'tl-tile__img'} src={next ?? kindIcon(kind) ?? kindIcon('model')!} alt="" draggable={false} data-thumb={next === null ? 'pending' : 'ready'} />
        </>
      )}
    </span>
  );
}
