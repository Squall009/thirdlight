/**
 * What the editor says of what a project keeps on disk that nothing uses any
 * more (the backend counts it, `GET …/leftovers`): when it brings it up by
 * itself, the lines of the Clean up dialog, and what a clean-up did.
 *
 * Pure (no DOM, no React).
 */
import type { LeftoverCount, Leftovers, RemovedLeftovers } from '@thirdlight/project-model';

import { formatBytes } from './format-bytes';

/** With less than this the editor does not bring them up by itself. */
const WORTH_ASKING_BYTES = 1_000_000;

/** Undo needs what it can bring back for as long as the project is open: the open after a day lets go of it. */
const FREED_LATER = 'when the server opens this project a day or more from now';

const sum = (...counts: readonly LeftoverCount[]): number => counts.reduce((n, c) => n + c.bytes, 0);

/** What the editor asks once a project is open, while nobody agreed to a clean-up of it (null: nothing worth a question). */
export function leftoversOffer(l: Leftovers): string | null {
  const bytes = sum(l.stored, l.converted, l.pictures);
  return l.agreedAt !== null || bytes < WORTH_ASKING_BYTES ? null : `This project keeps ${formatBytes(bytes)} that nothing uses any more.`;
}

const count = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

export interface LeftoverRow {
  readonly key: 'stored' | 'converted' | 'pictures';
  readonly label: string;
  readonly files: string;
  readonly size: string;
}

/** A line for each kind there is something of. */
export function leftoverRows(l: Leftovers): LeftoverRow[] {
  const row = (key: LeftoverRow['key'], label: string, c: LeftoverCount): LeftoverRow[] => (c.files === 0 ? [] : [{ key, label, files: count(c.files, 'file'), size: formatBytes(c.bytes) }]);
  return [
    ...row('stored', 'Copies from earlier edits: painting, scattered objects, roads, scripts', l.stored),
    ...row('converted', 'Converted copies of pictures and models that have changed since', l.converted),
    ...row('pictures', 'Pictures that earlier updates of a model left in the project', l.pictures),
  ];
}

/** What deleting them means (null: there is nothing, and nobody agreed to anything). */
export function leftoversNote(l: Leftovers): string | null {
  const rows = leftoverRows(l);
  const said = [
    ...(rows.some((r) => r.key !== 'pictures') ? ['The copies are deleted for good.'] : []),
    ...(rows.some((r) => r.key === 'pictures') ? [`Undo brings the pictures back, so their space is freed later: ${FREED_LATER}.`] : []),
    ...(l.agreedAt !== null ? ['The server deletes old copies by itself each time it opens this project.'] : rows.length > 0 ? ['After this the server deletes old copies by itself each time it opens this project.'] : []),
  ];
  return said.length === 0 ? null : said.join(' ');
}

/** What the button frees, with the pictures or without them. */
export const freedBy = (l: Leftovers, pictures: boolean): number => sum(l.stored, l.converted, ...(pictures ? [l.pictures] : []));

/** What a clean-up did. `pictures`: how many of them were deleted, `kept`: how many something uses after all. */
export function cleanedUp(removed: RemovedLeftovers, pictures: { readonly deleted: number; readonly kept: number } | null): string {
  const said = [`${formatBytes(sum(removed.stored, removed.converted))} freed.`];
  if (pictures !== null && pictures.deleted > 0) said.push(`${count(pictures.deleted, 'picture')} deleted: undo brings ${pictures.deleted === 1 ? 'it' : 'them'} back, so ${pictures.deleted === 1 ? 'its' : 'their'} space is freed later, ${FREED_LATER}.`);
  if (pictures !== null && pictures.kept > 0) said.push(`${count(pictures.kept, 'picture')} stayed: something uses ${pictures.kept === 1 ? 'it' : 'them'} now.`);
  return said.join(' ');
}
