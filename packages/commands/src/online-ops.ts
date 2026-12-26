/**
 * `setOnline {online}` — how the game is played online (`content.online`:
 * the port, how often news goes out, the options whoever runs a server may
 * choose; null: the game is played on one machine). One undo step; the
 * change carries the whole block before and after.
 */

import { canonicalOnline, validateOnline, type ModelErrorV2, type OnlineConfig } from '@thirdlight/project-model';

import type { CommandError } from './errors';
import { contentOf, type OpInput } from './content-ops';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import type { ContentDocument } from './types';

/** `setOnline {online}` (the whole block; null: a game played on one machine). */
export interface SetOnlineArgs {
  online: OnlineConfig | null;
}

/** `setOnline` change data (null: a game played on one machine). */
export interface SetOnlineChange {
  type: 'setOnline';
  previous: OnlineConfig | null;
  next: OnlineConfig | null;
}

/** Undo of `setOnline`: restore the previous block. */
export interface SetOnlineInverse {
  kind: 'setOnline';
  restore: OnlineConfig | null;
}

type WithOnline = ContentDocument & { online?: OnlineConfig };

/** How the project's game is played online now (null: it is not). */
export function onlineOf(content: ContentDocument): OnlineConfig | null {
  return (content as WithOnline).online ?? null;
}

/** The content with the block replaced (null removes the field). */
export function withOnline(content: ContentDocument, online: OnlineConfig | null): ContentDocument {
  const c = { ...(content as WithOnline) };
  if (online !== null) c.online = canonicalOnline(online);
  else delete c.online;
  return c;
}

/** The change from the block a project has now to another (null: none). */
export function onlineChange(content: ContentDocument, next: OnlineConfig | null): SetOnlineChange {
  return { type: 'setOnline', previous: deepClone(onlineOf(content)), next: deepClone(next) };
}

export function applySetOnline(input: OpInput, args: SetOnlineArgs): OpOutcome {
  const catalog = contentOf(input.content);
  if (args.online !== null) {
    const errors: ModelErrorV2[] = [];
    validateOnline(args.online, '', errors);
    if (errors.length > 0) {
      const e = errors[0]!;
      const error = { code: e.code, cls: 'validation', path: `/args/online${e.path ?? ''}`, message: e.message, ...(e.found !== undefined ? { found: e.found } : {}), ...(e.expected !== undefined ? { expected: e.expected } : {}) } as unknown as CommandError;
      return { ok: false, error };
    }
  }
  const change = onlineChange(catalog, args.online === null ? null : canonicalOnline(args.online));
  const content = withOnline(catalog, args.online);
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, content);
  if (!gate.ok) return gate;
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse: { kind: 'setOnline', restore: change.previous } } };
}
