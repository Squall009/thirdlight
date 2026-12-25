/**
 * A small picture of one frame, drawn from its page without smoothing. The
 * frames of one animation are drawn at one scale and stand on one ground, as
 * they do in the game.
 *
 * Browser-only (React, a canvas).
 */
import { useLayoutEffect, useRef, type JSX } from 'react';
import type { SpriteFrameRow } from '@thirdlight/project-model';
import { spriteFrame } from '@thirdlight/project-model/sprite-sheet-edit';

import type { PageImageState } from './page-image';

export interface FrameThumbProps {
  readonly row: SpriteFrameRow | undefined;
  readonly image: PageImageState | undefined;
  /** The largest width and height among the frames shown beside it, pixels. */
  readonly room: readonly [number, number];
  readonly mirrored?: boolean;
}

/** A thumbnail's edge, CSS pixels. */
export const THUMB = 48;

export function FrameThumb({ row, image, room, mirrored }: FrameThumbProps): JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const [w, h] = room;
  useLayoutEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext('2d');
    if (canvas === null || ctx === null || ctx === undefined) return;
    const edge = Math.round(THUMB * (window.devicePixelRatio || 1));
    [canvas.width, canvas.height] = [edge, edge];
    if (row === undefined || image === undefined || typeof image === 'string') return;
    const f = spriteFrame(row);
    const fit = Math.min(edge / Math.max(1, w), edge / Math.max(1, h));
    // Whole pixels of the page where that leaves the picture nearly as large.
    const scale = Math.floor(fit) > 0.7 * fit ? Math.floor(fit) : fit;
    ctx.imageSmoothingEnabled = scale < 1;
    if (mirrored === true) {
      ctx.translate(edge, 0);
      ctx.scale(-1, 1);
    }
    const left = Math.round((edge - f.fullW * scale) / 2);
    const top = Math.round(edge - f.fullH * scale);
    ctx.drawImage(image.canvas, f.x, f.y, f.w, f.h, left + f.trimX * scale, top + f.trimY * scale, f.w * scale, f.h * scale);
  }, [row, image, w, h, mirrored]);
  return <canvas ref={ref} className="tl-sheet-thumb" aria-hidden="true" />;
}
