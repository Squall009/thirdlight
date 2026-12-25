/**
 * Cutting a page into frames: by an even grid, or by the picture itself
 * (every part that stands apart is a frame). The page shows the frames as
 * they would be while the numbers change; "Cut" makes them, one command. A
 * page cut before is cut anew: frames that keep their name keep their place in
 * the animations.
 *
 * Browser-only (React).
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import type { SpriteFrameRow, SpriteSheet } from '@thirdlight/project-model';
import { spriteGridFrames, type SpriteGrid } from '@thirdlight/project-model/sprite-sheet-edit';

import { guessCell, isClear, islandsOf, trimmedFrame } from '../../session/sprite-cut';
import { framesFrom, pixelsForHeight, recut, type SpriteSheetEdit } from '../../session/sprite-sheet-edit';
import { CommitField, NumberField } from '../CommitField';
import { Section, Segmented, Toggle } from '../editmode/controls';
import { PairRow, Row, type Pair } from './fields';
import type { PageImageState } from './page-image';

export interface SheetCutProps {
  readonly sheet: SpriteSheet;
  readonly page: number;
  readonly image: PageImageState;
  /** The frames the numbers make now (null: the panel is closed). */
  readonly onProposed: (frames: readonly SpriteFrameRow[] | null) => void;
  readonly onCut: (edit: SpriteSheetEdit) => void;
  readonly onClose: () => void;
}

type Way = 'grid' | 'picture';

/** How many cells fit along an edge. */
const fits = (all: number, margin: number, cell: number, spacing: number): number => Math.max(1, Math.floor((all - margin + spacing) / (cell + spacing)));

export function SheetCut(p: SheetCutProps): JSX.Element {
  const { size } = p.sheet.pages[p.page]!;
  const pixels = typeof p.image === 'string' ? null : p.image.pixels;
  const [way, setWay] = useState<Way>('grid');
  const [cell, setCell] = useState<Pair>(size);
  const [margin, setMargin] = useState<Pair>([0, 0]);
  const [spacing, setSpacing] = useState<Pair>([0, 0]);
  const [skipClear, setSkipClear] = useState(true);
  const [gap, setGap] = useState(2);
  const [least, setLeast] = useState(4);
  const [trim, setTrim] = useState(false);
  const [name, setName] = useState(`p${p.page}`);
  const [high, setHigh] = useState(2);
  // The numbers start as the picture suggests them.
  useEffect(() => {
    if (pixels !== null) setCell(guessCell(islandsOf(pixels), size));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each picture; the size is the page's
  }, [pixels]);
  const count: Pair = [fits(size[0], margin[0], cell[0], spacing[0]), fits(size[1], margin[1], cell[1], spacing[1])];
  /** Cells as large as that many of them leave room for. */
  const setCount = (n: Pair): void => setCell([0, 1].map((i) => Math.max(1, Math.floor((size[i]! - margin[i]! + spacing[i]!) / Math.max(1, n[i]!) - spacing[i]!))) as unknown as Pair);

  const grid = useMemo<SpriteGrid>(() => ({ page: p.page, cell: [...cell], margin: [...margin], spacing: [...spacing], name }), [p.page, cell, margin, spacing, name]);
  const made = useMemo<{ frames: readonly SpriteFrameRow[]; problem: string | null; whole: boolean }>(() => {
    const errors: { message: string }[] = [];
    const cells = way === 'grid' ? spriteGridFrames(grid, p.sheet.pages, '', errors as never) : pixels === null ? [] : framesFrom(islandsOf(pixels, { gap, least }), p.page, name);
    const kept = way === 'grid' && skipClear && pixels !== null ? cells.filter((f) => !isClear(pixels, { x: f[2], y: f[3], w: f[4], h: f[5] })) : cells;
    const frames = trim && pixels !== null ? kept.map((f) => trimmedFrame(f, pixels)) : kept;
    return { frames, problem: errors[0]?.message ?? null, whole: way === 'grid' && !trim && kept.length === cells.length };
  }, [way, grid, p.sheet.pages, p.page, pixels, gap, least, name, skipClear, trim]);
  const { onProposed } = p;
  useEffect(() => onProposed(made.frames), [onProposed, made]);
  useEffect(() => () => onProposed(null), [onProposed]);

  const had = p.sheet.frames.filter((f) => f[1] === p.page).length;
  // The first frames of a sheet say how large its pixels are.
  const first = p.sheet.frames.length === 0;
  const cut = (): void => {
    const edit = { ...recut(p.sheet, p.page, made.frames), ...(first ? { pixelsPerMetre: pixelsForHeight(made.frames, high) } : {}) };
    // An even grid is said in a line: the frames are cut where the sheet is kept.
    if (!made.whole) return p.onCut(edit);
    const { frames: _said, ...rest } = edit;
    p.onCut({ ...rest, grid });
  };
  return (
    <Section title={`Cut page ${p.page + 1}`}>
      <Segmented
        aria="how to cut"
        value={way}
        onChange={setWay}
        options={[
          { id: 'grid', label: 'Even cells', hint: 'Every frame has the same size, in rows and columns' },
          { id: 'picture', label: 'By the picture', hint: 'Every part of the picture that stands apart is a frame' },
        ]}
      />
      {way === 'grid' ? (
        <>
          <PairRow label="Columns, rows" names={['columns', 'rows']} min={1} value={count} onCommit={setCount} />
          <PairRow label="Cell" names={['cell width', 'cell height']} min={1} title="A cell's width and height in pixels" value={cell} onCommit={setCell} />
          <PairRow label="Margin" names={['margin left', 'margin top']} min={0} title="Pixels before the first cell" value={margin} onCommit={setMargin} />
          <PairRow label="Spacing" names={['spacing across', 'spacing down']} min={0} title="Pixels between two cells" value={spacing} onCommit={setSpacing} />
          <Toggle label="Leave out empty cells" on={skipClear} onChange={setSkipClear} />
        </>
      ) : (
        <>
          <Row label="Join within" title="Parts with fewer clear pixels than this between them are one frame: a spark beside its sword">
            <NumberField label="join parts within" type="number" step={1} min={0} value={gap} onCommit={(v) => setGap(Math.round(v))} />
          </Row>
          <Row label="Specks under" title="Parts with fewer pixels than this are left out">
            <NumberField label="leave out specks under" type="number" step={1} min={1} value={least} onCommit={(v) => setLeast(Math.round(v))} />
          </Row>
        </>
      )}
      <Toggle label="Trim the clear room" hint="Less clear room is drawn. A figure stands where it stood." on={trim} onChange={setTrim} />
      {first && (
        <Row label="Figure height" title="How high the tallest frame is in the game, its clear room counted. It sets the sheet's pixels a metre.">
          <NumberField label="figure height" type="number" step={0.1} min={0.01} value={high} onCommit={(v) => v > 0 && setHigh(v)} />
          <span className="tl-hint">m</span>
        </Row>
      )}
      <Row label="Names" title="A frame is called by this, its row and its column">
        <CommitField label="frame names start with" value={name} onCommit={(t) => setName(t.trim() === '' ? `p${p.page}` : t.trim())} />
      </Row>
      {made.problem !== null && (
        <p className="tl-sheet__problem" role="alert">
          {made.problem}
        </p>
      )}
      {had > 0 && <p className="tl-hint">The page&apos;s {had === 1 ? 'frame goes' : `${had} frames go`}. Animations keep the frames whose names stay.</p>}
      <div className="tl-sheet__row">
        <button type="button" className="tl-btn tl-btn--primary" disabled={made.frames.length === 0} onClick={cut}>
          Cut {made.frames.length} {made.frames.length === 1 ? 'frame' : 'frames'}
        </button>
        <button type="button" className="tl-btn" onClick={p.onClose}>
          Cancel
        </button>
      </div>
    </Section>
  );
}
