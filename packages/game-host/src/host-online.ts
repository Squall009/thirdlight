/**
 * Online play around a running game: the page's host shows the engine's own
 * screens over it (`online-menu`), drawn by a layer of their own above the
 * project's documents, and the project's own ways to them are the `online`
 * action of a button, else what the engine adds to the menus the game has.
 */
import type { UiDocument } from '@thirdlight/project-model';
import type { OnlineControl, OnlineSetup, Runtime } from '@thirdlight/runtime';

import { styleNode, type HostDom, type HostDomNode } from './dom';
import { OnlineMenu, type OnlineMenuDeps } from './online-menu';
import { onlineDocuments, onlineReference } from './online-menu-docs';
import { createUiLayer, type UiLayerDeps } from './ui-layer';

/** What a page gives its host for a game that is played online. */
export interface HostOnline {
  /** The game's part where the simulation runs in this page (absent: it runs in a worker, which has it). */
  readonly setup?: OnlineSetup;
  /** The game runs: what the page's machine does for it is told from here on. */
  readonly started?: (game: OnlineControl) => void;
  /** The engine's own screens (null: the game has its own, over `ctx.online`); `join`: they open at the start, with this address. */
  readonly menu: (Pick<OnlineMenuDeps, 'game' | 'hosting' | 'addressProblem' | 'knock' | 'storage' | 'key'> & { readonly join?: string }) | null;
}

export interface HostOnlineParts {
  readonly dom: HostDom;
  readonly container: HostDomNode;
  /** What the project's own documents are drawn with: its themes, pictures, fonts and sounds, and the pad's keyboard. */
  readonly drawn: Omit<UiLayerDeps, 'dom' | 'container' | 'documents' | 'queueEvent' | 'engineAction' | 'flowValues'>;
  readonly runtime: () => Runtime | null;
  readonly turned: () => void;
  readonly entered: () => void;
  readonly over: () => void;
}

/** The screens over a game (null: it has none of the engine's). */
export function createHostOnline(o: HostOnline | undefined, parts: HostOnlineParts): OnlineMenu | null {
  const { menu } = o ?? {};
  const { dom, container, drawn, runtime } = parts;
  if (menu === undefined || menu === null || runtime()?.online == null) return null;
  const place = dom.createElement('div');
  place.setAttribute?.('data-tl-online', '');
  // Over the project's documents and the engine's pause panel; what is in it takes the pointer itself.
  styleNode(place, 'position:fixed;inset:0;pointer-events:none;z-index:7');
  container.appendChild(place);
  const { join, ...own } = menu;
  const screens = new OnlineMenu({
    ...own,
    layer: (hooks) => {
      const layer = createUiLayer({ ...drawn, dom, container: place, documents: onlineDocuments(drawn.themes), reference: onlineReference, engineAction: () => undefined, ...hooks });
      return {
        showScreen: (id) => layer.showScreen(id),
        setHud: (ids) => layer.setHud(ids),
        frame: () => layer.frame(),
        handleEdges: (edges) => layer.handleEdges(edges),
        hitTargets: () => layer.hitTargets(),
        click: (key) => layer.click(key),
        dispose: () => {
          layer.dispose();
          place.remove();
        },
      };
    },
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
