/**
 * Retired block layers' content and terrain strokes: their ops' steps and
 * the undo and redo of what they record. Only the dispatch is here; the
 * internals stay in their own modules (`retired-block-ops.ts`; `editBlocks`
 * is refused before it runs, `validate-request.ts`).
 */

import type { OpFamily } from './op-table-types';
import type { RetiredObject } from '@thirdlight/project-model';
import { applyDeleteBlockStamp, applyDeleteBlockType, applySetBlockStamp, applySetBlockType, applySetCellFields, blockStampsOf, blockTypesOf, cellFieldsOf, withBlockStamp, withBlockType, withCellFields } from './retired-block-ops';
import { retiredOpRefusal } from './retired-format-check';
import { contentOf } from './content-ops';
import { applyEditTerrain } from './terrain-ops';
import { bumped, finish } from './history-steps';
import { deepClone } from './ops';
import type { ChangeData } from './types';

export const blockTerrainFamily = {
  ops: {
    editBlocks: { apply: () => ({ ok: false, error: retiredOpRefusal('a block layer edit (editBlocks)') }), records: [] },
    setBlockType: { apply: (input, args) => applySetBlockType(input, args as { block: RetiredObject }), records: [['setBlockType', 'setBlockType']] },
    deleteBlockType: { apply: (input, args) => applyDeleteBlockType(input, args), records: [['setBlockType', 'setBlockType']] },
    setCellFields: { apply: (input, args) => applySetCellFields(input, args as { fields: RetiredObject[] }), records: [['setCellFields', 'setCellFields']] },
    setBlockStamp: { apply: (input, args) => applySetBlockStamp(input, args as { stamp: RetiredObject }), records: [['setBlockStamp', 'setBlockStamp']] },
    deleteBlockStamp: { apply: (input, args) => applyDeleteBlockStamp(input, args), records: [['setBlockStamp', 'setBlockStamp']] },
    // The tiles the host planned and published, stored as one setComponent change (one undo points back at the old tiles).
    editTerrain: { apply: (input, args, state) => applyEditTerrain(input, args, state.preparedTerrainEdit), records: [['setComponent', 'setComponent']] },
  },
  undo: {
    // Retired block content (items by id).
    setBlockType: (state, entry, inv) => {
      const scene = state.scene;
      const content = contentOf(state.content);
      const before = blockTypesOf(content).find((t) => t['blockId'] === inv.blockId) ?? null;
      const change: ChangeData = { type: 'setBlockType', blockId: inv.blockId, previous: before === null ? null : deepClone(before), next: inv.restore === null ? null : deepClone(inv.restore) };
      return finish(state, bumped(scene), withBlockType(content, inv.blockId, inv.restore), change, entry.requestId);
    },
    setCellFields: (state, entry, inv) => {
      const scene = state.scene;
      const content = contentOf(state.content);
      const change: ChangeData = { type: 'setCellFields', previous: deepClone(cellFieldsOf(content)), next: deepClone(inv.restore) };
      return finish(state, bumped(scene), withCellFields(content, inv.restore), change, entry.requestId);
    },
    setBlockStamp: (state, entry, inv) => {
      const scene = state.scene;
      const content = contentOf(state.content);
      const before = blockStampsOf(content).find((x) => x['stampId'] === inv.stampId) ?? null;
      const change: ChangeData = { type: 'setBlockStamp', stampId: inv.stampId, previous: before === null ? null : deepClone(before), next: inv.restore === null ? null : deepClone(inv.restore) };
      return finish(state, bumped(scene), withBlockStamp(content, inv.stampId, inv.restore), change, entry.requestId);
    },
  },
  redo: {
    // Retired block content — redo re-applies the recorded item.
    setBlockType: (state, entry, f) => {
      const scene = state.scene;
      const content = contentOf(state.content);
      const before = blockTypesOf(content).find((t) => t['blockId'] === f.blockId) ?? null;
      const change: ChangeData = { type: 'setBlockType', blockId: f.blockId, previous: before === null ? null : deepClone(before), next: f.next === null ? null : deepClone(f.next) };
      return finish(state, bumped(scene), withBlockType(content, f.blockId, f.next), change, entry.requestId);
    },
    setCellFields: (state, entry, f) => {
      const scene = state.scene;
      const content = contentOf(state.content);
      const change: ChangeData = { type: 'setCellFields', previous: deepClone(cellFieldsOf(content)), next: deepClone(f.next) };
      return finish(state, bumped(scene), withCellFields(content, f.next), change, entry.requestId);
    },
    setBlockStamp: (state, entry, f) => {
      const scene = state.scene;
      const content = contentOf(state.content);
      const before = blockStampsOf(content).find((x) => x['stampId'] === f.stampId) ?? null;
      const change: ChangeData = { type: 'setBlockStamp', stampId: f.stampId, previous: before === null ? null : deepClone(before), next: f.next === null ? null : deepClone(f.next) };
      return finish(state, bumped(scene), withBlockStamp(content, f.stampId, f.next), change, entry.requestId);
    },
  },
} satisfies OpFamily;
