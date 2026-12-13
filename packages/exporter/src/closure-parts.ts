/**
 * The parts a build ships, checked against their rigs where the bytes are.
 *
 * Every part of a shipped rig ships with it (the captured view follows a
 * rig's `partFor` back to its parts, so a script may dress a character in
 * any of them). The command that marked a part compared joint names only;
 * here each shipped part's bind pose is checked against its rig's with the
 * page's own rule (`partBindProblem`: one common transform, else the bone
 * that fits worst). A part that does not fit is a warning in Problems (Play)
 * and in the export's warnings; the game starts, and the page draws nothing
 * for that part and lists it in its failures.
 *
 * Results are kept by the two files' digests, so a Play started again reads
 * no file it read before.
 */
import { partBindProblem, readModelSkins, type PartBindProblem, type PlayCheck } from '@thirdlight/project-model';

/** A shipped asset as the captured view lists it. */
export interface ShippedModelRow {
  readonly assetId: string;
  readonly kind: string;
  readonly version: number;
  readonly sourceDigest: string;
  readonly partFor?: string;
}

/** Checked pairs kept (part digest, rig digest): a wardrobe's worth; the oldest go first past it. */
const CHECKED_PAIRS_KEPT = 4096;
const checked = new Map<string, PartBindProblem | null>();

/**
 * Add a warning for each shipped part whose file does not fit its shipped
 * rig's. `bytesOf` reads a shipped model's file (null: not readable here,
 * no check).
 */
export function partBindChecks(rows: readonly ShippedModelRow[], bytesOf: (row: ShippedModelRow) => Uint8Array | null, checks: PlayCheck[]): void {
  const byId = new Map(rows.filter((r) => r.kind === 'model').map((r) => [r.assetId, r]));
  for (const part of [...byId.values()].sort((a, b) => (a.assetId < b.assetId ? -1 : a.assetId > b.assetId ? 1 : 0))) {
    const rig = part.partFor !== undefined ? byId.get(part.partFor) : undefined;
    if (rig === undefined) continue;
    const key = `${part.sourceDigest}|${rig.sourceDigest}`;
    let problem = checked.get(key);
    if (problem === undefined) {
      const partBytes = bytesOf(part);
      const rigBytes = partBytes !== null ? bytesOf(rig) : null;
      if (partBytes === null || rigBytes === null) continue;
      const partSkins = readModelSkins(partBytes);
      const rigSkins = readModelSkins(rigBytes);
      problem = partSkins.ok && rigSkins.ok ? partBindProblem(partSkins.skins, rigSkins.skins) : null;
      if (checked.size >= CHECKED_PAIRS_KEPT) checked.delete(checked.keys().next().value!);
      checked.set(key, problem);
    }
    if (problem !== null) checks.push({ code: problem.code, refuse: false, message: `part ${part.assetId} on ${rig.assetId}: ${problem.message}`.slice(0, 256) });
  }
}
