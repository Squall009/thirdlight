/**
 * A game's folder run as a server runs it: the headless simulation with
 * Node's pieces — the physics backend linked in, the compiled scripts
 * imported from the folder, the voxel worlds' jobs on worker threads and the
 * scripts' own connections over this process's sockets.
 */
import { NetHost, shippedVoxelPorts, socketTransport, startHeadlessGame, type HeadlessGame, type HeadlessGameOptions, type NetHostConfig } from '@thirdlight/game-host';
import { createPhysicsPort3D, physicsMemoryBytes3D } from '@thirdlight/physics-rapier';
import { NET_DEPLOY_FILE, parseNetDeployFile } from '@thirdlight/project-model';
import type { PoolWorker } from '@thirdlight/voxel';

import type { GameFolder } from './game-folder';

export interface RunGameOptions extends Pick<HeadlessGameOptions, 'startScene' | 'startMode' | 'saves' | 'variables' | 'onProblem' | 'actions' | 'roster' | 'online'> {
  /** Starts one voxel worker thread (absent: a game with voxel worlds is refused). */
  readonly voxelWorker?: () => PoolWorker;
  readonly log?: (line: string) => void;
}

/** Where the scripts' own connections (`ctx.net`) lead: the deploy file beside the game (absent or empty: nowhere). */
async function scriptNet(folder: GameFolder, log: (line: string) => void): Promise<NetHostConfig | null> {
  let text: string;
  try {
    text = new TextDecoder().decode(await folder.io.read(NET_DEPLOY_FILE));
  } catch {
    return null;
  }
  const file = parseNetDeployFile(text);
  for (const line of file.problems) log(line);
  return Object.keys(file.endpoints).length > 0 || file.player.length > 0 ? { addresses: file.endpoints, player: file.player } : null;
}

/** Start the game of an opened folder. Throws with a line for the operator when it cannot. */
export async function runGame(folder: GameFolder, { voxelWorker, log = () => undefined, ...o }: RunGameOptions = {}): Promise<HeadlessGame> {
  const worlds = folder.voxelWorlds;
  if (worlds.length > 0 && voxelWorker === undefined) throw new Error('this game has voxel worlds, and the server was started without its voxel workers');
  const net = await scriptNet(folder, log);
  return startHeadlessGame({
    ...o,
    content: folder.content,
    scene: folder.scene,
    io: folder.io,
    importModule: folder.importModule,
    loadPhysics3D: () => Promise.resolve({ createPhysicsPort3D: (config, signal) => createPhysicsPort3D(config, signal), physicsMemoryBytes3D }),
    ...(voxelWorker !== undefined && worlds.length > 0 ? { voxelPorts: shippedVoxelPorts({ worlds, io: folder.io, workerUrl: '', createWorker: voxelWorker }) } : {}),
    ...(net !== null ? { net: new NetHost(net, socketTransport()) } : {}),
  });
}
