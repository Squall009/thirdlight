/**
 * `setAssetOptions { partFor }`: the bone check of a part against its rig.
 *
 * A part binds to its rig's bones by name, so every joint of the part's
 * skins must be a joint of the rig's. The command compares the joint names
 * both current versions recorded at import (`skin`), so it stays pure: a
 * part with a bone the rig lacks is refused `part_bones_missing`, naming the
 * first bones and how many there are. The rest of the record rules (a model,
 * not itself, a rig that is neither a part nor clips-only) are the catalog's.
 */
import { PART_BONES_LISTED, missingPartBones, type ModelSkinJoints } from '@thirdlight/project-model';

import { fieldValue } from './errors';
import type { CommandAssetRecord, CommandError } from './types';

const skinOf = (a: CommandAssetRecord): readonly ModelSkinJoints[] | undefined => (a.versions.find((v) => v.version === a.currentVersion) as { skin?: ModelSkinJoints[] } | undefined)?.skin;

/** Null, or why `part` cannot be worn on `rig` (both model records of the catalog). */
export function partBonesRefusal(part: CommandAssetRecord, rig: CommandAssetRecord | undefined): CommandError | null {
  // A rig that is not a model of the catalog is the catalog check's refusal.
  if (rig === undefined) return null;
  const partSkin = skinOf(part);
  const rigSkin = skinOf(rig);
  if (partSkin === undefined) return fieldValue('/args/partFor', rig.assetId, `a skinned part with its joints recorded`, `"${part.assetId}" has no recorded skin: a part is a skinned mesh made on its rig's skeleton (a file imported before joints were recorded: reimport it)`);
  if (rigSkin === undefined) return fieldValue('/args/partFor', rig.assetId, `a skinned rig with its joints recorded`, `"${rig.assetId}" has no recorded skin, so it has no bones to wear a part on (a file imported before joints were recorded: reimport it)`);
  const missing = missingPartBones(partSkin, rigSkin);
  if (missing.length === 0) return null;
  const listed = missing.slice(0, PART_BONES_LISTED);
  const more = missing.length > listed.length ? ` and ${missing.length - listed.length} more` : '';
  return {
    code: 'part_bones_missing',
    cls: 'validation',
    path: '/args/partFor',
    assetId: part.assetId,
    found: listed,
    expected: `bones of "${rig.assetId}"`,
    message: `"${part.assetId}" has ${missing.length} bone${missing.length === 1 ? '' : 's'} its rig "${rig.assetId}" lacks: ${listed.map((b) => `"${b}"`).join(', ')}${more}; a part's bones must all be in the rig (export the part on the rig's skeleton)`,
  };
}
