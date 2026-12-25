/**
 * The "Sprite sheet: <name>" tab: a page of the sheet with its frames, the
 * column of fields beside it and the animations below, with the preview pane
 * playing the animation as the game does.
 *
 * What is chosen (frames, steps, a side) is this view's own. Everything else
 * is the sheet: one `editSpriteSheet` for each gesture, so each has its undo,
 * and the tab shows whatever anyone else changes.
 *
 * Browser-only (React).
 */
import { useCallback, useMemo, useState, type JSX } from 'react';
import type { SpriteDirection, SpriteFrameRow, SpriteSheet } from '@thirdlight/project-model';
import { closeSpriteFrames, COMPRESSED_BLOCK_PX, sheetImageProblems, type SheetImageFacts } from '@thirdlight/project-model/sprite-sheet-check';
import { spriteDirectionFrames, spriteSheetTextures } from '@thirdlight/project-model/sprite-sheet-edit';

import { addFrame, addPage, directionsOf, insertSteps, removeFrames, removePage, setAnimation, type SpriteSheetEdit } from '../../session/sprite-sheet-edit';
import { useAssetSummaries, useCatalog, useSpriteSheet } from '../catalog/catalog-context';
import { RefPicker, TEXTURE_KINDS } from '../catalog/RefPicker';
import { EditorToolbar, EmptyState, ToolButton, ToolbarSeparator } from '../chrome/EditorChrome';
import { Segmented } from '../editmode/controls';
import { usePreview } from '../preview/preview-request';
import { usePageImages, type ReadPicture } from './page-image';
import { SheetAnimations } from './SheetAnimations';
import { SheetCut } from './SheetCut';
import { SheetFields } from './SheetFields';
import { SheetPage } from './SheetPage';

export interface SpriteSheetDocumentProps {
  sheetId: string;
  readPicture: ReadPicture;
  /** One `editSpriteSheet`; the refusal's words, or null. */
  onEdit: (sheetId: string, edit: SpriteSheetEdit) => Promise<string | null>;
}

const NONE: ReadonlySet<never> = new Set();
const NO_FRAMES: readonly SpriteFrameRow[] = [];

/** What Problems says of the sheet, and which frames of the page are too close for its compressed image. */
function useSheetProblems(sheet: SpriteSheet, page: number): { readonly lines: readonly string[]; readonly close: ReadonlySet<string> } {
  const { catalog } = useCatalog();
  const ids = spriteSheetTextures(sheet);
  const images = useAssetSummaries(ids);
  // One that is still being read is not missing.
  const read = images.every((a, i) => a !== undefined || catalog?.assetAbsent(ids[i]!) === true);
  const key = images.map((a) => a?.currentVersion ?? '').join('|');
  return useMemo(() => {
    if (!read) return { lines: [], close: NONE };
    const imageOf = (id: string): SheetImageFacts | null => {
      const image = images[ids.indexOf(id)]?.image;
      return image === undefined || image.layers !== undefined ? null : { width: image.width, height: image.height, compressed: image.format === 'ktx2' };
    };
    const at = sheet.pages[page];
    return {
      lines: sheetImageProblems(sheet, imageOf).map((p) => p.text),
      close: at !== undefined && imageOf(at.color)?.compressed === true ? closeSpriteFrames(sheet.frames, page, COMPRESSED_BLOCK_PX).ids : NONE,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the summaries are looked up anew each draw; `key` names their versions
  }, [sheet, page, read, key]);
}

export function SpriteSheetDocument(p: SpriteSheetDocumentProps): JSX.Element {
  const sheet = useSpriteSheet(p.sheetId);
  if (sheet === undefined) return <p className="tl-hint">The sprite sheet &quot;{p.sheetId}&quot; is not in this project (it may still be loading).</p>;
  return <SheetEditor {...p} sheet={sheet} />;
}

function SheetEditor({ sheet, sheetId, readPicture, onEdit }: SpriteSheetDocumentProps & { readonly sheet: SpriteSheet }): JSX.Element {
  const [shownPage, setPage] = useState(0);
  const page = Math.min(shownPage, Math.max(0, sheet.pages.length - 1));
  const [picked, setFrames] = useState<ReadonlySet<string>>(NONE);
  const [named, setNamed] = useState<string | null>(null);
  const [pickedSide, setSide] = useState<SpriteDirection>('front');
  const [pickedSteps, setSteps] = useState<ReadonlySet<number>>(NONE);
  const [hold, setHold] = useState<{ readonly at: number } | null>(null);
  const [playing, setPlaying] = useState<number | null>(null);
  const [cutting, setCutting] = useState(() => sheet.frames.length === 0);
  const [drawing, setDrawing] = useState(false);
  const [proposed, setProposed] = useState<readonly SpriteFrameRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // What was chosen may be gone: undone, or taken out by somebody else.
  const onPage = useMemo(() => sheet.frames.filter((f) => f[1] === page), [sheet.frames, page]);
  const chosen = useMemo(() => onPage.filter((f) => picked.has(f[0])), [onPage, picked]);
  const frames = useMemo(() => new Set(chosen.map((f) => f[0])), [chosen]);
  const animation = sheet.animations.find((a) => a.name === named) ?? sheet.animations[0] ?? null;
  const sides = animation === null ? [] : directionsOf(animation);
  const side = sides.includes(pickedSide) ? pickedSide : (sides[0] ?? 'front');
  const steps = useMemo(() => new Set([...pickedSteps].filter((i) => i < (animation?.steps.length ?? 0))), [pickedSteps, animation]);

  // The pages with a frame of the animation are read too, for its strip.
  const pages = useMemo(() => {
    const shown = new Set(animation === null ? [] : sides.flatMap((d) => spriteDirectionFrames(animation, d)?.frames ?? []));
    return [...new Set([page, ...sheet.frames.filter((f) => shown.has(f[0])).map((f) => f[1])])].sort((a, b) => a - b);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sides` are the animation's
  }, [sheet.frames, animation, page]);
  const images = usePageImages(sheet, pages, readPicture);
  const image = images.get(page) ?? 'loading';
  const problems = useSheetProblems(sheet, page);

  const single = chosen.length === 1 ? chosen[0]![0] : null;
  usePreview(
    useMemo(
      () => (sheet.frames.length === 0 ? null : { kind: 'sprite' as const, sheet, animation: animation?.name ?? null, frame: animation === null ? (single ?? sheet.frames[0]![0]) : null, side: null, hold, onStep: setPlaying }),
      [sheet, animation, single, hold],
    ),
  );

  const edit = useCallback(
    async (e: SpriteSheetEdit): Promise<boolean> => {
      if (Object.keys(e).length === 0) return true;
      const refused = await onEdit(sheetId, e);
      setError(refused);
      return refused === null;
    },
    [onEdit, sheetId],
  );
  const send = (e: SpriteSheetEdit): void => void edit(e);
  const shown = animation === null || playing === null ? null : (spriteDirectionFrames(animation, side)?.frames[playing] ?? null);
  const at = sheet.pages[page];
  return (
    <div className="tl-sheet" data-sheet-id={sheet.sheetId}>
      <EditorToolbar label="sprite sheet toolbar">
        <ToolButton action="snap" label="Cut the page" pressed={cutting} disabled={at === undefined} title="Cut this page into frames: in even cells, or by its picture" onClick={() => setCutting((c) => !c)} />
        <ToolButton action="add" label="Draw a frame" pressed={drawing} disabled={at === undefined || cutting} title="Drag over the page to make one frame" onClick={() => setDrawing((d) => !d)} />
        <ToolbarSeparator />
        {sheet.pages.length > 1 && <Segmented small aria="pages" value={page} options={sheet.pages.map((_, i) => ({ id: i, label: `Page ${i + 1}` }))} onChange={(i) => {
          setPage(i);
          setFrames(NONE);
        }} />}
        <RefPicker aria="add a page" kinds={TEXTURE_KINDS} value="" none="+ Page" title="Add an image to the sheet: a page of its own" onPick={(id) => {
          if (id === '') return;
          void edit(addPage(sheet, id)).then((ok) => {
            if (!ok) return;
            setPage(sheet.pages.length);
            setFrames(NONE);
            setCutting(true);
          });
        }} />
      </EditorToolbar>
      {error !== null && (
        <p className="tl-sheet__problem" role="alert">
          {error}
        </p>
      )}
      <div className="tl-sheet__top">
        {at === undefined ? (
          <EmptyState kind="spritesheet" title="No page yet">
            A sheet is cut from images of the project: pick one with <b>+ Page</b>.
          </EmptyState>
        ) : (
          <SheetPage
            key={page}
            size={at.size}
            image={image}
            frames={onPage.length === 0 ? NO_FRAMES : onPage}
            pivot={sheet.pivot}
            chosen={frames}
            marked={problems.close}
            playing={shown}
            proposed={cutting ? proposed : null}
            drawing={drawing}
            onChoose={setFrames}
            onOpen={(id) => {
              if (animation !== null) send(setAnimation(insertSteps(animation, side, steps.size === 0 ? animation.steps.length : Math.max(...steps) + 1, [id])));
            }}
            onPlace={(rows, pivot) => edit(pivot !== undefined ? { pivot: pivot[0] === 0 && pivot[1] === 0 ? null : [pivot[0], pivot[1]] } : { frames: [...rows] })}
            onDraw={(r) => {
              const { edit: made, id } = addFrame(sheet, page, r);
              setDrawing(false);
              void edit(made).then((ok) => ok && setFrames(new Set([id])));
            }}
            onDelete={() => {
              if (chosen.length > 0) send(removeFrames(sheet, [...frames]));
            }}
          />
        )}
        <div className="tl-sheet__column">
          {cutting && at !== undefined ? (
            <SheetCut
              key={page}
              sheet={sheet}
              page={page}
              image={image}
              onProposed={setProposed}
              onClose={() => setCutting(false)}
              onCut={(e) => {
                setFrames(NONE);
                void edit(e).then((ok) => ok && setCutting(false));
              }}
            />
          ) : (
            <SheetFields
              sheet={sheet}
              page={page}
              chosen={chosen}
              pixels={typeof image === 'string' ? null : image.pixels}
              problems={problems.lines}
              onEdit={send}
              onChoose={setFrames}
              onRemovePage={() => {
                send(removePage(sheet, page));
                setPage(0);
                setFrames(NONE);
              }}
            />
          )}
        </div>
      </div>
      <SheetAnimations
        sheet={sheet}
        animation={animation}
        images={images}
        frames={frames}
        side={side}
        steps={steps}
        playing={playing}
        onAnimation={(name) => {
          setNamed(name);
          setSteps(NONE);
          setHold(null);
        }}
        onSide={setSide}
        onSteps={(next) => {
          setSteps(next);
          // One chosen step is looked at.
          if (next.size === 1) setHold({ at: [...next][0]! });
        }}
        onEdit={send}
        onUsed={() => setFrames(NONE)}
      />
    </div>
  );
}
