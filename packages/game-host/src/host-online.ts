/**
 * Online play around a running game: the page's host shows the engine's own
 * screens over it (`online-menu`), drawn by a layer of their own above the
 * project's documents, and the project's own ways to them are the `online`
 * action of a button, else what the engine adds to the menus the game has.
 */
import type { UiDocument } from '@thirdlight/project-model';
import type { OnlineControl, OnlineSetup, Runtime } from '@thirdlight/runtime';

import { createEngineLayer, type EngineLayerParts } from './engine-layer';
import { OnlineMenu, type OnlineMenuDeps } from './online-menu';
import { onlineDocuments, onlineReference } from './online-menu-docs';

/** What a page gives its host for a game that is played online. */
export interface HostOnline {
  /** The game's part where the simulation runs in this page (absent: it runs in a worker, which has it). */
  readonly setup?: OnlineSetup;
  /** The game runs: what the page's machine does for it is told from here on. */
  readonly started?: (game: OnlineControl) => void;
  /** The engine's own screens (null: the game has its own, over `ctx.online`); `join`: they open at the start, with this address. */
  readonly menu: (Pick<OnlineMenuDeps, 'game' | 'hosting' | 'addressProblem' | 'knock' | 'storage' | 'key'> & { readonly join?: string }) | null;
}

export interface HostOnlineParts extends EngineLayerParts {
  readonly runtime: () => Runtime | null;
  readonly turned: () => void;
  readonly entered: () => void;
  readonly over: () => void;
}

/** The screens over a game (null: it has none of the engine's). */
export function createHostOnline(o: HostOnline | undefined, parts: HostOnlineParts): OnlineMenu | null {
  const { menu } = o ?? {};
  const { runtime } = parts;
  if (menu === undefined || menu === null || runtime()?.online == null) return null;
  const { join, ...own } = menu;
  const screens = new OnlineMenu({
    ...own,
    layer: (hooks) => createEngineLayer(parts, 'data-tl-online', onlineDocuments(parts.drawn.themes), { ...hooks, reference: onlineReference }),
    online: () => runtime()?.online ?? null,
    players: () => runtime()?.players?.view() ?? [],
    namesHere: () => {
      const players = runtime()?.players;
      return players?.here().map((slot) => players.view().find((p) => p.slot === slot)?.name ?? '') ?? [];
    },
    now: () => performance.now(),
    turned: parts.turned,
    entered: parts.entered,
    over: parts.over,
  });
  if (join !== undefined) screens.show(join);
  return screens;
}

/** Whether a document has a way of its own to the screens. */
export function opensOnline(documents: readonly UiDocument[]): boolean {
  return documents.some((d) => JSON.stringify(d).includes('"action":"online"'));
}
