/**
 * A page's picture for the sheet editor: as the browser draws it, and its
 * pixels to cut frames by, both as large as the page the frames were cut
 * from. An indexed page is shown in the colours its palette's first row
 * gives it.
 *
 * Browser-only (React, a canvas).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { SpritePage, SpriteSheet } from '@thirdlight/project-model';

import type { PagePixels } from '../../session/sprite-cut';
import { useAssetSummaries, useCatalog } from '../catalog/catalog-context';

export interface PageImage {
  readonly canvas: OffscreenCanvas;
  readonly pixels: PagePixels;
}
/** A page's image, or why there is none (yet). */
export type PageImageState = PageImage | 'loading' | 'missing';

/** Reads a texture asset's picture (null: it has none a browser can draw). */
export type ReadPicture = (assetId: string) => Promise<ImageBitmap | null>;

function canvasOf(picture: ImageBitmap, width: number, height: number): { canvas: OffscreenCanvas; image: ImageData } {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(picture, 0, 0, width, height);
  return { canvas, image: ctx.getImageData(0, 0, width, height) };
}

/** Each pixel in the colour of the palette's first row that its red names. */
function inPalette({ canvas, image }: ReturnType<typeof canvasOf>, palette: ImageBitmap): void {
  const row = canvasOf(palette, palette.width, palette.height).image.data;
  const { data } = image;
  for (let i = 0; i < data.length; i += 4) {
    const c = Math.min(data[i]!, palette.width - 1) * 4;
    for (let k = 0; k < 3; k++) data[i + k] = row[c + k]!;
    data[i + 3] = (data[i + 3]! * row[c + 3]!) / 255;
  }
  canvas.getContext('2d')!.putImageData(image, 0, 0);
}

async function readPage(page: SpritePage, palette: string | undefined, read: ReadPicture): Promise<PageImageState> {
  const [picture, colours] = await Promise.all([read(page.color), palette === undefined ? null : read(palette)]);
  if (picture === null) return 'missing';
  const drawn = canvasOf(picture, page.size[0], page.size[1]);
  if (colours !== null) inPalette(drawn, colours);
  picture.close();
  colours?.close();
  return { canvas: drawn.canvas, pixels: drawn.image };
}

/** The pictures of some of a sheet's pages, by the page's place: read again when an image is another version. */
export function usePageImages(sheet: SpriteSheet | undefined, places: readonly number[], read: ReadPicture): ReadonlyMap<number, PageImageState> {
  const { catalog } = useCatalog();
  const pages = places.flatMap((i) => (sheet?.pages[i] === undefined ? [] : [{ i, page: sheet.pages[i]! }]));
  const palette = sheet?.palette;
  const ids = [...pages.map((p) => p.page.color), ...(palette === undefined ? [] : [palette])];
  // Which version an image is: '' while that is not known yet, 0 for one the project does not have.
  const versions = useAssetSummaries(ids).map((a, n) => a?.currentVersion ?? (catalog?.assetAbsent(ids[n]!) === true ? 0 : ''));
  /** What each picture is made from, by the page's place. */
  const keys = pages.map(({ i, page }, n) => {
    const of = [versions[n], ...(palette === undefined ? [] : [versions[pages.length]])];
    return { i, page, known: !of.includes(''), key: [page.color, ...page.size, palette, ...of].join('|') };
  });
  const [images, setImages] = useState<ReadonlyMap<string, PageImageState>>(new Map());
  const reader = useRef(read);
  reader.current = read;
  const wanted = keys.map((k) => k.key).join('\n');
  useEffect(() => {
    let live = true;
    // Those no longer shown go: a page's pixels are megabytes.
    setImages((had) => new Map(keys.map(({ key }) => [key, had.get(key) ?? 'loading'] as const)));
    for (const { key, page, known } of keys) {
      if (!known || (images.get(key) ?? 'loading') !== 'loading') continue;
      void readPage(page, palette, reader.current)
        .catch((): PageImageState => 'missing')
        .then((state) => {
          if (live) setImages((had) => (had.has(key) ? new Map(had).set(key, state) : had));
        });
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the pages are rebuilt each draw; `wanted` names them and the versions of their images
  }, [wanted]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
  return useMemo(() => new Map(keys.map(({ i, key }) => [i, images.get(key) ?? 'loading'] as const)), [images, wanted]);
}
