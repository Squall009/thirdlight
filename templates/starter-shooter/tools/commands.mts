/**
 * The commands the course is put together with: a piece of the kit in its
 * place with its colliders, a row of pieces, a folder to keep them in.
 */
import type { Vec3 } from '../../starter-motion/tools/math.mts';
import type { Piece } from './kit.mts';

export type Command = { op: string; args: Record<string, unknown>; ref?: string };

export const SCENE = 'scene-main';

/** Turned by `degrees` about the vertical. */
export const heading = (degrees: number): [number, number, number, number] => [0, Math.sin((degrees * Math.PI) / 360), 0, Math.cos((degrees * Math.PI) / 360)];

export interface Placing {
  readonly name?: string;
  readonly turn?: number;
  readonly tags?: readonly string[];
  /** What its material slots wear here, over what the model wears everywhere. */
  readonly wears?: Readonly<Record<string, string>>;
  readonly components?: Readonly<Record<string, unknown>>;
  /** It stands still for good unless it says otherwise. */
  readonly moves?: true;
  readonly ref?: string;
  readonly parent?: string;
}

/** A piece's boxes as one collider. */
export const solid = (p: Piece): Record<string, unknown> => {
  const boxes = p.boxes.map((b) => ({ type: 'box', hx: b.size[0] / 2, hy: b.size[1] / 2, hz: b.size[2] / 2, center: b.at }));
  return { shape: boxes.length === 1 ? boxes[0] : { type: 'compound', shapes: boxes } };
};

/** Places pieces of `kit`; what each is named, solid and made of comes from the kit. */
export function placer(kit: Readonly<Record<string, Piece>>, made: Readonly<Record<string, readonly string[]>>, parent?: string) {
  return (id: string, at: Vec3, p: Placing = {}): Command => {
    const piece = kit[id];
    if (piece === undefined) throw new Error(`no piece "${id}"`);
    const tags = [...(made[id] ?? []), ...(p.tags ?? [])];
    const within = p.parent ?? parent;
    return {
      op: 'createEntity',
      args: {
        sceneId: SCENE, kind: 'model', name: p.name ?? piece.name, model: { asset: { assetId: id } },
        ...(within !== undefined ? { parentId: `$ref:${within}` } : {}),
        ...(p.moves === true ? {} : { static: true }),
        ...(tags.length > 0 ? { tags } : {}),
        transform: { position: at, ...(p.turn !== undefined && p.turn !== 0 ? { rotation: heading(p.turn) } : {}) },
        components: {
          ...(piece.boxes.length > 0 ? { collider: solid(piece) } : {}),
          ...(p.wears !== undefined ? { materials: p.wears } : {}),
          ...p.components,
        },
      },
      ...(p.ref !== undefined ? { ref: p.ref } : {}),
    };
  };
}

export const folder = (name: string, ref: string): Command => ({ op: 'createEntity', args: { sceneId: SCENE, kind: 'folder', name }, ref });

export const object = (name: string, at: Vec3, components: Record<string, unknown>, more: Record<string, unknown> = {}): Command => {
  const { ref, parent, ...rest } = more as { ref?: string; parent?: string };
  return { op: 'createEntity', args: { sceneId: SCENE, kind: 'group', name, ...(parent !== undefined ? { parentId: `$ref:${parent}` } : {}), transform: { position: at }, components, ...rest }, ...(ref !== undefined ? { ref } : {}) };
};

export const script = (on: string, behaviorId: string, values: Record<string, unknown> = {}): Command => ({ op: 'setBehaviorProperties', args: { entityId: `$ref:${on}`, behaviorId, values } });
