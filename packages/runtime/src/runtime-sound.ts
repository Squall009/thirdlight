/**
 * The runtime's sound: the audio intent log, and what the world does to what
 * is played (sound-paths.ts) for whoever plays it.
 *
 * A sound a script starts leaves with how muffled it is where it is heard
 * from (its play command's `muffled`), so that a shot behind a wall is dull
 * from its first moment. What goes on sounding is asked about again and
 * again by the page ({@link RuntimeSound.hear}), a few sounds at a time.
 * Neither is simulation state: no digest, no script reads it.
 */
import { colliderEchoOf, colliderMuffleOf, OBJECT_ACOUSTICS, soundStrengthOf, type ColliderAcousticContext, type GameplaySettings } from '@thirdlight/project-model';

import type { AudioCommand, AudioMixer } from './audio-mixer';
import { isUnder } from './parent-frame';
import { WHAT_HOLDS, type PhysicsPort3D } from './ports';
import { SEARCH_ALL, SoundPaths, type RoomEcho, type SoundHit, type SoundPoint, type SoundWorld } from './sound-paths';
import type { BehaviorVoxels, VoxelRayHit } from './voxel-api';
import { voxelWorldOf } from './voxel-bodies';

/** An ear: the view whose it is, and where. */
export interface SoundEar {
  readonly view: string;
  readonly at: SoundPoint;
}

/** What the page asks of the world for the sounds it plays. */
export interface HearAsk {
  readonly ears: readonly SoundEar[];
  /** Sounds and which of the ears hears each; `of`: the object it comes from. */
  readonly sounds: readonly { readonly at: SoundPoint; readonly ear: number; readonly of?: string }[];
}

export interface HearAnswer {
  /** The echo round each ear. */
  readonly rooms: readonly RoomEcho[];
  /** How muffled each sound is, 0–1, in the order asked. */
  readonly muffled: readonly number[];
}

export interface RuntimeSoundHost {
  readonly sim: { readonly physics3d?: PhysicsPort3D | undefined; parentOf(id: string): string | null | undefined };
  readonly players: { views(): readonly { readonly id: string }[] };
  /** Where the views and the objects are drawn (null, false: it is not there). */
  readonly drawn: {
    readCameraView(position: number[], rotation: number[], view: string): unknown;
    readInterpolated(id: string, position: number[], rotation: number[], scale: number[]): boolean;
  };
  voxels(): BehaviorVoxels;
  colliderOf(id: string): unknown;
  soundColliderOf?(id: string): { readonly collider: unknown; readonly context?: ColliderAcousticContext };
}

/** Rays round each ear per ask: every direction is looked in again about twice a second. */
const ROOM_LOOKS = 1;
/** So many rays go into the sounds one frame starts; past it only straight lines and known openings are tried. */
const PLAY_RAYS = 100;
/** Places an opening is looked for at per ask about a sound that goes on: it is asked about again soon, and looks on. */
const ASK_SEARCH = 1;
/** m of a voxel cell, and of one met where no single voxel is known (the coarse levels far away). */
const CELL = 0.5;
const COARSE = 2;
/** m a sound is over the point it is played at: a footstep is heard over the ground, not through it. */
const OVER_GROUND = 0.3;
/** m: radius of the sphere swept for object hits so a ray does not slip through a narrow seam (e.g. a 4 mm gap between closed door leaves). */
const SOUND_GAP_RADIUS = 0.025;

export class RuntimeSound {
  private readonly paths: SoundPaths;
  private readonly strength: ReturnType<typeof soundStrengthOf>;
  private readonly scratch = { p: [0, 0, 0], r: [0, 0, 0, 1], s: [1, 1, 1] };

  constructor(readonly mixer: AudioMixer, settings: GameplaySettings | undefined, private readonly host: RuntimeSoundHost) {
    this.strength = soundStrengthOf(settings);
    this.paths = new SoundPaths(this.world());
  }

  /** The audio commands since the last call, each sound with a place told how muffled it starts. */
  take(): AudioCommand[] {
    const commands = this.mixer.take();
    if (this.strength.muffling === 0 || !commands.some((c) => c.op === 'play' && c.spatial !== undefined && c.muffle === undefined)) return commands;
    const ears = this.ears();
    if (ears.length === 0) return commands;
    const before = this.paths.rays;
    return commands.map((c) => {
      if (c.op !== 'play' || c.spatial === undefined || c.muffle !== undefined) return c;
      const at = this.placeOf(c.entityId, c.position ?? [0, 0, 0]);
      const ear = at === null ? undefined : nearest(ears, at);
      if (at === null || ear === undefined || (c.spatial.distanceModel === 'linear' && Math.hypot(at[0] - ear.at[0], at[1] - ear.at[1], at[2] - ear.at[2]) >= c.spatial.maxDistance)) return c;
      const muffled = this.muffled(ear.at, at, c.entityId, this.paths.rays - before < PLAY_RAYS ? SEARCH_ALL : 0);
      return muffled > 0 ? { ...c, muffled } : c;
    });
  }

  /** What the world does to the sounds asked about, and the echo round each ear; null: the project wants neither. */
  hear(ask: HearAsk): HearAnswer | null {
    if (this.strength.muffling === 0 && this.strength.echo === 0) return null;
    return {
      rooms: ask.ears.map((e) => {
        if (this.strength.echo === 0) return { seconds: 0, level: 0, enclosed: 0, hard: 0 };
        const room = this.paths.room(e.view, e.at, ROOM_LOOKS);
        return { ...room, level: room.level * this.strength.echo };
      }),
      muffled: ask.sounds.map((s) => (this.strength.muffling === 0 || ask.ears[s.ear] === undefined ? 0 : this.muffled(ask.ears[s.ear]!.at, s.at, s.of, ASK_SEARCH))),
    };
  }

  private muffled(ear: SoundPoint, at: SoundPoint, of: string | undefined, search: number): number {
    return this.strength.muffling * this.paths.muffled(ear, [at[0], at[1] + OVER_GROUND, at[2]], of, search);
  }

  private ears(): SoundEar[] {
    return this.host.players.views().flatMap(({ id }) => {
      const { p, r } = this.scratch;
      return this.host.drawn.readCameraView(p, r, id) === null ? [] : [{ view: id, at: [p[0]!, p[1]!, p[2]!] as const }];
    });
  }

  private placeOf(entityId: string | undefined, offset: readonly [number, number, number]): SoundPoint | null {
    if (entityId === undefined) return offset;
    const { p, r, s } = this.scratch;
    if (!this.host.drawn.readInterpolated(entityId, p, r, s)) return null;
    return [p[0]! + offset[0], p[1]! + offset[1], p[2]! + offset[2]];
  }

  /** The voxel worlds and the colliders, as sound meets them. */
  private world(): SoundWorld {
    const { host } = this;
    return {
      cell: (from, along, far) => {
        const voxels = host.voxels();
        let first = null as SoundHit | null;
        for (const name of voxels.worlds()) {
          const hit: VoxelRayHit | null = voxels.world(name)?.raycast(from, along, first?.distance ?? far) ?? null;
          if (hit === null) continue;
          const a = hit.voxel === null ? undefined : voxels.materialOf(hit.voxel.material)?.acoustics;
          first = { distance: hit.distance, depth: hit.voxel === null ? COARSE : through(from, along, hit), muffle: a?.muffle ?? OBJECT_ACOUSTICS.muffle, echo: a?.echo ?? OBJECT_ACOUSTICS.echo };
        }
        return first;
      },
      object: (from, along, far, past, of) => {
        const port = host.sim.physics3d;
        if (port === undefined || (port.castSphere === undefined && port.raycast === undefined) || !(far > 0)) return null;
        const o = { x: from[0], y: from[1], z: from[2] };
        const d = { x: along[0], y: along[1], z: along[2] };
        const parentOf = (id: string): string | null | undefined => host.sim.parentOf(id);
        const acousticsOf = (id: string): { readonly muffle: number; readonly echo: number } => {
          const entry = host.soundColliderOf?.(id);
          const collider = entry !== undefined ? entry.collider : host.colliderOf(id);
          const muffle = colliderMuffleOf(collider, entry?.context);
          return { muffle, echo: muffle > 0 ? colliderEchoOf(collider) : 0 };
        };
        // A voxel world's bodies are its cells, which are met as such; what sounds is not in its own way; zero-muffle colliders neither muffle nor echo.
        const skipped = (id: string): boolean => past.has(id) || voxelWorldOf(id) !== null || (of !== undefined && (isUnder(id, of, parentOf) || isUnder(of, id, parentOf))) || acousticsOf(id).muffle === 0;
        const cast = (filter: typeof WHAT_HOLDS): { readonly entityId: string; readonly distance: number } | null =>
          port.castSphere !== undefined ? port.castSphere(o, d, SOUND_GAP_RADIUS, far, filter) : port.raycast!(o, d, far, filter);
        // Mostly nothing is there, or nothing to skip: only then is every collider asked for its name.
        let hit = past.size === 0 ? cast(WHAT_HOLDS) : null;
        if (past.size === 0 && hit === null) return null;
        if (hit === null || skipped(hit.entityId)) hit = cast({ ...WHAT_HOLDS, accept: (id) => !skipped(id) });
        if (hit === null) return null;
        past.add(hit.entityId);
        const a = acousticsOf(hit.entityId);
        return { distance: hit.distance, depth: 0, muffle: a.muffle, echo: a.echo };
      },
    };
  }
}

/** How far (m) a ray goes through the cell it meets. */
function through(from: SoundPoint, along: SoundPoint, hit: VoxelRayHit): number {
  let depth = Infinity;
  if (hit.grid === 0) {
    for (let k = 0; k < 3; k += 1) {
      const v = along[k]!;
      if (Math.abs(v) > 1e-6) depth = Math.min(depth, (hit.at[k]! + (Math.sign(v) * CELL) / 2 - from[k]!) / v - hit.distance);
    }
  } else {
    // A structure's cells are turned with it: as far as from the face it entered to the one behind (half of it where it began inside).
    const straight = Math.abs(along[0] * hit.normal[0] + along[1] * hit.normal[1] + along[2] * hit.normal[2]);
    depth = straight > 0 ? CELL / straight : CELL / 2;
  }
  return Math.max(0.02, Math.min(CELL * 1.7, depth));
}

function nearest(ears: readonly SoundEar[], at: SoundPoint): SoundEar | undefined {
  let best: SoundEar | undefined;
  let least = Infinity;
  for (const e of ears) {
    const d = Math.hypot(at[0] - e.at[0], at[1] - e.at[1], at[2] - e.at[2]);
    if (d >= least) continue;
    least = d;
    best = e;
  }
  return best;
}
