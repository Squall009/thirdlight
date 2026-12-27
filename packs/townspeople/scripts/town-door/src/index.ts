/**
 * A front door people live behind. It opens to whoever knocks, on either
 * side, and shuts behind them; while it is dark and somebody is home its house
 * has light in the windows. The object is the doorway: its middle on the
 * floor, facing out. The leaf (the door itself, turned about its own origin)
 * and what keeps others out while it is shut (a collider) are other objects.
 */
import type { BehaviorContext, BehaviorMessage } from '@thirdlight/runtime';

import { TELL, add, ahead, between, everySo, far, hourOf, left, over, playersOf, stepOf, timeOf, type Vec3 } from '@lib/town';

export const properties = {
  leaf: property.entityRef(null, { tooltip: 'The object that swings open.' }),
  shuts: property.entityRef(null, { label: 'Keeps others out', tooltip: 'An object with a collider in the doorway: it is switched off while the door is open.' }),
  dark: property.entityRef(null, { label: 'In front of a wall', tooltip: 'What one sees in the doorway of a house that is solid behind it, while the door is open.' }),
  opens: property.number(100, { min: -170, max: 170, label: 'Opens by', tooltip: 'Degrees; less than 0 the other way.' }),
  house: property.entityRef(null, { group: 'Light', tooltip: 'What glows while somebody is home and it is dark: a model whose material has a glow map with its windows.' }),
  pane: property.entityRef(null, { group: 'Light', label: 'And this', tooltip: 'The door itself, when it has a window of its own.' }),
  light: property.string('#ffc678', { group: 'Light' }),
  lit_from: property.number(18, { min: 0, max: 24, step: 0.5, group: 'Light', label: 'Light from' }),
  lit_until: property.number(23, { min: 0, max: 24, step: 0.5, group: 'Light', label: 'Light until' }),
  sound: property.assetRef('town-door-sound', { group: 'Sound' }),
};

interface State {
  /** Who wants through, since when, and whether to come out. */
  readonly through: Map<string, { readonly since: number; readonly out: boolean }>;
  /** Who is on their way through, and whether there is room behind it (null: it has not been open yet). */
  goes: string;
  room: boolean | null;
  /** How far it is open, from 0 to 1, and how its leaf stood at first. */
  open: number;
  rests: { readonly rotation: readonly number[]; readonly scale: readonly number[] } | null;
  within: number;
  lit: boolean | null;
}

/** Seconds it takes to open, and those after which it no longer waits for somebody. */
const SWINGS = 0.55;
const WAITS = 9;
/** It does not shut on a player who is as near as this. */
const NEAR = 1.4;
/** Metres before it and behind it that have to be free to get through. */
const [BEFORE, BEHIND] = [0.3, 0.9];

export default {
  instantiate: (): State => ({ through: new Map(), goes: '', room: null, open: 0, rests: null, within: 0, lit: null }),

  onMessage(s: State, e: BehaviorMessage, ctx: BehaviorContext): void {
    if (e.name === TELL.knocks) {
      if (s.open === 0) ctx.audio.play(String(ctx.properties.sound), { entityId: ctx.entityId, volume: 0.5, pitch: ctx.random.range(0.92, 1.08), refDistance: 3, maxDistance: 30 });
      s.through.set(e.from, { since: timeOf(ctx), out: e.value === 'out' });
    } else if (e.name === TELL.through) s.through.delete(e.from);
    else if (e.name === TELL.within) s.within = Number(e.value);
  },

  step(s: State, ctx: BehaviorContext): void {
    lights(s, ctx);
    if (s.through.size === 0 && s.open === 0) return;
    for (const [who, { since }] of s.through) if (timeOf(ctx) - since > WAITS) s.through.delete(who);
    const here = ctx.world.worldTransform(ctx.entityId).position;
    const wide = s.through.size > 0 || playersOf(ctx).some((id) => far(ctx.world.worldTransform(id)?.position ?? [Infinity, 0, 0], here) < NEAR) || isBlocked(ctx, here);
    const open = Math.max(0, Math.min(1, s.open + ((wide ? 1 : -1) * stepOf(ctx)) / SWINGS));
    if (open === 1) lets(s, ctx);
    if (open === s.open) return;
    if (s.open === 0 || open === 0) {
      s.room ??= hasRoom(ctx);
      ctx.entity(String(ctx.properties.shuts))?.set('object', { active: open === 0 });
      if (!s.room) ctx.entity(String(ctx.properties.dark))?.set('object', { visible: open > 0 });
    }
    s.open = open;
    swings(s, ctx);
  },
};

/** One at a time, and those who come out first. */
function lets(s: State, ctx: BehaviorContext): void {
  if (s.through.size === 0 || !everySo(ctx, 10)) return;
  if (!s.through.has(s.goes)) [[s.goes]] = [...s.through].sort(([, a], [, b]) => Number(b.out) - Number(a.out) || a.since - b.since);
  ctx.messages.send(TELL.opened, s.room, s.goes);
}

/** Whether one gets through: a solid house has its wall right behind the door. */
function hasRoom(ctx: BehaviorContext): boolean {
  const { position, rotation } = ctx.world.worldTransform(ctx.entityId);
  const out = ahead(rotation);
  const { leaf, shuts } = ctx.properties;
  const hit = ctx.physics.raycast(over(add(position, out, BEFORE), 0.9), left(out, 180), BEFORE + BEHIND, { exclude: [leaf, shuts].filter((id) => id !== null).map(String) });
  return hit === null || ctx.world.withComponent('characterBody').includes(hit.entityId);
}

/** Somebody or something is in the doorway. */
function isBlocked(ctx: BehaviorContext, here: Vec3): boolean {
  const { leaf, shuts, house } = ctx.properties;
  return ctx.physics.overlapSphere(over(here, 0.9), 0.4).some((id) => id !== leaf && id !== shuts && id !== house && id !== ctx.entityId);
}

function swings(s: State, ctx: BehaviorContext): void {
  const leaf = ctx.entity(String(ctx.properties.leaf));
  if (leaf === null) return;
  s.rests ??= leaf.get('transform') as State['rests'];
  // Quickly at first, and gently to its stop.
  const turn = (Number(ctx.properties.opens) * (1 - (1 - s.open) ** 2) * Math.PI) / 180;
  const { rotation: [x, y, z, w], scale } = s.rests;
  // Into a wall it cannot swing. One that swings away from who stands before it gets narrower for them, and so does this one.
  if (!s.room) return void leaf.set('transform', { scale: [scale[0] * Math.max(0.04, Math.cos(turn)), scale[1], scale[2]] });
  const [sin, cos] = [Math.sin(turn / 2), Math.cos(turn / 2)];
  leaf.set('transform', { rotation: [x * cos - z * sin, y * cos + w * sin, z * cos + x * sin, w * cos - y * sin] });
}

function lights(s: State, ctx: BehaviorContext): void {
  const { house, pane, light, lit_from, lit_until } = ctx.properties;
  const hour = hourOf(ctx);
  if (house === null || hour === null) return;
  const lit = s.within > 0 && between(hour, Number(lit_from), Number(lit_until));
  if (lit === s.lit) return;
  s.lit = lit;
  for (const id of [house, pane]) if (id !== null) ctx.look.set(String(id), { emissive: lit ? String(light) : '#000000', emissiveIntensity: lit ? 1.6 : 0 });
}
