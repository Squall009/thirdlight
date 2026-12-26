/**
 * The server of a game a player hosts: their desktop game starts this program
 * beside itself, says in messages what they chose, and hears how it goes. It
 * is the same server a dedicated one is, without a settings file and a
 * terminal; when the game that started it is gone, it ends too.
 */
import type { HostOrder, HostReport } from '@thirdlight/desktop-shell/hosting';
import { hostedServerSettings, serverGameOf } from '@thirdlight/project-model';
import type { PoolWorker } from '@thirdlight/voxel';

import { openGameFolder } from './game-folder';
import { GameServer } from './server';

/** The way to the game that started this one. */
export interface HostLink {
  tell(report: HostReport): void;
  /** `gone`: that game is no more. */
  listen(order: (o: HostOrder) => void, gone: () => void): void;
}

/** The part of Electron's utility process a server uses. */
interface ElectronPort {
  on(event: 'message', listener: (e: { data: unknown }) => void): void;
  postMessage(message: unknown): void;
}

/** The game that started this program (null: none did). */
export function hostLink(): HostLink | null {
  const { parentPort } = process as unknown as { parentPort?: ElectronPort };
  if (parentPort !== undefined && parentPort !== null) {
    return {
      tell: (r) => parentPort.postMessage(r),
      // This process ends with the one that started it.
      listen: (order) => parentPort.on('message', (e) => order(e.data as HostOrder)),
    };
  }
  if (process.send === undefined) return null;
  return {
    tell: (r) => void process.send!(r),
    listen: (order, gone) => {
      process.on('message', (m) => order(m as HostOrder));
      process.on('disconnect', gone);
    },
  };
}

/** Run what the game that started this program asks for. Resolves when it is over. */
export function runHosted(link: HostLink, gameFolder: string, voxelWorker: () => PoolWorker): Promise<void> {
  return new Promise((resolve) => {
    let started: Promise<GameServer | null> | null = null;
    const log = (line: string): void => link.tell({ op: 'log', line });
    const start = async (o: HostOrder & { op: 'start' }): Promise<GameServer | null> => {
      try {
        const game = await openGameFolder(gameFolder);
        const settings = hostedServerSettings(serverGameOf(game.content.manifest, o.name), o.settings);
        const server = await GameServer.start({ game, settings, orAnyPort: o.settings['port'] === undefined, savesFolder: o.saves, voxelWorker, log });
        link.tell({ op: 'open', port: server.port });
        void server.over.then(() => {
          link.tell({ op: 'over' });
          resolve();
        });
        return server;
      } catch (e) {
        link.tell({ op: 'failed', message: e instanceof Error ? e.message : String(e) });
        resolve();
        return null;
      }
    };
    const stop = (): void => {
      // Told to stop before it was told to start: there is nothing to wait for.
      if (started === null) return resolve();
      void started.then((server) => server?.stop('The host closed the game.'));
    };
    link.listen((order) => {
      if (order.op === 'stop') stop();
      else if (order.op === 'start') started ??= start(order);
    }, stop);
  });
}
