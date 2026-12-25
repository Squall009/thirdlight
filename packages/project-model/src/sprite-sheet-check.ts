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
 *   frame's edge mixes the two frames it covers;
 * - an object shows an animation or a frame its sheet does not have, by its
 *   own settings, by a state of its animator or by a key of a timeline that is
 *   made for it (`spriteUseProblems`): one line a name, however many objects
 *   ask for it.
 */
import { animatorStates, type AnimatorController } from './animator';
import type { AssetRecordV3 } from './types-v3';
import { sceneObjectsAssembled } from './prefab-assembly';
import type { SpriteComponent } from './sprite';
import { SPRITE_PAGE_MAPS, spriteFrame, type SpriteFrameRow, type SpriteSheet } from './sprite-sheet';
import type { TimelineAsset } from './timelines';

export const SPRITE_TEXTURE_MISSING = 'sprite_texture_missing';
export const SPRITE_PAGE_CHANGED = 'sprite_page_changed';
export const SPRITE_MAP_SIZE = 'sprite_map_size';
export const SPRITE_FRAMES_CLOSE = 'sprite_frames_close';
export const SPRITE_PICTURE_MISSING = 'sprite_picture_missing';

/** The edge of a compressed texture's block, pixels: what two frames on one need between them. */
export const COMPRESSED_BLOCK_PX = 4;

export interface SpriteSheetProblem {
  readonly code: typeof SPRITE_TEXTURE_MISSING | typeof SPRITE_PAGE_CHANGED | typeof SPRITE_MAP_SIZE | typeof SPRITE_FRAMES_CLOSE | typeof SPRITE_PICTURE_MISSING;
  readonly sheetId: string;
  readonly line: string;
}

/** What a sheet's check asks of an image. */
export interface SheetImageFacts {
  readonly width: number;
  readonly height: number;
  readonly compressed: boolean;
}

function textureFacts(record: AssetRecordV3 | undefined): SheetImageFacts | null {
  if (record?.kind !== 'texture') return null;
  const m = record.versions.find((v) => v.version === record.currentVersion)?.metrics as { format?: unknown; width?: unknown; height?: unknown; layers?: unknown } | undefined;
  if (typeof m?.width !== 'number' || typeof m.height !== 'number' || m.layers !== undefined) return null;
  return { width: m.width, height: m.height, compressed: m.format === 'ktx2' };
}

/**
 * The frames of one page with less than `gap` pixels between them: how many
 * pairs, the first, and all of those frames. Frames that share pixels are not
 * counted: they show the same part of the page on purpose.
 */
export function closeSpriteFrames(frames: readonly SpriteFrameRow[], page: number, gap: number): { readonly pairs: number; readonly first: readonly [string, string, number] | null; readonly ids: ReadonlySet<string> } {
  const list = frames.filter((r) => r[1] === page).map((r) => spriteFrame(r)).sort((a, b) => a.y - b.y || a.x - b.x);
  const ids = new Set<string>();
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
      ids.add(a.id).add(b.id);
    }
  }
  return { pairs, first, ids };
}

const nameOf = (s: SpriteSheet): string => `Sprite sheet "${s.name}" (${s.sheetId})`;

/** An object as a scene or a prefab keeps it. */
interface SpriteHolder {
  readonly id?: string;
  readonly localId?: string;
  readonly name?: string;
  readonly components: { readonly sprite?: SpriteComponent; readonly animator?: { readonly controller: string } };
}

interface SpriteUses {
  readonly spriteSheets?: readonly SpriteSheet[];
  readonly animators?: readonly AnimatorController[];
  readonly timelines?: readonly TimelineAsset[];
  readonly prefabs?: readonly unknown[];
}

/** Something that has objects show pictures, and what it asks their sheets for. */
interface SpriteAsker {
  readonly by: string;
  readonly animations: ReadonlySet<string>;
  readonly frames: ReadonlySet<string>;
}

/** Per object: the timelines whose sprite tracks are bound to it unless a script binds another. */
function timelineAskers(timelines: readonly TimelineAsset[]): Map<string, SpriteAsker[]> {
  const out = new Map<string, SpriteAsker[]>();
  for (const tl of timelines) {
    for (const slot of tl.slots ?? []) {
      const keys = tl.tracks.flatMap((t) => (t.type === 'sprite' && t.target === slot.name ? t.keys : []));
      if (slot.entity === undefined || keys.length === 0) continue;
      const named = (of: 'animation' | 'frame'): ReadonlySet<string> => new Set(keys.flatMap((k) => k[of] ?? []));
      out.set(slot.entity, [...(out.get(slot.entity) ?? []), { by: `the timeline "${tl.name}" with `, animations: named('animation'), frames: named('frame') }]);
    }
  }
  return out;
}

/** What the objects of a project's scenes and prefabs show that their sheets do not have. */
export function spriteUseProblems(content: SpriteUses | null | undefined, scenes: readonly unknown[]): SpriteSheetProblem[] {
  const sheets = new Map((content?.spriteSheets ?? []).map((s) => [s.sheetId, { sheet: s, animations: new Set(s.animations.map((a) => a.name)), frames: new Set(s.frames.map((f) => f[0])) }]));
  if (sheets.size === 0) return [];
  const none: ReadonlySet<string> = new Set();
  const controllers = new Map(
    (content?.animators ?? []).map((c): [string, SpriteAsker] => [c.controllerId, { by: `the animator "${c.name}" of `, animations: new Set(animatorStates(c).flatMap((s) => (s.motion.kind === 'sprite' ? [s.motion.animation] : []))), frames: none }]),
  );
  const timelines = timelineAskers(content?.timelines ?? []);
  /** Per line: its sheet, what it lacks and who shows it, the first object that asks for it, and how many do. */
  const lacks = new Map<string, { readonly sheet: SpriteSheet; readonly what: string; readonly by: string; readonly first: string; count: number }>();
  const note = (e: SpriteHolder, where: string): void => {
    const c = e.components.sprite;
    const known = c === undefined ? undefined : sheets.get(c.sheet);
    if (c === undefined || known === undefined) return;
    const lack = (what: string, by: string): void => {
      const key = JSON.stringify([c.sheet, what, by]);
      const line = lacks.get(key);
      if (line !== undefined) line.count += 1;
      else lacks.set(key, { sheet: known.sheet, what, by, first: `"${e.name ?? e.id ?? e.localId ?? ''}" in ${where}`, count: 1 });
    };
    const animator = e.components.animator === undefined ? undefined : controllers.get(e.components.animator.controller);
    const own: SpriteAsker = { by: '', animations: new Set(c.frame === undefined && c.animation !== undefined ? [c.animation] : []), frames: new Set(c.frame !== undefined ? [c.frame] : []) };
    for (const { by, animations, frames } of [own, ...(animator !== undefined ? [animator] : []), ...(timelines.get(e.id ?? '') ?? [])]) {
      for (const name of animations) if (!known.animations.has(name)) lack(`animation "${name}"`, by);
      for (const name of frames) if (!known.frames.has(name)) lack(`frame "${name}"`, by);
    }
  };
  const prefabs = (content?.prefabs ?? []) as readonly { readonly prefabId: string; readonly displayName?: string; readonly entities: readonly SpriteHolder[] }[];
  for (const sc of scenes as readonly { readonly sceneId: string; readonly entities: readonly SpriteHolder[] }[]) {
    for (const e of sceneObjectsAssembled(sc.entities as never, prefabs as never) as readonly SpriteHolder[]) note(e, `the scene "${sc.sceneId}"`);
  }
  for (const d of prefabs) for (const e of d.entities) note(e, `the prefab "${d.displayName ?? d.prefabId}"`);
  return [...lacks.values()].map(({ sheet, what, by, first, count }) => ({
    code: SPRITE_PICTURE_MISSING,
    sheetId: sheet.sheetId,
    line: `${nameOf(sheet)}: it has no ${what}, which ${by}${first} shows${count > 1 ? ` (and ${count - 1} more object${count > 2 ? 's' : ''})` : ''}: name one the sheet has`,
  }));
}

/** What one sheet's images lack or changed to, each as its Problems line says it after the sheet's name (`imageOf` answers null for an id that is no image of the project). */
export function sheetImageProblems(s: SpriteSheet, imageOf: (assetId: string) => SheetImageFacts | null): { readonly code: SpriteSheetProblem['code']; readonly text: string }[] {
  const out: { readonly code: SpriteSheetProblem['code']; readonly text: string }[] = [];
  const add = (code: SpriteSheetProblem['code'], text: string): void => void out.push({ code, text });
  const facts = (id: string, what: string): SheetImageFacts | null => {
    const f = imageOf(id);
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
  return out;
}

/** The lines of every sheet, in the sheets' order. */
export function spriteSheetProblems(content: { readonly spriteSheets?: readonly SpriteSheet[]; readonly assets?: readonly AssetRecordV3[] } | null | undefined): SpriteSheetProblem[] {
  const sheets = content?.spriteSheets ?? [];
  if (sheets.length === 0) return [];
  const records = new Map((content?.assets ?? []).map((a) => [a.assetId, a]));
  return sheets.flatMap((s) => sheetImageProblems(s, (id) => textureFacts(records.get(id))).map(({ code, text }) => ({ code, sheetId: s.sheetId, line: `${nameOf(s)}: ${text}` })));
}
