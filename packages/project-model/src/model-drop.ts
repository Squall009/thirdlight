/**
 * How a model file goes into a scene when all of it is placed at once: a
 * file of one thing as one object, a file of several pieces as a folder with
 * each of them in a row. The editor's drop and what the server places for
 * somebody (an asset added from Thirdlight Studio) are planned here, so they
 * come out the same.
 */

/** What a model's file says about one piece. */
export interface PieceFacts {
  name: string;
  /** LOD0 bounds in the file's root space (null when empty). */
  bounds: { min: [number, number, number]; max: [number, number, number] } | null;
  /** The collider shape made from the piece's `_COL` node (`{ shape }`; null: none). */
  collider: DropCollider;
  skinned: boolean;
}

/** Gap between pieces laid out in a row (meters). */
const PIECE_ROW_GAP = 0.5;

export interface ModelDropInput {
  assetId: string;
  displayName: string;
  /** The dragged piece (absent: the whole file). */
  piece?: string;
  /** The file's pieces. */
  pieces: readonly PieceFacts[];
  /** The whole file's collider (its single `_COL`), for a single-piece file. */
  wholeCollider: DropCollider;
  position: [number, number, number];
  /** A folder to file into (null: the scene root). */
  parentId: string | null;
}

/** A drop's collider: a shape made from the `_COL` node. */
export type DropCollider = { shape: Record<string, unknown> } | null;

const colliderComponents = (c: DropCollider, skinned: boolean): { components?: Record<string, unknown> } => {
  if (c === null || skinned) return {};
  return { components: { collider: { shape: c.shape } } };
};

/**
 * Plan the one `createEntity` a model drop issues:
 *  - one piece → a model entity showing that piece (with its `_COL` collider);
 *  - a multi-piece file → a folder named after the file holding one entity per
 *    piece, laid out left to right with a gap so nothing overlaps (one undo);
 *  - a single-piece file → one whole-file model entity (a skinned character
 *    gets no static collider).
 */
export function planModelDrop(input: ModelDropInput): { args: Record<string, unknown> } {
  const name = (s: string): string => s.slice(0, 128);
  const parent = input.parentId !== null ? { parentId: input.parentId } : {};
  if (input.piece !== undefined) {
    const facts = input.pieces.find((p) => p.name === input.piece);
    return {
      args: {
        kind: 'model',
        name: name(input.piece),
        model: { asset: { assetId: input.assetId }, piece: input.piece },
        ...parent,
        transform: { position: [...input.position] },
        ...colliderComponents(facts?.collider ?? null, facts?.skinned ?? false),
      },
    };
  }
  if (input.pieces.length >= 2) {
    let cursor = 0;
    const children = input.pieces.map((p) => {
      const minX = p.bounds?.min[0] ?? 0;
      const width = p.bounds !== null ? Math.max(0.1, p.bounds.max[0] - p.bounds.min[0]) : 1;
      const x = round3(input.position[0] + cursor - minX);
      cursor += width + PIECE_ROW_GAP;
      return {
        kind: 'model',
        name: name(p.name),
        model: { asset: { assetId: input.assetId }, piece: p.name },
        transform: { position: [x, input.position[1], input.position[2]] },
        ...colliderComponents(p.collider, p.skinned),
      };
    });
    return { args: { kind: 'folder', name: name(input.displayName), ...parent, children } };
  }
  const skinned = input.pieces.some((p) => p.skinned);
  return {
    args: {
      kind: 'model',
      name: name(input.displayName),
      model: { asset: { assetId: input.assetId } },
      ...parent,
      transform: { position: [...input.position] },
      ...colliderComponents(input.wholeCollider, skinned),
    },
  };
}

function round3(v: number): number {
  const r = Math.round(v * 1000) / 1000;
  return r === 0 ? 0 : r;
}
