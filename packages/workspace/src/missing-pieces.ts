/**
 * The named pieces of model files a project's objects show, checked against
 * the files, as rows the backend's Problems show: a piece its file does not
 * hold (a later version of a pack left it out, or named it anew) is not
 * drawn, wherever an object of a scene or a prefab shows it. No refusal: the
 * rest of the scene is drawn and starts. A row goes when its cause does (the
 * objects show another piece, the file holds it again).
 *
 * A dressing's species have rows of their own (dressing-models.ts), a voxel
 * kit's meshes its check's.
 */
import { modelPieceNames } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

/** The rows' problem code (the renderer's for the same cause). */
export const MODEL_PIECE_MISSING = 'model_piece_missing';

/** Objects and pieces a row names; the rest are counted. */
const NAMED_MAX = 3;

/** What shows one piece: how many objects, and the first of them as a person reads them. */
export interface PieceUsers {
  readonly count: number;
  readonly named: readonly string[];
}

/** Piece names already read, by `assetId@version` (a version's file never changes). */
export type ModelPieceNames = Map<string, readonly string[]>;

const listOf = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);
const nameOf = (v: unknown, key: string): string | null => (isPlainObject(v) && typeof v[key] === 'string' ? v[key] : null);

/** The model pieces one object shows: itself, its copies, its ground cover, a spline's repeated models. */
function piecesOf(components: Record<string, unknown>): [assetId: string, piece: string][] {
  const out: [string, string][] = [];
  const add = (assetId: string | null, piece: string | null): void => void (assetId !== null && piece !== null && out.push([assetId, piece]));
  const { model, instances, spline } = components;
  if (isPlainObject(model)) {
    add(nameOf(model['asset'], 'assetId'), nameOf(model, 'piece'));
    for (const rule of listOf(model['scatter'])) if (isPlainObject(rule)) add(nameOf(rule['asset'], 'assetId'), nameOf(rule['asset'], 'piece'));
  }
  if (isPlainObject(instances)) add(nameOf(instances['asset'], 'assetId'), nameOf(instances['asset'], 'piece'));
  if (isPlainObject(spline)) for (const p of listOf(spline['pieces'])) if (isPlainObject(p)) add(nameOf(p['asset'], 'assetId'), nameOf(p['asset'], 'piece'));
  return out;
}

/** Every piece the objects of the scenes and prefabs show: model id → piece → what shows it. */
export function modelPieceUses(content: unknown, scenes: readonly unknown[]): Map<string, Map<string, PieceUsers>> {
  const out = new Map<string, Map<string, { count: number; named: string[] }>>();
  const look = (entities: unknown, where: string): void => {
    for (const e of listOf(entities)) {
      if (!isPlainObject(e) || !isPlainObject(e['components'])) continue;
      for (const [assetId, piece] of piecesOf(e['components'])) {
        let pieces = out.get(assetId);
        if (pieces === undefined) out.set(assetId, (pieces = new Map()));
        let users = pieces.get(piece);
        if (users === undefined) pieces.set(piece, (users = { count: 0, named: [] }));
        users.count++;
        if (users.named.length < NAMED_MAX) users.named.push(`"${nameOf(e, 'name') ?? nameOf(e, 'id') ?? nameOf(e, 'localId') ?? ''}" in ${where}`);
      }
    }
  };
  for (const sc of scenes) if (isPlainObject(sc)) look(sc['entities'], `scene "${String(sc['sceneId'])}"`);
  for (const p of listOf(isPlainObject(content) ? content['prefabs'] : null)) if (isPlainObject(p)) look(p['entities'], `prefab "${nameOf(p, 'displayName') ?? String(p['prefabId'])}"`);
  return out;
}

/** The first of `names`, and how many more there are. */
const some = (names: readonly string[], of: number): string => `${names.slice(0, NAMED_MAX).join(', ')}${of > NAMED_MAX ? ` and ${(of - NAMED_MAX).toLocaleString('en-US')} more` : ''}`;

/**
 * The lines of the pieces shown that their model's file does not hold, one a
 * piece, and the piece names read for them (`known`: names read before,
 * reused; `read`: a model version's bytes, null when unreadable, which other
 * checks report).
 */
export function missingPieceLines(content: unknown, scenes: readonly unknown[], read: (assetId: string, version: number) => Uint8Array | null, known: ModelPieceNames = new Map()): { lines: string[]; names: ModelPieceNames } {
  const lines: string[] = [];
  const names: ModelPieceNames = new Map();
  const uses = modelPieceUses(content, scenes);
  if (uses.size === 0) return { lines, names };
  for (const a of listOf(isPlainObject(content) ? content['assets'] : null)) {
    if (!isPlainObject(a) || a['kind'] !== 'model' || typeof a['assetId'] !== 'string' || typeof a['currentVersion'] !== 'number') continue;
    const pieces = uses.get(a['assetId']);
    if (pieces === undefined) continue;
    const key = `${a['assetId']}@${a['currentVersion']}`;
    let holds = known.get(key);
    if (holds === undefined) {
      const bytes = read(a['assetId'], a['currentVersion']);
      holds = (bytes === null ? null : modelPieceNames(bytes)) ?? undefined;
    }
    if (holds === undefined) continue;
    names.set(key, holds);
    for (const [piece, { count, named }] of pieces) {
      if (holds.includes(piece)) continue;
      lines.push(`model "${a['assetId']}" has no piece "${piece}", which ${count === 1 ? 'one object shows' : `${count.toLocaleString('en-US')} objects show`} (${some(named, count)}): nothing is drawn there; pick another piece (its file holds ${holds.length === 0 ? 'none' : some(holds.map((n) => `"${n}"`), holds.length)}) or import a file that has it`);
    }
  }
  return { lines, names };
}
