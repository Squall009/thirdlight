/**
 * `setNetEndpoints {endpoints}` — the servers a game may connect to
 * (`content.netEndpoints`: id, the export's `wss://` address, an optional
 * Play address). Scripts open a connection by an endpoint's id, never by an
 * address. One undo step; the change carries the whole list before and
 * after; an empty list removes the field.
 */

import { canonicalNetEndpoints, validateNetEndpoints, type ModelErrorV2, type NetEndpoint } from '@thirdlight/project-model';

import type { CommandError } from './errors';
import { contentOf, type OpInput } from './content-ops';
import { deepClone, gateResultState, type OpOutcome } from './ops';
import type { ContentDocument } from './types';

/** `setNetEndpoints` change data (the whole list; empty = none). */
export interface SetNetEndpointsChange {
  type: 'setNetEndpoints';
  previous: NetEndpoint[];
  next: NetEndpoint[];
}

/** Undo of `setNetEndpoints`: restore the previous list. */
export interface SetNetEndpointsInverse {
  kind: 'setNetEndpoints';
  restore: NetEndpoint[];
}

type WithEndpoints = ContentDocument & { netEndpoints?: NetEndpoint[] };

/** The project's endpoints now (empty: none). */
export function netEndpointsOf(content: ContentDocument): NetEndpoint[] {
  return (content as WithEndpoints).netEndpoints ?? [];
}

/** The content with the endpoint list replaced (an empty list removes the field). */
export function withNetEndpoints(content: ContentDocument, endpoints: readonly NetEndpoint[]): ContentDocument {
  const c = { ...(content as WithEndpoints) };
  if (endpoints.length > 0) c.netEndpoints = canonicalNetEndpoints(endpoints);
  else delete c.netEndpoints;
  return c;
}

export function applySetNetEndpoints(input: OpInput, args: { endpoints: NetEndpoint[] }): OpOutcome {
  const catalog = contentOf(input.content);
  const errors: ModelErrorV2[] = [];
  validateNetEndpoints(args.endpoints, '', errors);
  if (errors.length > 0) {
    const e = errors[0]!;
    const error = { code: e.code, cls: 'validation', path: `/args/endpoints${e.path ?? ''}`, message: e.message, ...(e.found !== undefined ? { found: e.found } : {}), ...(e.expected !== undefined ? { expected: e.expected } : {}) } as unknown as CommandError;
    return { ok: false, error };
  }
  const previous = deepClone(netEndpointsOf(catalog));
  const next = canonicalNetEndpoints(args.endpoints);
  const content = withNetEndpoints(catalog, next);
  const resultScene = { ...input.scene, revision: input.scene.revision + 1 };
  const gate = gateResultState({ scene: input.scene, content: catalog, manifest: input.manifest }, resultScene, content);
  if (!gate.ok) return gate;
  const change: SetNetEndpointsChange = { type: 'setNetEndpoints', previous, next };
  return { ok: true, op: { scene: gate.scene, content: gate.content, change, inverse: { kind: 'setNetEndpoints', restore: previous } } };
}
