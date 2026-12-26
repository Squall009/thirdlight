/**
 * What the machine that decides an object tells of it beside where it is, and
 * what of the whole game the server tells: each part is read from the system
 * that owns it and put back into the same system on every other machine.
 *
 * A part is told when its mark is another one, so a mark is what a system can
 * give for free: a value, a record that is made anew on every change, or how
 * often it changed. What the other machine wrote is checked here in its form,
 * and by its system before it is applied (`checkState`, as for a save).
 */
import { CONTROLLER_STANCES } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

import { animatorToldProblem, type AnimatorTold } from '../animator';
import type { GameplayBlocks } from '../blocks';
import type { EntityFieldsSave } from '../entity-access';
import type { MaterialSaveEntry } from '../material-params';
import type { CharacterTold } from '../player-controllers';
import { entityLookOf, type EntityLook } from '../primitives';
import { isSensedTold, type SeenAs, type SensedTold } from '../senses';
import type { SocketRide } from '../sockets';
import { spriteRecordProblem, type SpriteTold } from '../sprite-system';
import { WALK_STATUSES } from '../walker-api';
import type { WalkerTold } from '../walkers';
import type { OnlineGame } from './game';
import type { ObjectPart, SharedMap, SharedPart } from './replica';
import { WireError } from './wire';

/** The state an online game keeps the same, beside where the objects are. */
export interface OnlineState {
  readonly objects: readonly ObjectPart[];
  readonly game: readonly SharedPart[];
  readonly maps: readonly SharedMap[];
}

/** A part of an object; its value as plain data where it does not say how it is written. */
function part<T>(name: string, p: { has(id: string): boolean; plain(id: string): boolean; mark(id: string): unknown; now(id: string): T; fits(v: unknown): boolean; become(id: string, v: T, late: number): void }): ObjectPart {
  return {
    name,
    has: (id) => p.has(id),
    plain: (id) => p.plain(id),
    mark: (id) => p.mark(id),
    write: (id, w) => w.json(p.now(id)),
    read: (r) => {
      const v = r.json();
      if (!p.fits(v)) throw new WireError(`not the ${name} of an object`);
      return v;
    },
    apply: (id, v, late) => p.become(id, v as T, late),
  };
}

const isText = (v: unknown): v is string => typeof v === 'string';
const isTruth = (v: unknown): v is boolean => typeof v === 'boolean';
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const areNumbers = (v: unknown, n: number): boolean => Array.isArray(v) && v.length === n && v.every(isNumber);

const isPoint = (v: unknown): boolean => isPlainObject(v) && [v['x'], v['y'], v['z'], v['yaw']].every(isNumber);
/** The way of what a character does with its hands. */
const isWay = (v: unknown): boolean => v === null || (isPlainObject(v) && [v['nr'], v['top'], v['seconds']].every(isNumber) && isPoint(v['whole']) && isPoint(v['gone']));

const isRide = (v: unknown): boolean => v === null || (isPlainObject(v) && isText(v['target']) && isText(v['node']) && areNumbers(v['position'], 3) && areNumbers(v['rotation'], 4) && areNumbers(v['scale'], 3));

function isCharacter(v: unknown): boolean {
  if (!isPlainObject(v)) return false;
  const { parkour, climbVolume, ground, stance, height, leans } = v;
  const hands = parkour === null || (isPlainObject(parkour) && isText(parkour['move']) && isText(parkour['object']) && isNumber(parkour['progress']) && isNumber(parkour['along']) && isNumber(parkour['up']));
  return hands && isWay(v['parkourWay']) && [v['enabled'], v['climbing'], v['swimming'], v['grounded']].every(isTruth) && [climbVolume, ground].every((x) => x === null || isText(x)) && (CONTROLLER_STANCES as readonly unknown[]).includes(stance) && isNumber(height) && height > 0 && (leans === null || (isPlainObject(leans) && isText(leans['on']) && isNumber(leans['x']) && isNumber(leans['z'])));
}

const isMaterialEntry = (v: unknown): boolean => isPlainObject(v) && isText(v['materialId']) && (v['values'] === undefined || isPlainObject(v['values'])) && (v['data'] === undefined || isPlainObject(v['data']));

/** Named values of the whole game, kept in a map. */
const named = (name: string, values: () => ReadonlyMap<string, unknown>, apply: (key: string, value: unknown) => void): SharedMap => ({ name, values, apply });

/** The systems the state is in. */
type StateOwners = Pick<OnlineGame, 'sim' | 'chars' | 'blocks' | 'entityAccess' | 'materials' | 'sockets' | 'animators' | 'saveStore' | 'dialogue'>;

export function onlineState(own: StateOwners): OnlineState {
  const { entityAccess, materials, sockets, animators, saveStore, dialogue } = own;
  const { controllers, walkers, senses } = own.chars;
  const { sprites } = animators;
  const prims = (): GameplayBlocks['primitives'] | undefined => own.blocks()?.primitives;
  const steps = (ms: number): number => Math.max(0, Math.round((ms / 1000) * own.sim.hz));
  // Who waits for their player is switched off by every machine itself.
  const isOff = (id: string): boolean => !controllers.has(id) && entityAccess.isOff(id);
  const isHidden = (id: string): boolean => own.blocks()?.isHidden(id) === true;
  return {
    objects: [
      part<[visible: boolean, active: boolean]>('shown', {
        has: () => true,
        plain: (id) => own.blocks()?.shownAsAuthored(id) !== false && !isOff(id),
        mark: (id) => (isHidden(id) ? 1 : 0) + (isOff(id) ? 2 : 0),
        now: (id) => [!isHidden(id), !isOff(id)],
        fits: (v) => Array.isArray(v) && v.length === 2 && v.every(isTruth),
        become: (id, [visible, active]) => {
          own.blocks()?.setVisible(id, visible);
          if (!controllers.has(id)) entityAccess.switchNow([id], active);
        },
      }),
      part<EntityFieldsSave[string]>('fields', {
        has: () => true,
        plain: (id) => entityAccess.writesOn(id) === 0,
        mark: (id) => entityAccess.writesOn(id),
        now: (id) => entityAccess.fieldsOf(id),
        fits: isPlainObject,
        become: (id, v) => {
          if (entityAccess.checkState({ [id]: v }) === null) entityAccess.follow(id, v);
        },
      }),
      part<number>('health', {
        has: (id) => prims()?.healthOf(id) != null,
        plain: (id) => prims()?.isHealthy(id) === true,
        mark: (id) => prims()?.healthOf(id)?.current,
        now: (id) => prims()!.healthOf(id)!.current,
        fits: isNumber,
        become: (id, v) => prims()?.followHealth(id, v),
      }),
      part<boolean>('collected', {
        has: (id) => prims()?.isCollectible(id) === true,
        plain: (id) => prims()?.isCollected(id) === false,
        mark: (id) => prims()?.isCollected(id),
        now: (id) => prims()?.isCollected(id) === true,
        fits: isTruth,
        become: (id, v) => prims()?.followCollected(id, v),
      }),
      part<boolean>('hitbox', {
        has: (id) => prims()?.hitboxActive(id) != null,
        plain: (id) => prims()?.hitboxActive(id) === true,
        mark: (id) => prims()?.hitboxActive(id),
        now: (id) => prims()?.hitboxActive(id) === true,
        fits: isTruth,
        become: (id, v) => void prims()?.setHitboxActive(id, v),
      }),
      part<boolean>('patrol', {
        has: (id) => prims()?.patrolOf(id) != null,
        plain: (id) => prims()?.patrolOf(id)?.active === true,
        mark: (id) => prims()?.patrolOf(id)?.active,
        now: (id) => prims()?.patrolOf(id)?.active === true,
        fits: isTruth,
        become: (id, v) => void prims()?.setPatrolActive(id, v),
      }),
      part<WalkerTold>('walker', {
        has: (id) => walkers.has(id),
        plain: (id) => walkers.tells(id)[0] === 'idle',
        mark: (id) => walkers.tells(id).join(),
        now: (id) => walkers.tells(id),
        fits: (v) => Array.isArray(v) && v.length === 2 && (WALK_STATUSES as readonly unknown[]).includes(v[0]) && (v[1] === null || areNumbers(v[1], 3)),
        become: (id, v) => walkers.follow(id, v),
      }),
      part<readonly SensedTold[]>('senses', {
        has: (id) => senses.has(id),
        plain: (id) => senses.knows(id).what.length === 0,
        mark: (id) => senses.knows(id).mark,
        now: (id) => senses.knows(id).what,
        fits: isSensedTold,
        become: (id, v) => senses.follow(id, v),
      }),
      part<SeenAs>('seenAs', {
        has: () => true,
        plain: (id) => senses.seenAs(id).join() === ',1',
        mark: (id) => senses.seenAs(id).join(),
        now: (id) => senses.seenAs(id),
        fits: (v) => Array.isArray(v) && v.length === 2 && (v[0] === null || isNumber(v[0])) && isNumber(v[1]),
        become: (id, v) => senses.followSeenAs(id, v),
      }),
      part<EntityLook | null>('look', {
        has: () => true,
        plain: (id) => (prims()?.lookOf(id) ?? null) === null,
        mark: (id) => prims()?.lookOf(id) ?? null,
        now: (id) => prims()?.lookOf(id) ?? null,
        fits: (v) => v === null || entityLookOf(v) !== null,
        become: (id, v) => void (v === null ? prims()?.clearLook(id) : prims()?.setLook(id, v)),
      }),
      part<readonly MaterialSaveEntry[]>('materials', {
        has: (id) => materials.changesOn(id) !== undefined,
        plain: (id) => materials.changesOn(id) === 0,
        mark: (id) => materials.changesOn(id),
        now: (id) => materials.valuesOn(id),
        fits: (v) => Array.isArray(v) && v.every(isMaterialEntry),
        become: (id, v) => {
          const mine = v.map((e) => ({ ...e, entityId: id }));
          if (materials.checkState(mine) === null) materials.follow(id, mine);
        },
      }),
      part<SocketRide | null>('attached', {
        has: () => true,
        plain: (id) => sockets.ridesAsAuthored(id),
        mark: (id) => sockets.rideOf(id),
        now: (id) => sockets.rideOf(id),
        fits: isRide,
        become: (id, v) => sockets.followRide(id, v),
      }),
      part<AnimatorTold>('animator', {
        has: (id) => animators.changesOn(id) !== undefined,
        plain: (id) => animators.asStarted(id),
        mark: (id) => animators.changesOn(id),
        now: (id) => animators.told(id),
        fits: (v) => animatorToldProblem(v) === null,
        become: (id, v, late) => animators.follow(id, v, steps(late)),
      }),
      part<SpriteTold>('sprite', {
        has: (id) => sprites.changesOn(id) !== undefined,
        plain: (id) => sprites.asStarted(id),
        mark: (id) => sprites.changesOn(id),
        now: (id) => sprites.told(id),
        fits: (v) => spriteRecordProblem(v) === null,
        become: (id, v, late) => sprites.follow(id, v, steps(late)),
      }),
      // One that waits for its player, or that this machine is about to move, does nothing yet.
      part<CharacterTold | null>('character', {
        has: (id) => own.sim.entities.get(id)?.componentKinds?.includes('controller') === true,
        plain: () => false,
        mark: (id) => JSON.stringify(controllers.tells(id)),
        now: (id) => controllers.tells(id),
        fits: (v) => v === null || isCharacter(v),
        become: (id, v) => {
          if (v !== null) controllers.tell(id, v);
        },
      }),
    ],
    game: [],
    maps: [
      named('counters', () => own.blocks()?.counters.now ?? new Map(), (key, value) => own.blocks()?.counters.follow(key, isNumber(value) ? value : undefined)),
      named('kept', () => saveStore, (key, value) => void (value === undefined ? saveStore.delete(key) : saveStore.set(key, value))),
      named('dialogue', () => dialogue.variablesNow(), (key, value) => dialogue.followVariable(key, value)),
    ],
  };
}
