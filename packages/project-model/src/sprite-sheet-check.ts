/**
 * What a project's sprite sheets name against what the project has: lines for
 * its Problems. A sheet keeps working on what is right about it, so none of
 * this refuses an edit or an open: an image can be missing for a day while it
 * is painted anew.
 *
 * - a page, a map or the palette names a texture that is not in the project;
 * - a page's image was changed to another shape, so its frames show other
 *   parts of it than they were cut for (the same picture at another size is
 *   fine: frames are fractions of the page);
 * - a map has another size than its colour image, so its texels do not fall
 *   on the picture's;
 * - a compressed image holds frames too close together. The engine reads no
 *   pixel outside a frame, so an uncompressed sheet needs no room between
 *   its frames; compression works on blocks of 4 × 4 pixels, and a block on a
 *   frame's edge mixes the two frames it covers.
 */
import type { AssetRecordV3 } from './types-v3';
import { SPRITE_PAGE_MAPS, spriteFrame, type SpriteFrameRow, type SpriteSheet } from './sprite-sheet';

export const SPRITE_TEXTURE_MISSING = 'sprite_texture_missing';
export const SPRITE_PAGE_CHANGED = 'sprite_page_changed';
export const SPRITE_MAP_SIZE = 'sprite_map_size';
export const SPRITE_FRAMES_CLOSE = 'sprite_frames_close';

/** The edge of a compressed texture's block, pixels: what two frames on one need between them. */
export const COMPRESSED_BLOCK_PX = 4;

export interface SpriteSheetProblem {
  readonly code: typeof SPRITE_TEXTURE_MISSING | typeof SPRITE_PAGE_CHANGED | typeof SPRITE_MAP_SIZE | typeof SPRITE_FRAMES_CLOSE;
  readonly sheetId: string;
  readonly line: string;
}

interface TextureFacts {
  readonly width: number;
  readonly height: number;
  readonly compressed: boolean;
}

function textureFacts(record: AssetRecordV3 | undefined): TextureFacts | null {
  if (record?.kind !== 'texture') return null;
  const m = record.versions.find((v) => v.version === record.currentVersion)?.metrics as { format?: unknown; width?: unknown; height?: unknown; layers?: unknown } | undefined;
  if (typeof m?.width !== 'number' || typeof m.height !== 'number' || m.layers !== undefined) return null;
  return { width: m.width, height: m.height, compressed: m.format === 'ktx2' };
}

/**
 * The frames of one page with less than `gap` pixels between them: how many
 * pairs, and the first. Frames that share pixels are not counted: they show
 * the same part of the page on purpose.
 */
export function closeSpriteFrames(frames: readonly SpriteFrameRow[], page: number, gap: number): { readonly pairs: number; readonly first: readonly [string, string, number] | null } {
  const list = frames.filter((r) => r[1] === page).map((r) => spriteFrame(r)).sort((a, b) => a.y - b.y || a.x - b.x);
  let pairs = 0;
  let first: readonly [string, string, number] | null = null;
  for (let i = 0; i < list.length; i++) {
    const a = list[i]!;
    // Sorted by their top edge: past the last row that can be near, nothing further down is.
    for (let j = i + 1; j < list.length && list[j]!.y < a.y + a.h + gap; j++) {
      const b = list[j]!;
      const across = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
      const apart = Math.max(across, b.y - (a.y + a.h));
      if (apart < 0 || apart >= gap) continue;
      pairs++;
      first ??= [a.id, b.id, apart];
    }
  }
  return { pairs, first };
}

/** The lines of every sheet, in the sheets' order. */
export function spriteSheetProblems(content: { readonly spriteSheets?: readonly SpriteSheet[]; readonly assets?: readonly AssetRecordV3[] } | null | undefined): SpriteSheetProblem[] {
  const sheets = content?.spriteSheets ?? [];
  if (sheets.length === 0) return [];
  const records = new Map((content?.assets ?? []).map((a) => [a.assetId, a]));
  const out: SpriteSheetProblem[] = [];
  for (const s of sheets) {
    const named = `Sprite sheet "${s.name}" (${s.sheetId})`;
    const add = (code: SpriteSheetProblem['code'], text: string): void => void out.push({ code, sheetId: s.sheetId, line: `${named}: ${text}` });
    const facts = (id: string, what: string): TextureFacts | null => {
      const f = textureFacts(records.get(id));
      if (f === null) add(SPRITE_TEXTURE_MISSING, `${what} "${id}" is not an image of the project: import it again or name another`);
      return f;
    };
    s.pages.forEach((p, i) => {
      const color = facts(p.color, `the image of page ${i},`);
      const [w, h] = p.size;
      if (color !== null) {
        if (color.width * h !== color.height * w) add(SPRITE_PAGE_CHANGED, `page ${i} was cut at ${w} × ${h} pixels and its image "${p.color}" is now ${color.width} × ${color.height}: its frames show other parts of it. Cut the page again`);
        if (color.compressed) {
          const close = closeSpriteFrames(s.frames, i, COMPRESSED_BLOCK_PX);
          if (close.first !== null) {
            const [a, b, apart] = close.first;
            add(SPRITE_FRAMES_CLOSE, `the image "${p.color}" is compressed and frames "${a}" and "${b}" are ${apart} pixels apart${close.pairs > 1 ? ` (${close.pairs} such pairs)` : ''}: each shows at the other's edge. Leave ${COMPRESSED_BLOCK_PX}, or import it uncompressed`);
          }
        }
      }
      for (const k of SPRITE_PAGE_MAPS) {
        const id = p[k];
        if (id === undefined) continue;
        const map = facts(id, `the ${k} map of page ${i},`);
        if (map !== null && color !== null && (map.width !== color.width || map.height !== color.height)) add(SPRITE_MAP_SIZE, `the ${k} map of page ${i} is ${map.width} × ${map.height} pixels, its image ${color.width} × ${color.height}: make them the same size`);
      }
    });
    if (s.palette !== undefined) facts(s.palette, 'the palette');
  }
  return out;
}
