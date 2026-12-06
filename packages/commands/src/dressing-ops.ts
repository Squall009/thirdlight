/**
 * Dressings (`content.dressings`).
 *
 * `setDressing {dressing}` creates or replaces one dressing (by dressingId:
 * its format, name and ordered species entries); `deleteDressing
 * {dressingId}` removes one. Each is one undo; the change records the
 * dressing before and after (`setDressing {dressingId, previous, next}`,
 * null = none).
 *
 * A material names its dressing in its own record (`setMaterial`,
 * `voxel.dressing`); deleting a dressing a material still names is refused
 * by the content rules (`dressing_missing`): clear the material's field
 * first. The model assets the species name are not checked here: deleting
 * an asset is never refused because a dressing names it.
 *
 * A species naming a `piece` its model's file does not hold is refused
 * (`reference_missing`, the file's pieces listed), from the pieces the
 * host read of the model's current file. Only a (model, piece) the dressing
 * did not name before is checked, so a dressing whose model was imported
 * again without the piece is still edited (that species grows nothing until
 * its piece is chosen again); a model not imported, or not read, is not
 * checked.
 */
import { canonicalDressing, canonicalDressings, validateDressing, type DressingDef, type ModelErrorV2 } from '@thirdlight/project-model';

import { fieldValue, type CommandError } from './errors';
import { contentOf, type OpInput } from './content-ops';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import type { ContentDocument, SetDressingChange } from './types';
import { withListRecord } from './record-lists';

type WithDressings = ContentDocument & { dressings?: DressingDef[] };

function modelError(e: ModelErrorV2, prefix: string): CommandError {
  return { code: e.code, cls: 'validation', path: `${prefix}${e.path ?? ''}`, message: e.message, ...(e.found !== undefined ? { found: e.found } : {}), ...(e.expected !== undefined ? { expected: e.expected } : {}) } as unknown as CommandError;
}

/** The content with one dressing set (or removed when null); the list stays canonical and is absent when empty. */
export function withDressing(content: ContentDocument, dressingId: string, dressing: DressingDef | null): ContentDocument {
  const c = { ...(content as WithDressings) };
  const list = withListRecord(c.dressings, (d) => d.dressingId, dressingId, dressing === null ? null : canonicalDressings([deepClone(dressing)])[0]!);
  if (list.length > 0) c.dressings = list;
  else delete c.dressings;
  return c as ContentDocument;
}

export const dressingsOf = (content: ContentDocument): DressingDef[] => (content as WithDressings).dressings ?? [];

function commit(input: OpInput, next: ContentDocument, dressingId: string, previous: DressingDef | null): OpOutcome {
  const catalog = contentOf(input.content);
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, next);
  if (!gate.ok) return gate;
  const stored = dressingsOf((gate.content ?? next) as ContentDocument).find((d) => d.dressingId === dressingId) ?? null;
  const change: SetDressingChange = { type: 'setDressing', dressingId, previous: previous === null ? null : deepClone(previous), next: stored === null ? null : deepClone(stored) };
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse: { kind: 'setDressing', dressingId, restore: previous === null ? null : deepClone(previous) } } };
}

/** The refusal of the first species naming a piece its model's file does not hold (null: none), new (model, piece) pairs only. */
function missingPiece(d: DressingDef, previous: DressingDef | null, pieces: ReadonlyMap<string, readonly string[]> | undefined): CommandError | null {
  const named = new Set((previous?.species ?? []).map((s) => `${s.model}\u0000${s.piece ?? ''}`));
  for (const [i, s] of d.species.entries()) {
    if (s.piece === undefined || named.has(`${s.model}\u0000${s.piece}`)) continue;
    const list = pieces?.get(s.model);
    if (list === undefined || list.includes(s.piece)) continue;
    const has = list.length === 0 ? 'no pieces' : `the pieces ${list.map((n) => `"${n}"`).join(', ')}`;
    return { ...fieldValue(`/args/dressing/species/${i}/piece`, s.piece, 'a piece of the model\'s file', `model "${s.model}" has no piece "${s.piece}": its file holds ${has} (leave piece out for the whole file)`), code: 'reference_missing' };
  }
  return null;
}

/** `setDressing`: create or replace one dressing. */
export function applySetDressing(input: OpInput, args: { dressing: DressingDef }): OpOutcome {
  const catalog = contentOf(input.content);
  const errors: ModelErrorV2[] = [];
  validateDressing(args.dressing, '', errors);
  if (errors.length > 0) return { ok: false, error: modelError(errors[0]!, '/args/dressing') };
  const dressing = canonicalDressing(args.dressing);
  const previous = dressingsOf(catalog).find((d) => d.dressingId === dressing.dressingId) ?? null;
  const missing = missingPiece(dressing, previous, input.modelPieces);
  if (missing !== null) return { ok: false, error: missing };
  return commit(input, withDressing(catalog, dressing.dressingId, dressing), dressing.dressingId, previous);
}

/** `deleteDressing`: remove one dressing (the assets it names stay; refused while a material names it). */
export function applyDeleteDressing(input: OpInput, args: { dressingId: string }): OpOutcome {
  const catalog = contentOf(input.content);
  const previous = dressingsOf(catalog).find((d) => d.dressingId === args.dressingId) ?? null;
  if (previous === null) return { ok: false, error: { ...fieldValue('/args/dressingId', args.dressingId, 'an existing dressingId', 'no dressing with this id'), code: 'reference_missing' } };
  return commit(input, withDressing(catalog, args.dressingId, null), args.dressingId, previous);
}
