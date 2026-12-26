/**
 * A page's part in online play, made before its game starts: who plays at
 * it, what its machine can do (host, and find games on the local network: a
 * desktop program does both for its page), and what the engine's own screens
 * start from. A build that is not played online has none of it.
 */
import { gameOptionValues, MAX_PLAYERS, resolveOnline } from '@thirdlight/project-model';
import type { HostingPort, NetLinkConditions } from '@thirdlight/runtime';
import type { DesktopOnlineState } from '@thirdlight/shared';

import { onlineBuildOf, type GamePageManifest } from './game-content';
import type { HostOnline } from './host-online';
import { linkTransport } from './net-link';
import { socketTransport } from './net-socket';
import { serverAddresses } from './online-address';
import { PageHosting } from './online-hosting';
import { knock } from './online-port';
import { onlineSetupOf, type OnlineInit } from './online-wire';
import { pagePlayer } from './player-id';
import type { SaveStorage } from './storage';

/** What the page's entry knows of it (absent: this page plays the game on its own machine only). */
export interface PageOnlineOptions {
  /** What the game is called. */
  readonly name: string;
  /** Asks the desktop program the page runs in (absent: a browser's page, which can neither host nor look around). */
  readonly desktop?: (query: string) => Promise<DesktopOnlineState>;
  /** The server the link to this page leads to ('': the one the page came from; absent: none). */
  readonly join?: string;
}

export interface PageOnline {
  /** What the simulation starts with where it runs in a worker, which asks for the hosting. */
  readonly init: OnlineInit;
  readonly hosting: PageHosting | null;
  /** What the page's host takes; `here`: the simulation runs in this page. */
  host(here: boolean): HostOnline;
  /** The page goes. */
  dispose(): void;
}

/** (Nobody asks it: a game that cannot host is told so.) */
const NO_HOSTING: HostingPort = Object.freeze({ host: () => undefined, stop: () => undefined, find: () => undefined });

export async function pageOnline(o: PageOnlineOptions | undefined, manifest: GamePageManifest, page: { readonly storage: SaveStorage | null; readonly namespace: string; readonly link?: NetLinkConditions }): Promise<PageOnline | null> {
  if (o === undefined || manifest.online === undefined) return null;
  const online = resolveOnline(manifest.online);
  const player = await pagePlayer(page.storage, page.namespace);
  const build = onlineBuildOf(manifest);
  const at = { port: online.port, secureOnly: location.protocol === 'https:' };
  const transport = linkTransport(socketTransport(), page.link);
  const hosting = o.desktop !== undefined ? new PageHosting(o.desktop, build) : null;
  const init: OnlineInit = { ...at, build, options: gameOptionValues(online.options), canHost: hosting !== null, playerId: player.id };
  return {
    init,
    hosting,
    host: (here) => ({
      ...(here ? { setup: onlineSetupOf(init, transport, hosting ?? NO_HOSTING) } : {}),
      started: (game) => hosting?.begin(game),
      menu: !online.menu
        ? null
        : {
            game: { name: o.name, maxPlayers: Math.min(MAX_PLAYERS, manifest.players?.max ?? 1), port: online.port, keepsSaves: (manifest.saveSchema?.slots ?? 0) > 0, options: online.options },
            hosting,
            addressProblem: (address) => ((to) => (to.ok ? null : to.message))(serverAddresses(address, at)),
            knock: (address) => knock(transport, address, at),
            storage: page.storage,
            key: `${page.namespace}:online`,
            ...(o.join !== undefined ? { join: o.join !== '' ? o.join : `${location.origin}${location.pathname === '/' ? '' : location.pathname}` } : {}),
          },
    }),
    dispose: () => {
      hosting?.dispose();
      player.release();
    },
  };
}
