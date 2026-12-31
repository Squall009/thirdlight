/** How the runtime's voxel worlds are wired to the runtime that owns them. */
import { voxelWorkersOf } from '@thirdlight/project-model';
import { pageVoxelWorkers } from '@thirdlight/voxel';
import type { RuntimeArgs } from './runtime-args';
import { RuntimeVoxels } from './voxel-worlds';
import { modelBoundsBox, propLightShape } from './prop-light-shape';
import { WorldPlace, worldTransformOf } from './world-transform';
import type { RuntimeSim } from './runtime-sim';
import type { RuntimeFaults } from './runtime-faults';
import type { RuntimeCharacters } from './runtime-characters';
import type { RuntimeViews } from './views';
import type { EntityAccess } from './entity-access';
import type { PlayerControllers } from './player-controllers';
import type { RuntimeOnline } from './runtime-online';
import type { RuntimePlayers } from './runtime-players';
import type { EnvironmentDirector } from './environment-director';

/** What the voxel worlds read of the runtime they run in. */
export interface RuntimeVoxelsOwner {
  readonly views: RuntimeViews;
  readonly sim: RuntimeSim;
  readonly controllers: PlayerControllers;
  readonly players: RuntimePlayers;
  readonly online: RuntimeOnline | null;
  readonly chars: RuntimeCharacters;
  readonly entityAccess: EntityAccess;
  readonly faults: RuntimeFaults;
  /** The environment's blend (the winds scripts set). */
  readonly environment: EnvironmentDirector;
}

/** The runtime's voxel worlds, reading the camera, the bodies, the props and the portals of the runtime that owns them. */
export function runtimeVoxels(args: RuntimeArgs, rt: RuntimeVoxelsOwner): RuntimeVoxels {
  // The project's voxel worker cap: the pools of the worlds this thread opens lease from its budget.
  if (args.voxels !== undefined) pageVoxelWorkers.setLimit(voxelWorkersOf(args.settings));
  const parentOf = (id: string): string | null | undefined => rt.sim.parentOf(id);
  return new RuntimeVoxels(args.voxels ?? null, args.physics3d, {
    // Worlds stream around where the first player's camera looks (its target, else itself), else around their objects.
    cameras: () => rt.views.looks((id) => rt.sim.curr.get(id)?.position),
    positionOf: (id) => rt.sim.curr.get(id)?.position,
    characters: () => rt.controllers.ids,
    // Every player goes where they like, whoever the camera follows. What other machines' players stand on is loaded there, and on the server.
    keepsRound: (id) => rt.players.belongsTo(id).player !== null && (rt.controllers.driven(id) || rt.online?.guest !== true),
    // The last step's displacement over its length (a placement reads as a jump, which the lead points ignore).
    velocityOf: (id) => {
      const a = rt.sim.prev.get(id)?.position;
      const b = rt.sim.curr.get(id)?.position;
      if (a === undefined || b === undefined) return undefined;
      const hz = rt.sim.hz;
      return [(b[0]! - a[0]!) * hz, (b[1]! - a[1]!) * hz, (b[2]! - a[2]!) * hz];
    },
    loose: (id) => rt.chars.bodies.has(id),
    worldTransform: (id) => worldTransformOf(id, rt.sim.curr, parentOf),
    worldPlace: (id) => {
      const place = new WorldPlace(id);
      return () => place.now(rt.sim.curr, parentOf);
    },
    propShape: (id, components, world) => propLightShape(id, components, world, rt.chars.colliders.ctx, args.modelBounds)?.shape ?? null,
    stampBox: (components, world) => modelBoundsBox(components, world, args.modelBounds),
    portalOpen: (id) => rt.entityAccess.portalOpen(id),
    windBlend: () => rt.environment.windView(),
    activeScene: () => rt.environment.activeScene(),
    warn: (message) => rt.faults.log('thirdlight.runtime:voxels', 'warn', message),
    problem: (code, message) => rt.faults.problem(code, message),
  });
}
