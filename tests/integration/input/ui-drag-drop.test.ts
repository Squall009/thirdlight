/**
 * Drag and drop between UI widgets through the production game host, its UI layer on a page model with grid layout
 * (`ui-layout-page.ts`), an input exercise's relayed pointer (press, moves, release) and the runtime.
 *
 * A 4×4 grid list of 60 px slot buttons, each draggable and a drop target, in a modal bag: a press on slot 2, moves
 * and a release on slot 9 give one dragstart and one drop (slot 9, from slot 2), nothing while it moves and no click,
 * a ghost under the pointer while it drags and none after; a release outside the grid gives dragcancel; a press and
 * release without moving (or moving less than the threshold) still clicks; a drag back to where it started is no click
 * and no drop; a disabled slot neither drags nor takes a drop.
 */
import { describe, expect, it } from 'vitest';

import { VIEW, startUiPage, type LayoutEl } from './ui-layout-page';

type Any = any;

const BAG = {
  uiDocumentId: 'bag',
  name: 'Bag',
  modal: true,
  root: {
    id: 'slots',
    type: 'list',
    size: [240, 240],
    direction: 'grid',
    columns: 4,
    cellSize: [60, 60],
    items: { bind: 'bag.slots' },
    template: { id: 'slot', type: 'button', size: [60, 60], text: '{$item.name}', draggable: true, dropTarget: true, enabled: { bind: '$item.on' }, onClick: { do: 'event', name: 'pick' } },
  },
};
/** Keeps every UI event but focus moves, as kind:widget@index<from@index. */
const SCRIPT = `
export default {
  instantiate() { return { seen: [] }; },
  step(s, ctx) {
    if (ctx.phase !== 'intent') return;
    if (ctx.stepIndex === 2) { ctx.ui.set('bag', { slots: Array.from({ length: 16 }, (_, i) => ({ name: 'i' + i, on: i !== 12 })) }); ctx.ui.show('bag'); }
    for (const e of ctx.ui.events()) {
      if (e.kind === 'focus' || e.kind === 'show') continue;
      s.seen.push(e.kind + ':' + e.widget + '@' + (e.index === undefined ? '' : e.index) + (e.from === undefined ? '' : '<' + e.from.widget + '@' + (e.from.index === undefined ? '' : e.from.index)));
    }
    ctx.save.set('bag', { seen: s.seen });
  },
};
`;
/** A cell's centre in view px (column, row of 60 px). */
const cell = (i: number): [number, number] => [(i % 4) * 60 + 30, Math.floor(i / 4) * 60 + 30];
/** A press at `from`, moves through `via` and a release at `to` (view px), two steps apart. */
const drag = (from: [number, number], via: [number, number][], to: [number, number]) => {
  const p = ([x, y]: [number, number], buttons: number) => ({ x: x / VIEW.width, y: y / VIEW.height, buttons });
  return [p(from, 1), ...via.map((v) => p(v, 1)), p(to, 0)].map((pointer, i) => ({ stepOffset: i * 2, pointer }));
};

describe('drag and drop between UI widgets', () => {
  it('a relayed press, moves and release drag a slot onto another, cancel outside, and a press without moving still clicks', async () => {
    const t = await startUiPage(BAG, SCRIPT, true);
    try {
      await t.tick(4);
      const seen = async (): Promise<string[]> => (((await t.h.storage())['bag'] as { seen?: string[] } | undefined)?.seen ?? []);
      const ghosts = (): LayoutEl[] => t.container.all().filter((e) => (e.attrs['class'] ?? '').split(' ').includes('tl-ui-ghost'));
      // Slot 2 onto slot 9, through two moves: a ghost follows while it drags, and the events are its start and its drop only.
      let ghostSeen = 0;
      await t.exercise(drag(cell(2), [[160, 60], [100, 120]], cell(9)), () => {
        if (ghosts().length === 1) ghostSeen += 1;
      });
      expect(ghostSeen).toBeGreaterThan(0);
      expect(ghosts()).toEqual([]);
      expect(await seen()).toEqual(['dragstart:slot@2', 'drop:slot@9<slot@2']);
      // Slot 3 let go outside the grid (over the modal's backdrop): cancelled.
      await t.exercise(drag(cell(3), [[400, 300]], [600, 400]));
      expect((await seen()).slice(2)).toEqual(['dragstart:slot@3', 'dragcancel:slot@3']);
      // A press and release on slot 5, and one on slot 6 that moved 3 px: clicks.
      await t.exercise([...drag(cell(5), [], cell(5)), ...drag(cell(6), [[cell(6)[0] + 3, cell(6)[1]]], [cell(6)[0] + 3, cell(6)[1]]).map((f) => ({ ...f, stepOffset: f.stepOffset + 8 }))]);
      expect((await seen()).slice(4)).toEqual(['click:slot@5', 'click:slot@6']);
      // Slot 7 dragged away and back: no click and no drop onto itself.
      await t.exercise(drag(cell(7), [[300, 30], [cell(7)[0] + 1, cell(7)[1]]], cell(7)));
      expect((await seen()).slice(6)).toEqual(['dragstart:slot@7', 'dragcancel:slot@7']);
      // Slot 12 is disabled: it does not drag, and a drag onto it is cancelled.
      await t.exercise(drag(cell(12), [[200, 200]], cell(13)));
      await t.exercise(drag(cell(0), [[100, 100]], cell(12)));
      expect((await seen()).slice(8)).toEqual(['dragstart:slot@0', 'dragcancel:slot@0']);
    } finally {
      await t.h.dispose();
    }
  }, 60_000);
});
