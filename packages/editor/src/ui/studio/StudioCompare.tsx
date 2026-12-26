/**
 * An asset as it is in the project beside what Studio makes of it now, on one
 * floor and at one scale: drag to turn both, the wheel comes closer. Each has
 * its name at its foot; their sizes stand below. Another asset or file is
 * another one of these (a canvas is not drawn on again once its renderer is
 * let go of).
 *
 * Browser-only (React).
 */
import { useEffect, useRef, useState, type JSX, type RefObject } from 'react';

import type { ModelFiles } from '../../viewport/model-files';
import { PreviewRenderer } from '../../viewport/preview-renderer';
import { ModelSubject } from '../../viewport/preview-subjects';
import { sideBySide } from '../../viewport/side-by-side';

const NAMES = ['now', 'new'] as const;

const metres = (size: readonly number[]): string => `${size.map((n) => n.toFixed(2)).join(' × ')} m`;

export function StudioCompare(p: { assetId: string; digest: string; files: RefObject<ModelFiles | null>; read: (digest: string) => Promise<Uint8Array> }): JSX.Element {
  const { assetId, digest, files, read } = p;
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const labels = useRef<(HTMLSpanElement | null)[]>([]);
  const [shown, setShown] = useState<{ sizes: readonly string[] } | { why: string } | null>(null);
  useEffect(() => {
    const models = files.current;
    if (canvas.current === null || models === null) return;
    setShown(null);
    // Both draw with the textures in or beside their own files.
    const stage = new PreviewRenderer(canvas.current, { loadTexture: () => Promise.resolve(null) });
    stage.show(
      new ModelSubject(
        `compare:${assetId}`,
        async (parent) => {
          const both = await Promise.all([models.shown(assetId), read(digest).then((bytes) => models.shown(assetId, { digest, bytes }))]);
          const made = both.filter((m) => typeof m !== 'string');
          const why = both.find((m) => typeof m === 'string');
          if (why !== undefined) {
            for (const m of made) m.dispose();
            return why;
          }
          const row = sideBySide(parent, made);
          setShown({ sizes: row.standing.map((s) => metres(s.size)) });
          return {
            ...row,
            toDraw: ({ camera }) =>
              row.standing.forEach(({ foot }, i) => {
                const label = labels.current[i];
                if (label === null || label === undefined) return;
                const at = foot.clone().project(camera);
                label.style.left = `${(50 + at.x * 50).toFixed(1)}%`;
                label.style.top = `${(50 - at.y * 50).toFixed(1)}%`;
              }),
          };
        },
        (r) => typeof r === 'string' && setShown({ why: r }),
      ),
    );
    return () => stage.dispose();
  }, [assetId, digest, files, read]);
  return (
    <div className="tl-studio-compare" data-testid="studio-compare">
      <div className="tl-studio-compare__view">
        <canvas ref={canvas} aria-label="as it is now beside the new one" />
        {shown === null && <span className="tl-studio-compare__note">Reading both…</span>}
        {shown !== null && 'why' in shown && <span className="tl-studio-compare__note">They could not be shown: {shown.why}</span>}
        {shown !== null && 'sizes' in shown && NAMES.map((name, i) => (
          <span key={name} className="tl-studio-compare__name" ref={(el) => void (labels.current[i] = el)}>
            {name}
          </span>
        ))}
      </div>
      {shown !== null && 'sizes' in shown && (
        <div className="tl-studio-compare__sizes" title="Width × height × depth">
          {NAMES.map((name, i) => (
            <span key={name}>
              {name} {shown.sizes[i]}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
