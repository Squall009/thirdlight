/**
 * What the commands still do with a retired block layer's stored data
 * (project-model retired-formats.ts: kept, not read).
 *
 * Scene: a block layer's cells and regions are the scene's `blocks` entry of
 * its object; deleting the object takes the entry along and its undo brings
 * it back (`withoutLayersOf`, `withLayerData`), so a project can be cleaned
 * up by hand.
 *
 * Content: `deleteBlockType {blockId}` and `deleteBlockStamp {stampId}`
 * remove an entry, `setCellFields {fields}` with fewer fields removes some;
 * each is one undo step. `setBlockType`, `setBlockStamp` and a
 * `setCellFields` that adds or changes a field write the value given, and
 * the retired-format check refuses them (`retired_format`), as it refuses
 * `editBlocks` before it runs: nothing creates or edits a retired format.
 * Level kits (`content.kits`) are the same: `deleteKit {kitId}` removes one,
 * `setKit` writes the value given and is refused.
 * The values are plain JSON here; their stored form is the value read.
 */
import { retiredCopy, type BlockLayerData, type RetiredObject, type SceneV4 } from '@thirdlight/project-model';

import { fieldValue } from './errors';
import { contentOf, type OpInput } from './content-ops';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import type { ContentDocument, SceneDocument, SetBlockStampChange, SetBlockTypeChange, SetCellFieldsChange, SetKitChange } from './types';

type RetiredContent = ContentDocument & { blockTypes?: RetiredObject[]; cellFields?: RetiredObject[]; blockStamps?: RetiredObject[]; kits?: RetiredObject[] };

export const blockTypesOf = (c: ContentDocument): RetiredObject[] => (c as RetiredContent).blockTypes ?? [];
export const cellFieldsOf = (c: ContentDocument): RetiredObject[] => (c as RetiredContent).cellFields ?? [];
export const blockStampsOf = (c: ContentDocument): RetiredObject[] => (c as RetiredContent).blockStamps ?? [];
export const kitsOf = (c: ContentDocument): RetiredObject[] => (c as RetiredContent).kits ?? [];

/** A scene's layer entry (null: none). */
export function layerDataOf(scene: SceneDocument, entityId: string): BlockLayerData | null {
  return (scene as SceneV4).blocks?.find((b) => b.entityId === entityId) ?? null;
}

/** The scene with one layer entry set (null: removed), the entries in id order. */
export function withLayerData(scene: SceneDocument, entityId: string, data: BlockLayerData | null): SceneDocument {
  const list = ((scene as SceneV4).blocks ?? []).filter((b) => b.entityId !== entityId);
  if (data !== null) list.push(data);
  list.sort((a, b) => (a.entityId < b.entityId ? -1 : a.entityId > b.entityId ? 1 : 0));
  const out = { ...(scene as SceneV4) } as SceneV4;
  if (list.length > 0) out.blocks = list;
  else delete out.blocks;
  return out as SceneDocument;
}

/** The scene without the layer entries of these objects, and the entries removed (their undo puts them back). */
export function withoutLayersOf(scene: SceneDocument, ids: ReadonlySet<string>): { scene: SceneDocument; removed: BlockLayerData[] } {
  const removed = ((scene as SceneV4).blocks ?? []).filter((b) => ids.has(b.entityId));
  let out = scene;
  for (const r of removed) out = withLayerData(out, r.entityId, null);
  return { scene: out, removed };
}

/** A retired content list with one entry set (null: removed) by its id field, kept in the order read. */
function withEntry(content: ContentDocument, key: 'blockTypes' | 'blockStamps' | 'kits', idKey: string, id: string, value: RetiredObject | null): ContentDocument {
  const c = { ...(content as RetiredContent) };
  const list = (c[key] ?? []).filter((x) => x[idKey] !== id);
  if (value !== null) list.push(retiredCopy(value));
  if (list.length > 0) c[key] = list;
  else delete c[key];
  return c;
}

export const withBlockType = (content: ContentDocument, blockId: string, t: RetiredObject | null): ContentDocument => withEntry(content, 'blockTypes', 'blockId', blockId, t);
export const withBlockStamp = (content: ContentDocument, stampId: string, s: RetiredObject | null): ContentDocument => withEntry(content, 'blockStamps', 'stampId', stampId, s);
export const withKit = (content: ContentDocument, kitId: string, k: RetiredObject | null): ContentDocument => withEntry(content, 'kits', 'kitId', kitId, k);

export function withCellFields(content: ContentDocument, fields: readonly RetiredObject[]): ContentDocument {
  const c = { ...(content as RetiredContent) };
  if (fields.length > 0) c.cellFields = fields.map((f) => retiredCopy(f));
  else delete c.cellFields;
  return c;
}

function commitContent(input: OpInput, next: ContentDocument, change: SetBlockTypeChange | SetCellFieldsChange | SetBlockStampChange | SetKitChange, inverse: import('./types').InverseSpec): OpOutcome {
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: contentOf(input.content), manifest: input.manifest }, resultScene, next);
  if (!gate.ok) return gate;
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse } };
}

const idOf = (v: unknown, key: string): string => (typeof v === 'object' && v !== null && typeof (v as Record<string, unknown>)[key] === 'string' ? ((v as Record<string, unknown>)[key] as string) : '');

export function applySetBlockType(input: OpInput, args: { block: RetiredObject }): OpOutcome {
  const content = contentOf(input.content);
  const blockId = idOf(args.block, 'blockId');
  const previous = blockTypesOf(content).find((t) => t['blockId'] === blockId) ?? null;
  return commitContent(input, withBlockType(content, blockId, args.block), { type: 'setBlockType', blockId, previous: previous === null ? null : deepClone(previous), next: deepClone(args.block) } as SetBlockTypeChange, { kind: 'setBlockType', blockId, restore: previous === null ? null : deepClone(previous) } as import('./types').InverseSpec);
}

export function applyDeleteBlockType(input: OpInput, args: { blockId: string }): OpOutcome {
  const content = contentOf(input.content);
  const previous = blockTypesOf(content).find((t) => t['blockId'] === args.blockId) ?? null;
  if (previous === null) return { ok: false, error: { ...fieldValue('/args/blockId', args.blockId, 'an existing blockId', 'no block type with this id'), code: 'reference_missing' } };
  return commitContent(input, withBlockType(content, args.blockId, null), { type: 'setBlockType', blockId: args.blockId, previous: deepClone(previous), next: null } as SetBlockTypeChange, { kind: 'setBlockType', blockId: args.blockId, restore: deepClone(previous) } as import('./types').InverseSpec);
}

export function applySetCellFields(input: OpInput, args: { fields: RetiredObject[] }): OpOutcome {
  const content = contentOf(input.content);
  const previous = cellFieldsOf(content);
  const next = withCellFields(content, args.fields);
  return commitContent(input, next, { type: 'setCellFields', previous: deepClone(previous), next: deepClone(cellFieldsOf(next)) } as SetCellFieldsChange, { kind: 'setCellFields', restore: deepClone(previous) } as import('./types').InverseSpec);
}

export function applySetBlockStamp(input: OpInput, args: { stamp: RetiredObject }): OpOutcome {
  const content = contentOf(input.content);
  const stampId = idOf(args.stamp, 'stampId');
  const previous = blockStampsOf(content).find((s) => s['stampId'] === stampId) ?? null;
  return commitContent(input, withBlockStamp(content, stampId, args.stamp), { type: 'setBlockStamp', stampId, previous: previous === null ? null : deepClone(previous), next: deepClone(args.stamp) } as SetBlockStampChange, { kind: 'setBlockStamp', stampId, restore: previous === null ? null : deepClone(previous) } as import('./types').InverseSpec);
}

export function applyDeleteBlockStamp(input: OpInput, args: { stampId: string }): OpOutcome {
  const content = contentOf(input.content);
  const previous = blockStampsOf(content).find((s) => s['stampId'] === args.stampId) ?? null;
  if (previous === null) return { ok: false, error: { ...fieldValue('/args/stampId', args.stampId, 'an existing stampId', 'no stamp with this id'), code: 'reference_missing' } };
  return commitContent(input, withBlockStamp(content, args.stampId, null), { type: 'setBlockStamp', stampId: args.stampId, previous: deepClone(previous), next: null } as SetBlockStampChange, { kind: 'setBlockStamp', stampId: args.stampId, restore: deepClone(previous) } as import('./types').InverseSpec);
}

export function applySetKit(input: OpInput, args: { kit: RetiredObject }): OpOutcome {
  const content = contentOf(input.content);
  const kitId = idOf(args.kit, 'kitId');
  const previous = kitsOf(content).find((k) => k['kitId'] === kitId) ?? null;
  return commitContent(input, withKit(content, kitId, args.kit), { type: 'setKit', kitId, previous: previous === null ? null : deepClone(previous), next: deepClone(args.kit) }, { kind: 'setKit', kitId, restore: previous === null ? null : deepClone(previous) } as import('./types').InverseSpec);
}

export function applyDeleteKit(input: OpInput, args: { kitId: string }): OpOutcome {
  const content = contentOf(input.content);
  const previous = kitsOf(content).find((k) => k['kitId'] === args.kitId) ?? null;
  if (previous === null) return { ok: false, error: { ...fieldValue('/args/kitId', args.kitId, 'an existing kitId', 'no kit with this id'), code: 'reference_missing' } };
  return commitContent(input, withKit(content, args.kitId, null), { type: 'setKit', kitId: args.kitId, previous: deepClone(previous), next: null }, { kind: 'setKit', kitId: args.kitId, restore: deepClone(previous) } as import('./types').InverseSpec);
}
