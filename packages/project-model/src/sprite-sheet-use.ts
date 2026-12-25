/**
 * Which sprite sheets a build ships: those an object of its scenes or a
 * prefab shows, and those a script may load by address or label. A sheet only
 * the project window knows stays out, with its images.
 */
import { loadableResourceIds } from './loadable';
import type { SpriteSheet } from './sprite-sheet';

interface SheetUser {
  readonly components?: unknown;
}

/** The sheet an object's sprite shows (null: it has none). */
export function entitySpriteSheet(e: SheetUser): string | null {
  const sheet = (e.components as { sprite?: { sheet?: unknown } } | undefined)?.sprite?.sheet;
  return typeof sheet === 'string' ? sheet : null;
}

/** The shipped sheets, in the list's order. `entities`: every object of the build's scenes; its prefabs' are read from the content. */
export function shippedSpriteSheets(content: unknown, entities: Iterable<SheetUser>): SpriteSheet[] {
  const c = content as { spriteSheets?: readonly SpriteSheet[]; prefabs?: readonly { readonly entities: readonly SheetUser[] }[] } | null;
  const all = c?.spriteSheets ?? [];
  if (all.length === 0) return [];
  const used = loadableResourceIds(content, 'spritesheet');
  const note = (e: SheetUser): void => {
    const sheet = entitySpriteSheet(e);
    if (sheet !== null) used.add(sheet);
  };
  for (const e of entities) note(e);
  for (const d of c?.prefabs ?? []) for (const e of d.entities) note(e);
  return all.filter((s) => used.has(s.sheetId));
}
