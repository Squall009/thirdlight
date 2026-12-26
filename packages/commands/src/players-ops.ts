/**
 * `setPlayers {players}` — the players the game is for (`content.players`:
 * how many, how they join, the prefab a joining player plays as; null: a
 * game of one player). One undo step; the change carries the whole block
 * before and after.
 */

import { canonicalPlayers, validatePlayers, type ModelErrorV2, type PlayersConfig } from '@thirdlight/project-model';

import type { CommandError } from './errors';
import { contentOf, type OpInput } from './content-ops';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import type { ContentDocument } from './types';

/** `setPlayers {players}` (the whole block; null: a game of one player). */
export interface SetPlayersArgs {
  players: PlayersConfig | null;
}

/** `setPlayers` change data (null: a game of one player). */
export interface SetPlayersChange {
  type: 'setPlayers';
  previous: PlayersConfig | null;
  next: PlayersConfig | null;
}

/** Undo of `setPlayers`: restore the previous block. */
export interface SetPlayersInverse {
  kind: 'setPlayers';
  restore: PlayersConfig | null;
}

type WithPlayers = ContentDocument & { players?: PlayersConfig };

/** The project's players now (null: a game of one player). */
export function playersOf(content: ContentDocument): PlayersConfig | null {
  return (content as WithPlayers).players ?? null;
}

/** The content with the players replaced (null removes the field). */
export function withPlayers(content: ContentDocument, players: PlayersConfig | null): ContentDocument {
  const c = { ...(content as WithPlayers) };
  if (players !== null) c.players = canonicalPlayers(players);
  else delete c.players;
  return c;
}

/** The change from the players a project has now to others (null: a game of one player). */
export function playersChange(content: ContentDocument, next: PlayersConfig | null): SetPlayersChange {
  return { type: 'setPlayers', previous: deepClone(playersOf(content)), next: deepClone(next) };
}

export function applySetPlayers(input: OpInput, args: SetPlayersArgs): OpOutcome {
  const catalog = contentOf(input.content);
  if (args.players !== null) {
    const errors: ModelErrorV2[] = [];
    validatePlayers(args.players, '', errors);
    if (errors.length > 0) {
      const e = errors[0]!;
      const error = { code: e.code, cls: 'validation', path: `/args/players${e.path ?? ''}`, message: e.message, ...(e.found !== undefined ? { found: e.found } : {}), ...(e.expected !== undefined ? { expected: e.expected } : {}) } as unknown as CommandError;
      return { ok: false, error };
    }
  }
  const change = playersChange(catalog, args.players === null ? null : canonicalPlayers(args.players));
  const content = withPlayers(catalog, args.players);
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, content);
  if (!gate.ok) return gate;
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse: { kind: 'setPlayers', restore: change.previous } } };
}
