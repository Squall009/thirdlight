/**
 * The key a timeline's track gets where the playhead stands: what most such
 * keys say, from what the track's object is and shows now, to be changed in
 * the key inspector after. A string says why the track can have none yet.
 */
import type { SpriteSheet, TimelineKey, TimelineTrack } from '@thirdlight/project-model';

import type { TimelineEntityLike } from './TimelineDocument';

export interface NewKeySources {
  /** The timeline's binding slots, in order. */
  readonly slots: readonly { readonly name: string }[];
  /** The object a slot stands for (none: unbound, or not in an open scene). */
  bound(slot: string | undefined): TimelineEntityLike | undefined;
  /** A sprite sheet read so far. */
  sheet(sheetId: string): SpriteSheet | undefined;
  readonly firstSound: string | null;
  readonly effects: readonly { readonly id: string }[];
  readonly actions: readonly string[];
  readonly modes: readonly string[];
}

export const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** The way an object faces (degrees about +Y) from its rotation. */
export const facingOf = (q: readonly number[]): number => round3((2 * Math.atan2(q[1] ?? 0, q[3] ?? 1) * 180) / Math.PI);
/** Whether an object is a player character (a Character controller: the character track moves it, not a transform track). */
export const isCharacter = (e: TimelineEntityLike | undefined): boolean => e?.components['controller'] !== undefined;

/** What an object shows of a sprite sheet (null: it has no sprite), and whether an animator says what it plays. */
export function spriteOf(e: TimelineEntityLike | undefined): { sheetId: string; animation?: string; frame?: string; animated: boolean } | null {
  const sprite = e?.components['sprite'] as { sheet?: unknown; animation?: string; frame?: string } | undefined;
  if (typeof sprite?.sheet !== 'string') return null;
  return {
    sheetId: sprite.sheet,
    ...(sprite.animation !== undefined ? { animation: sprite.animation } : {}),
    ...(sprite.frame !== undefined ? { frame: sprite.frame } : {}),
    animated: e?.components['animator'] !== undefined,
  };
}

export function newKey(t: TimelineTrack, time: number, from: NewKeySources): TimelineKey | string {
  switch (t.type) {
    case 'camera':
      return from.slots.length > 0 ? { time, camera: from.slots[0]!.name } : 'add a slot bound to a virtual camera first';
    case 'transform': {
      const e = from.bound(t.target);
      if (e === undefined) return 'bind the track\'s slot to an object first';
      return { time, position: [e.position[0] ?? 0, e.position[1] ?? 0, e.position[2] ?? 0], rotation: [e.rotation[0] ?? 0, e.rotation[1] ?? 0, e.rotation[2] ?? 0, e.rotation[3] ?? 1] };
    }
    case 'animator':
      return { time, kind: 'set', name: 'speed', value: 1 };
    case 'sprite': {
      const shown = spriteOf(from.bound(t.target));
      if (shown === null) return 'bind the track\'s slot to an object with a sprite first';
      // What an animator plays stays its own: a key may still turn the figure.
      if (shown.animated) return { time, direction: 'front' };
      if (shown.frame !== undefined) return { time, frame: shown.frame };
      const animation = shown.animation ?? from.sheet(shown.sheetId)?.animations[0]?.name;
      return animation === undefined ? 'the sprite\'s sheet has no animations yet' : { time, animation };
    }
    case 'audio':
      return from.firstSound !== null ? { time, kind: 'music', asset: from.firstSound, fade: 1 } : { time, kind: 'release' };
    case 'dialogue':
      return { time, dialogue: 'dialogue' };
    case 'effect':
      return from.effects.length > 0 ? { time, effect: from.effects[0]!.id } : 'the project has no effects';
    case 'activation':
      return { time, active: false };
    case 'signal':
      return { time, name: 'cue' };
    case 'fade':
      return { time, value: 1 };
    case 'letterbox':
      return { time, value: 0.12 };
    case 'wait':
      return { time, action: from.actions[0] ?? 'confirm' };
    case 'material':
      return { time, value: 0 };
    case 'materialSwap':
      // Every slot back to the object's own material until one is picked.
      return { time, materials: { '*': null } };
    case 'environment':
      return { time, preset: 'preset' };
    case 'mode':
      return from.modes.length > 0 ? { time, mode: from.modes[0]! } : 'the project has no game modes';
    case 'character': {
      // The first key puts it where it stands; later ones walk it there (moved with the key's position).
      const e = from.bound(t.target);
      if (!isCharacter(e)) return 'bind the track\'s slot to a player character (an object with a Character controller) first';
      return { time, mode: t.keys.length === 0 ? 'place' : 'walk', position: [round3(e!.position[0] ?? 0), round3(e!.position[1] ?? 0), round3(e!.position[2] ?? 0)], facing: facingOf(e!.rotation) };
    }
  }
}
