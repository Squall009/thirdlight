/**
 * Places: where in a level somebody can do something. A bench is one, a
 * meeting point, a stall, a front door, a lamp to be lit. Each is an object
 * with one of the town's scripts for them, whose fields say what one does
 * there and where one stands.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { add, ahead, left, type Vec3 } from './vectors';

export interface Place {
  readonly id: string;
  /** What one does there, as people's days name it. */
  readonly what: string;
  /** So many have room, in a row across the way the place faces or in a circle, metres apart, and metres in front of it. */
  readonly people: number;
  readonly circle: boolean;
  readonly gap: number;
  readonly before: number;
  /** They look at it (a door, a shop window), not away from it (a bench). */
  readonly toward: boolean;
  /** The hours of the day it is open. */
  readonly from: number;
  readonly to: number;
  /** Another place that somebody has to be at (a stall is no use without who keeps it). */
  readonly needs: string | null;
  /** One knocks there, and it opens. */
  readonly opens: boolean;
}

/** What the fields say that are not set, by script. */
const FIELDS: Readonly<Record<string, Omit<Place, 'id'>>> = {
  'town-place': { what: 'waits', people: 1, circle: false, gap: 0.75, before: 0, toward: false, from: 0, to: 24, needs: null, opens: false },
  'town-door': { what: 'home', people: 1000, circle: false, gap: 0, before: 0.75, toward: true, from: 0, to: 24, needs: null, opens: true },
  'town-lamp': { what: 'lights', people: 1, circle: false, gap: 0, before: 0.55, toward: true, from: 18, to: 21, needs: null, opens: false },
};

/** The place an object is (null: it is none). */
export function placeOf(ctx: BehaviorContext, id: string): Place | null {
  const script = ctx.entity(id)?.get('behavior') as { behaviorId: string; values: Partial<Place> } | null | undefined;
  const fields = FIELDS[script?.behaviorId ?? ''];
  return fields === undefined ? null : { ...fields, ...script.values, opens: fields.opens, id };
}

/** Every place of the level. */
export const placesOf = (ctx: BehaviorContext): Place[] => ctx.world.withComponent('behavior').flatMap((id) => placeOf(ctx, id) ?? []);

/** Where one stands at a place, on the floor, and which way one looks. */
export interface Spot {
  readonly at: Vec3;
  readonly ahead: Vec3;
}

/** How far from the middle those in a circle stand, so that neighbours are `gap` apart. */
const outOf = ({ people, gap }: Place): number => (people < 2 ? 0 : gap / 2 / Math.sin(Math.PI / people));

/** The spot with a number (from 0) of a place. */
export function spotOf(ctx: BehaviorContext, place: Place, n: number): Spot | null {
  const here = ctx.world.worldTransform(place.id);
  if (here === undefined) return null;
  const faces = ahead(here.rotation);
  if (place.circle) {
    const out = left(faces, (n * 360) / place.people);
    return { at: add(here.position, out, outOf(place)), ahead: left(out, 180) };
  }
  const across = left(faces, 90);
  return { at: add(add(here.position, faces, place.before), across, (n - (place.people - 1) / 2) * place.gap), ahead: place.toward ? left(faces, 180) : faces };
}

/** The ground they take up at a place: who comes by rather goes round it. */
export function groundOf(ctx: BehaviorContext, place: Place): { readonly at: Vec3; readonly radius: number } | null {
  const here = ctx.world.worldTransform(place.id);
  if (here === undefined) return null;
  const out = place.circle ? outOf(place) : ((place.people - 1) * place.gap) / 2;
  return { at: add(here.position, ahead(here.rotation), place.circle ? 0 : place.before), radius: out + ROOM };
}
/** Metres somebody who stands takes up, and somebody who goes by. */
const ROOM = 0.65;
