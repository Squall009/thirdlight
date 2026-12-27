/**
 * How a guard does what it has in mind: where its rifle points and its eyes
 * look, how it fires, reloads and strikes, its steps, its visor and its
 * voice.
 */
import { add, clamp, dot, feetOf, from, hunts, length, marks, playersOf, scattered, shoot, strike, turned, unit, walled, type Vec3 } from '@lib/guards';

import type { Guard } from './state';

/** Its eyes over the floor: upright, and on its knee. */
export const EYES = 1.66;
export const KNEELING = 1.12;
/** Its hands are over what they do for so long (seconds): the length of the clip. */
const RELOADS = 2.1;
const STRIKES = 0.6;
/** When the butt lands, how far it reaches, and how long before the next one. */
const LANDS = 0.2;
const REACHES = 2.1;
export const STRIKE_AGAIN = 1.5;
/** Metres between two steps that are heard, walking and running. */
const STRIDE = [0.75, 1.25] as const;
/** Nobody of its own side is this near to the line it fires along (metres). */
const CLEAR = 0.6;
/** How far a shot and a step carry to the ears of others (metres); half as far on its knee, twice as far running. */
const SHOT_HEARD = 45;
const STEP_HEARD = 6;

/** What the upper half of it does over how it stands and goes. */
export const plays = ({ ctx }: Guard, clip: string, fade: number): void => void ctx.animator(ctx.entityId)?.play(clip, fade, 1);
export const sounds = ({ ctx }: Guard, id: string, volume: number, pitch = 1): number => ctx.audio.play(id, { entityId: ctx.entityId, volume, pitch: pitch * ctx.random.range(0.95, 1.05), refDistance: 4, maxDistance: 60 });

/** Says something to the others: a chirp, and the words on the screen. */
export function says(g: Guard, words: string, sound?: string): void {
  const { s, ctx, p, now } = g;
  sounds(g, sound ?? String(p[`word_${ctx.random.int(1, 3)}`]), 0.55);
  if (words === '' || !p.words) return;
  s.said = words;
  s.saidAt = now;
  ctx.ui.set('guards.who', ctx.entity(ctx.entityId)?.get('object')?.name as string);
  ctx.ui.set('guards.word', words);
}
/** Seconds the words stay on the screen. */
const STAYS = 1.7;

/** Whether its hands are free: it neither reloads nor strikes. */
export const ready = ({ s, now }: Guard): boolean => now > s.reloads && now > s.struck + STRIKES;

export function reloads(g: Guard): void {
  if (!ready(g) || g.s.rounds === g.p.magazine) return;
  g.s.reloads = g.now + RELOADS;
  g.s.rounds = g.p.magazine;
  g.s.left = 0;
  plays(g, 'Reload', 0.12);
}

/** Swings the butt round at somebody close by; it lands a moment later. */
export function swings(g: Guard, at: string): void {
  g.s.struck = g.now;
  g.s.strikes = at;
  plays(g, 'Strike', 0.06);
  sounds(g, g.p.swing_sound, 0.6, 0.85);
}
function lands(g: Guard): void {
  const { ctx, s, p, at, dt } = g;
  const since = g.now - s.struck;
  if (since < LANDS || since >= LANDS + dt) return;
  const foe = ctx.senses.of(ctx.entityId, s.strikes);
  if (foe === null) return;
  const eye = add(at, [0, 1.4, 0]);
  const hit = strike(ctx, eye, unit(from(eye, add(foe.at, [0, (foe.height > 0 ? foe.height : 1.8) * 0.67, 0]))), REACHES, p.strike, ctx.entityId, (who) => !hunts(ctx, ctx.entityId, who));
  if (hit?.hurt) sounds(g, p.strike_sound, 0.8);
}

// ---- eyes and rifle -----------------------------------------------------------------------------

/** Every step: how it stands, where it looks and where the rifle points. */
export function holds(g: Guard): void {
  const { s, ctx, now } = g;
  const legs = ctx.animator(ctx.entityId);
  const aims = s.aims && s.mark !== null;
  legs?.set('low', s.low);
  legs?.set('aiming', aims);
  ctx.senses.crouch(ctx.entityId, s.low ? KNEELING + 0.12 : null);
  if (aims) ctx.walker.face(ctx.entityId, s.mark);
  const looks = aims ? s.mark : s.glance;
  legs?.setLookWeight(looks === null ? 0 : 1);
  if (looks !== null) legs?.setLookPoint(looks);
  if (s.said !== '' && now - s.saidAt > STAYS) {
    if (ctx.ui.get('guards.word') === s.said) ctx.ui.set('guards.word', '');
    s.said = '';
  }
  lands(g);
}

/** Takes aim at a point; the rifle comes after it as fast as arms do. */
export function aimsAt(g: Guard, point: Vec3): void {
  const { s, now, dt } = g;
  if (!s.aims) s.aimedAt = now;
  s.aims = true;
  const off = s.mark === null ? null : from(s.mark, point);
  const far = off === null ? 0 : length(off);
  // Six metres a second and a third of what is missing: it follows somebody who runs, a little late.
  s.mark = off === null || far < 0.02 || far > 12 ? point : add(s.mark, off, clamp(((6 + far * 5) * dt) / far, 0, 1));
}
export const lowers = ({ s }: Guard): void => void (s.aims = false);

/** One round, if the rifle is up, points there and nobody of its own side is in between. `wild`: degrees it misses by on top. */
export function fires(g: Guard, wild: number): boolean {
  const { s, ctx, p, now } = g;
  const me = ctx.entityId;
  const rifle = p.rifle === null ? undefined : ctx.world.worldTransform(p.rifle);
  if (s.mark === null || rifle === undefined || now < s.next || !ready(g) || now - s.jolted < 0.3) return false;
  if (s.rounds === 0) {
    reloads(g);
    return false;
  }
  const muzzle = add(rifle.position, turned(rifle.rotation, p.muzzle));
  const line = from(muzzle, s.mark);
  const way = unit(line);
  if (dot(way, turned(rifle.rotation, [0, 0, 1])) < 0.96) return false;
  if (inTheWay(g, muzzle, line) || walled(ctx, muzzle, add(muzzle, way, Math.min(1.6, length(line))))) {
    s.next = now + 0.12;
    return false;
  }
  if (s.left === 0) {
    s.left = p.burst;
    ctx.senses.noise(muzzle, SHOT_HEARD, 'shot', me);
  }
  s.left -= 1;
  s.rounds -= 1;
  if (s.left === 0) s.bursts += 1;
  s.next = now + (s.left === 0 ? p.pause * ctx.random.range(0.7, 1.4) : 60 / p.rate);
  const out = scattered(way, p.spread + wild, ctx.random);
  plays(g, 'Fire', 0.02);
  ctx.effects.play('guard-flash', { position: [...muzzle], params: { out: way } });
  ctx.audio.play(p.shot_sound, { entityId: me, volume: 0.75, pitch: ctx.random.range(0.88, 0.95), refDistance: 6, maxDistance: 90 });
  // What it is not after stops its bullets and is none the worse for it.
  const hit = shoot(ctx, { origin: muzzle, way: out, damage: p.damage, range: 70, muzzle, by: me, spares: (who) => !hunts(ctx, me, who) });
  if (hit !== null && p.marks) marks(ctx, hit, p[ctx.random.chance(0.5) ? 'chip_1' : 'chip_2']);
  return true;
}

/** Whether somebody it is not after stands near the line it would fire along: one of its own side, or somebody who has nothing to do with it. */
function inTheWay({ ctx }: Guard, muzzle: Vec3, line: Vec3): boolean {
  const far = length(line);
  const way = unit(line);
  return [...playersOf(ctx), ...ctx.world.withComponent('characterBody')].some((id) => {
    const feet = id === ctx.entityId ? null : feetOf(ctx, id);
    if (feet === null) return false;
    const along = dot(from(muzzle, feet), way);
    if (along < 0.3 || along > far) return false;
    const [x, y, z] = from(feet, add(muzzle, way, along));
    return Math.hypot(x, z) < CLEAR && y > 0 && y < 2 && (ctx.health.get(id)?.current ?? 1) > 0 && !hunts(ctx, ctx.entityId, id);
  });
}

// ---- steps and visor ----------------------------------------------------------------------------

/** Its steps, for the players' ears and those of the other side. */
export function steps(g: Guard): void {
  const { s, ctx, p, dt, at } = g;
  const speed = ctx.walker.get(ctx.entityId)?.speed ?? 0;
  const runs = speed > 2.6;
  s.walked += speed * dt;
  if (s.walked < STRIDE[runs ? 1 : 0]) return;
  s.walked = 0;
  ctx.audio.play(String(p[`step_${ctx.random.int(1, 4)}`]), { entityId: ctx.entityId, volume: runs ? 0.8 : 0.4, pitch: ctx.random.range(0.8, 0.92), refDistance: 2.5, maxDistance: 32 });
  ctx.senses.noise(at, STEP_HEARD * (s.low ? 0.5 : runs ? 2 : 1), 'step', ctx.entityId);
}

/** What the lamp over its eyes says: that it is off, that it knows of nothing, that it wonders, that it fights. */
export const [OFF, CALM, WONDERS, FIGHTS] = [0, 1, 2, 3];
/** The colours of those who are after the players, and of those who are on their side. */
const LAMPS = { against: ['#111111', '#35d07a', '#ffb02e', '#ff3b26'], beside: ['#111111', '#2f7dff', '#6fc3ff', '#d8ecff'] } as const;

export function lamp({ s, ctx, p }: Guard, what: number): void {
  const to = LAMPS[ctx.entity(ctx.entityId)?.get('senses')?.players === false ? 'beside' : 'against'][what];
  if (s.colour === to || p.visor === null) return;
  s.colour = to;
  ctx.look.set(p.visor, { emissive: to, emissiveIntensity: what === OFF ? 0 : 4, tint: to });
}
