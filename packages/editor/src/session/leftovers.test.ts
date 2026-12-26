import type { Leftovers } from '@thirdlight/project-model';
import { describe, expect, it } from 'vitest';

import { formatBytes } from './format-bytes';
import { cleanedUp, freedBy, leftoverRows, leftoversNote, leftoversOffer } from './leftovers';

const NONE = { files: 0, bytes: 0 };
const found = (more: Partial<Leftovers> = {}): Leftovers => ({ agreedAt: null, stored: NONE, converted: NONE, pictures: { ...NONE, items: [] }, ...more });

/** When undo lets go of what was deleted. */
const LATER = 'when the server opens this project a day or more from now.';

describe('leftovers in the editor', () => {
  it('are brought up while nobody agreed to a clean-up and they take a megabyte or more', () => {
    const stored = { files: 1_998, bytes: 600_000 };
    const pictures = { files: 1, bytes: 500_000, items: [] };
    expect(leftoversOffer(found({ stored }))).toBeNull();
    expect(leftoversOffer(found({ stored, pictures }))).toBe('This project keeps 1.1 MB that nothing uses any more.');
    expect(leftoversOffer(found({ stored, pictures, agreedAt: '2026-12-26T15:00:00.000Z' }))).toBeNull();
  });

  it('have a line for each kind there is, and the pictures count only when they are chosen', () => {
    const l = found({ stored: { files: 1_998, bytes: 77_300_000 }, pictures: { files: 1, bytes: 2_000_000, items: [] } });
    expect(leftoverRows(l).map((r) => [r.key, r.files, r.size])).toEqual([
      ['stored', '1,998 files', '77.3 MB'],
      ['pictures', '1 file', '2.0 MB'],
    ]);
    expect(leftoverRows(found())).toEqual([]);
    expect([freedBy(l, true), freedBy(l, false)]).toEqual([79_300_000, 77_300_000]);
  });

  it('say what deleting them means: for good or not, once or always', () => {
    const copies = { stored: { files: 3, bytes: 2_000_000 } };
    const pictures = { pictures: { files: 1, bytes: 2_000_000, items: [] } };
    const agreed = { agreedAt: '2026-12-26T15:00:00.000Z' };
    const itself = 'the server deletes old copies by itself each time it opens this project.';
    expect(leftoversNote(found({ ...copies, ...pictures }))).toBe(`The copies are deleted for good. Undo brings the pictures back, so their space is freed later: ${LATER} After this ${itself}`);
    expect(leftoversNote(found({ ...copies, ...agreed }))).toBe(`The copies are deleted for good. T${itself.slice(1)}`);
    expect(leftoversNote(found(agreed))).toBe(`T${itself.slice(1)}`);
    expect(leftoversNote(found())).toBeNull();
  });

  it('say what a clean-up freed, and what became of the pictures', () => {
    const removed = { stored: { files: 3, bytes: 1_200_000_000 }, converted: { files: 1, bytes: 100_000_000 } };
    expect(cleanedUp(removed, null)).toBe('1.3 GB freed.');
    expect(cleanedUp(removed, { deleted: 30, kept: 0 })).toBe(`1.3 GB freed. 30 pictures deleted: undo brings them back, so their space is freed later, ${LATER}`);
    expect(cleanedUp(removed, { deleted: 1, kept: 2 })).toBe(`1.3 GB freed. 1 picture deleted: undo brings it back, so its space is freed later, ${LATER} 2 pictures stayed: something uses them now.`);
  });
});

it('writes a size in the unit that fits it', () => {
  expect([12, 4_400, 20_900_000, 1_234_000_000].map(formatBytes)).toEqual(['12 B', '4 KB', '20.9 MB', '1.2 GB']);
});
