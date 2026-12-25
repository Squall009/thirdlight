/**
 * The sheet editor's column: what is chosen (one frame's place, size and
 * pivot, or what several can be told at once), the page's images, and the
 * sheet's own settings. Every field is one command.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';
import type { SpriteFrameRow, SpriteSheet } from '@thirdlight/project-model';
import { SPRITE_LIMITS, SPRITE_PAGE_MAPS, spriteFrame } from '@thirdlight/project-model/sprite-sheet-edit';

import { trimmedFrame, untrimmedFrame, type PagePixels } from '../../session/sprite-cut';
import { editPage, placeFrame, removeFrames, renameFrame, withPivot, type SpriteSheetEdit } from '../../session/sprite-sheet-edit';
import { RefPicker, TEXTURE_KINDS } from '../catalog/RefPicker';
import { CommitField, NumberField } from '../CommitField';
import { Section, Toggle } from '../editmode/controls';
import { PairRow, Row, type Pair } from './fields';

export interface SheetFieldsProps {
  readonly sheet: SpriteSheet;
  readonly page: number;
  /** The chosen frames of the page. */
  readonly chosen: readonly SpriteFrameRow[];
  readonly pixels: PagePixels | null;
  /** What Problems says of this sheet. */
  readonly problems: readonly string[];
  readonly onEdit: (edit: SpriteSheetEdit) => void;
  readonly onChoose: (ids: ReadonlySet<string>) => void;
  readonly onRemovePage: () => void;
}

const MAP_LABEL: Readonly<Record<(typeof SPRITE_PAGE_MAPS)[number], { label: string; title: string }>> = {
  normal: { label: 'Normal map', title: 'Which way each pixel of the figure looks: light shapes it' },
  packed: { label: 'Packed map', title: 'Occlusion in red, roughness in green, metalness in blue' },
  emissive: { label: 'Emissive map', title: 'What glows by itself' },
};

const metres = (pixels: number, sheet: SpriteSheet): string => `${(pixels / sheet.pixelsPerMetre).toFixed(2)} m`;

function FrameFields({ sheet, page, chosen, pixels, onEdit, onChoose }: SheetFieldsProps): JSX.Element {
  const [refused, setRefused] = useState<string | null>(null);
  const { size } = sheet.pages[page]!;
  const one = chosen.length === 1 ? chosen[0]! : null;
  const first = spriteFrame(chosen[0]!, sheet.pivot);
  const put = (rows: readonly SpriteFrameRow[]): void => {
    const changed = rows.filter((r, i) => r !== chosen[i]);
    if (changed.length > 0) onEdit({ frames: changed });
  };
  const own = chosen.every((r) => r.length === 12);
  const trimmed = chosen.some((r) => r.length > 6 && (r[6] !== 0 || r[7] !== 0 || r[8] !== r[4] || r[9] !== r[5]));
  return (
    <Section title={one !== null ? 'Frame' : `${chosen.length} frames`}>
      {one !== null && (
        <>
          <Row label="Name">
            <CommitField
              label="frame name"
              value={one[0]}
              onCommit={(t) => {
                const edit = renameFrame(sheet, one[0], t.trim());
                setRefused(edit === null && t.trim() !== one[0] ? `the sheet has a frame called "${t.trim()}"` : null);
                if (edit === null) return;
                onEdit(edit);
                onChoose(new Set([t.trim()]));
              }}
            />
          </Row>
          {refused !== null && (
            <p className="tl-sheet__problem" role="alert">
              {refused}
            </p>
          )}
          <PairRow label="Place" names={['frame x', 'frame y']} min={0} value={[one[2], one[3]]} onCommit={([x, y]) => put([placeFrame(one, { x, y, w: one[4], h: one[5] }, size)])} />
          <PairRow label="Size" names={['frame width', 'frame height']} min={1} value={[one[4], one[5]]} onCommit={([w, h]) => put([placeFrame(one, { x: one[2], y: one[3], w, h }, size)])} />
        </>
      )}
      <Toggle label="Pivot of its own" hint="Where the figure stands: from the middle of the frame's lower edge. Off: the sheet's." on={own} onChange={(on) => put(chosen.map((r) => withPivot(r, on ? [spriteFrame(r, sheet.pivot).pivotX, spriteFrame(r, sheet.pivot).pivotY] : null)))} />
      {own && <PairRow label="Pivot" names={['frame pivot x', 'frame pivot y']} step={0.5} title="Pixels from the middle of the frame's lower edge, to the right and up" value={[first.pivotX, first.pivotY]} onCommit={(v) => put(chosen.map((r) => withPivot(r, v)))} />}
      <p className="tl-hint">
        {metres(first.fullW, sheet)} wide and {metres(first.fullH, sheet)} high in the game.
      </p>
      <div className="tl-sheet__row">
        <button type="button" className="tl-btn tl-btn--small" disabled={pixels === null} title="Take the clear room round the picture out of the frame: less is drawn, and the figure stands where it stood" onClick={() => pixels !== null && put(chosen.map((r) => trimmedFrame(r, pixels)))}>
          Trim
        </button>
        <button type="button" className="tl-btn tl-btn--small" disabled={!trimmed} title="Give the frame its clear room back, where the page has it" onClick={() => put(chosen.map((r) => untrimmedFrame(r, size)))}>
          Untrim
        </button>
        <button
          type="button"
          className="tl-btn tl-btn--small"
          title="Delete these frames; a step that shows one goes with it"
          onClick={() => {
            onEdit(removeFrames(sheet, chosen.map((r) => r[0])));
            onChoose(new Set());
          }}
        >
          Delete
        </button>
      </div>
    </Section>
  );
}

export function SheetFields(p: SheetFieldsProps): JSX.Element {
  const { sheet, page, onEdit } = p;
  const at = sheet.pages[page];
  const pivot: Pair = sheet.pivot ?? [0, 0];
  const { min, max } = SPRITE_LIMITS.pixelsPerMetre;
  return (
    <>
      {p.chosen.length > 0 && <FrameFields {...p} key={p.chosen.length === 1 ? p.chosen[0]![0] : ''} />}
      <Section title="Sheet">
        <Row label="Pixels a metre" title="How many of the page's pixels make a metre of the game: a figure of 48 pixels at 32 is a metre and a half high">
          <NumberField label="pixels per metre" type="number" min={min} max={max} outOfRange="clamp" value={sheet.pixelsPerMetre} onCommit={(pixelsPerMetre) => onEdit({ pixelsPerMetre })} />
        </Row>
        <PairRow label="Pivot" names={['sheet pivot x', 'sheet pivot y']} step={0.5} title="Where the figures stand: pixels from the middle of a frame's lower edge, to the right and up. Drag the mark at a chosen frame's feet to set it." value={pivot} onCommit={(v) => onEdit({ pivot: v[0] === 0 && v[1] === 0 ? null : [v[0], v[1]] })} />
        <Row label="Palette" title="An image whose rows are colour sets: the page's red then names a colour, and each sprite picks its row">
          <RefPicker aria="sheet palette" kinds={TEXTURE_KINDS} value={sheet.palette ?? ''} none="— none —" onPick={(id) => onEdit({ palette: id === '' ? null : id })} />
        </Row>
      </Section>
      {at !== undefined && (
        <Section title={sheet.pages.length > 1 ? `Page ${page + 1}` : 'Page'} aside={`${at.size[0]} × ${at.size[1]}`}>
          <Row label="Image">
            <RefPicker aria="page image" kinds={TEXTURE_KINDS} value={at.color} none={null} onPick={(color) => onEdit(editPage(sheet, page, { color }))} />
          </Row>
          {SPRITE_PAGE_MAPS.map((map) => (
            <Row key={map} label={MAP_LABEL[map].label} title={MAP_LABEL[map].title}>
              <RefPicker aria={`page ${map} map`} kinds={TEXTURE_KINDS} value={at[map] ?? ''} none="— none —" onPick={(id) => onEdit(editPage(sheet, page, { [map]: id === '' ? null : id }))} />
            </Row>
          ))}
          {sheet.pages.length > 1 && (
            <div className="tl-sheet__row">
              <button type="button" className="tl-btn tl-btn--small" title="Take this page out of the sheet, with its frames and the steps that show them" onClick={p.onRemovePage}>
                Remove page
              </button>
            </div>
          )}
        </Section>
      )}
      {p.problems.length > 0 && (
        <Section title="Problems" aside={String(p.problems.length)}>
          {p.problems.map((line) => (
            <p key={line} className="tl-sheet__problem">
              {line}
            </p>
          ))}
        </Section>
      )}
    </>
  );
}
