/**
 * A training gun: it swings to and fro until it sees the player, takes a
 * moment to be sure, then fires bursts at the part of the player it can see.
 * So a head round a corner is a far smaller mark than somebody standing in
 * the doorway. Its eye says what it is about to do: green, amber, red.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, add, bodyOf, clamp, from, hits, length, look, meets, playerOf, scattered, score, shoot, stepOf, times, timeOf, toward, turn, turned, turnTo, unit, type Quat, type Vec3 } from '@lib/combat';

export const properties = {
  group: property.string('sentries', { tooltip: 'When all of a group are down, the course opens the way on.' }),
  foot: property.entityRef(null, { tooltip: 'What it stands on: its bullets pass it.' }),
  eye: property.entityRef(null, { tooltip: 'The lamp in its front.' }),
  health: property.number(60, { min: 1, tooltip: 'How much damage it takes.' }),
  range: property.number(24, { min: 1, group: 'Sight', tooltip: 'Metres it sees.' }),
  field: property.number(70, { min: 5, max: 180, group: 'Sight', tooltip: 'Degrees to each side of where it points.' }),
  notice: property.number(0.7, { min: 0, group: 'Sight', tooltip: 'Seconds until it fires at a player it sees whole; the less it sees, the longer.' }),
  swing: property.number(35, { min: 0, max: 180, group: 'Sight', tooltip: 'Degrees it swings to each side while it sees nobody.' }),
  damage: property.number(8, { min: 0, group: 'Fire' }),
  burst: property.number(4, { min: 1, step: 1, group: 'Fire', tooltip: 'Rounds in one go.' }),
  rate: property.number(420, { min: 1, group: 'Fire', label: 'Rounds a minute' }),
  pause: property.number(1.1, { min: 0, group: 'Fire', tooltip: 'Seconds between bursts.' }),
  spread: property.number(1.5, { min: 0, max: 20, group: 'Fire', tooltip: 'Degrees it may miss by.' }),
  alert_sound: property.assetRef('sentry-alert', { group: 'Sounds', tooltip: 'It has seen somebody.' }),
  shot_sound: property.assetRef('sentry-shot', { group: 'Sounds' }),
  down_sound: property.assetRef('sentry-down', { group: 'Sounds' }),
};

interface State {
  /** How its head stands on its foot at rest, and in the world. */
  rest: Quat | null;
  frame: Quat;
  health: number;
  /** Where it points: degrees from straight ahead, to the side and down. */
  yaw: number;
  pitch: number;
  /** How sure it is that somebody is there: at 1 it fires. */
  sure: number;
  /** The part of the player it aims at, when it last saw it, and how much of the player it sees. */
  mark: Vec3 | null;
  seenAt: number;
  share: number;
  next: number;
  left: number;
  colour: string;
}
/** Where its lens and its muzzle are on the head. */
const LENS: Vec3 = [0, 0.095, 0.34];
const MUZZLE: Vec3 = [0, -0.016, 0.83];
/** It looks around this many steps apart; seeing costs rays. */
const LOOKS = 6;
/** Seconds it keeps its aim where it last saw the player. */
const REMEMBERS = 2.5;
const [GREEN, AMBER, RED, DARK] = ['#35d07a', '#ffb02e', '#ff3b26', '#111111'];

export default {
  instantiate: (_prepared: unknown, it: { properties: Readonly<Record<string, unknown>> }): State => ({ rest: null, frame: null, health: Number(it.properties.health), yaw: 0, pitch: 0, sure: 0, mark: null, seenAt: -100, share: 0, next: 0, left: 0, colour: '' }),

  step(s: State, ctx: BehaviorContext): void {
    const p = ctx.properties as Record<string, any>;
    if (ctx.phase === 'transform') {
      if (s.rest !== null) turnTo(ctx, times(s.rest, turn(s.pitch, s.yaw, 0)));
      return;
    }
    if (s.rest === null) {
      s.rest = ctx.world.transform(ctx.entityId).rotation;
      s.frame = ctx.world.worldTransform(ctx.entityId).rotation;
      ctx.messages.send(TELL.there, p.group);
    }
    const [now, dt] = [timeOf(ctx), stepOf(ctx)];
    if (s.health <= 0) {
      // Shut down: the barrel sinks.
      s.pitch = toward(s.pitch, 24, 60 * dt);
      return;
    }
    if (wounds(s, ctx, p)) return;
    if (ctx.stepIndex % LOOKS === 0) sight(s, ctx, p, now);
    const sees = s.share > 0 && now - s.seenAt < 0.1;
    if (sees && s.sure === 0) ctx.audio.play(p.alert_sound, { entityId: ctx.entityId, volume: 0.7, refDistance: 4, maxDistance: 50 });
    s.sure = clamp(s.sure + (sees ? (dt / Math.max(0.05, p.notice)) * (0.4 + 0.6 * s.share) : -dt * 0.4), 0, 1);
    aim(s, ctx, p, now, dt);
    if (sees && s.sure >= 1) fire(s, ctx, p, now);
    colour(s, ctx, p, s.sure >= 1 ? RED : s.sure > 0 ? AMBER : GREEN);
  },
};

/** Takes what hit it; true when that was the end of it. */
function wounds(s: State, ctx: BehaviorContext, p: Record<string, any>): boolean {
  const { bullets, shot, blow } = hits(ctx);
  if (shot + blow === 0) return false;
  s.health -= shot + blow;
  score(ctx, s.health <= 0, bullets);
  // It knows where that came from.
  s.sure = Math.max(s.sure, 0.6);
  if (s.health > 0) return false;
  ctx.messages.send(TELL.down, p.group);
  ctx.effects.play('hit-metal', { entityId: ctx.entityId, position: [0, 0.14, 0], params: { out: [0, 1, 0] } });
  ctx.audio.play(p.down_sound, { entityId: ctx.entityId, volume: 0.8, refDistance: 4, maxDistance: 50 });
  colour(s, ctx, p, DARK);
  return true;
}

/** Looks for the player: near enough, before it, and not hidden. */
function sight(s: State, ctx: BehaviorContext, p: Record<string, any>, now: number): void {
  s.share = 0;
  const player = playerOf(ctx);
  const body = player === undefined ? null : bodyOf(ctx, player);
  if (body === null || (ctx.health.get(player)?.current ?? 1) <= 0) return;
  const pose = ctx.world.worldTransform(ctx.entityId);
  const eye = add(pose.position, turned(pose.rotation, LENS));
  const line = from(eye, body.eyes);
  const ahead = turned(pose.rotation, [0, 0, 1]);
  const away = unit(line);
  if (length(line) > p.range || ahead[0] * away[0] + ahead[1] * away[1] + ahead[2] * away[2] < Math.cos((p.field * Math.PI) / 180)) return;
  const { share, at } = look(ctx, eye, body, [ctx.entityId, p.foot, player]);
  if (share === 0) return;
  s.share = share;
  s.mark = at;
  s.seenAt = now;
}

/** Turns to where the player is or was, or swings to and fro. */
function aim(s: State, ctx: BehaviorContext, p: Record<string, any>, now: number, dt: number): void {
  let [yaw, pitch] = [Math.sin(now * 0.7) * p.swing, 3];
  if (s.mark !== null && now - s.seenAt < REMEMBERS) {
    const [x, y, z, w] = s.frame;
    const way = turned([-x, -y, -z, w], from(add(ctx.world.worldTransform(ctx.entityId).position, [0, MUZZLE[1], 0]), s.mark));
    yaw = (Math.atan2(way[0], way[2]) * 180) / Math.PI;
    pitch = (-Math.atan2(way[1], Math.hypot(way[0], way[2])) * 180) / Math.PI;
  }
  const most = (s.sure > 0 ? 130 : 40) * dt;
  s.yaw = toward(s.yaw, yaw, most);
  s.pitch = toward(s.pitch, clamp(pitch, -30, 30), most);
}

function fire(s: State, ctx: BehaviorContext, p: Record<string, any>, now: number): void {
  if (now < s.next) return;
  if (s.left === 0) s.left = p.burst;
  s.left -= 1;
  s.next = now + (s.left === 0 ? p.pause * ctx.random.range(0.8, 1.3) : 60 / p.rate);
  const pose = ctx.world.worldTransform(ctx.entityId);
  const muzzle = add(pose.position, turned(pose.rotation, MUZZLE));
  const way = scattered(turned(pose.rotation, [0, 0, 1]), p.spread, ctx.random);
  const player = playerOf(ctx);
  const body = bodyOf(ctx, player);
  const met = body === null ? null : meets(muzzle, way, body);
  ctx.effects.play('gun-flash', { position: [...muzzle], params: { out: way } });
  ctx.audio.play(p.shot_sound, { entityId: ctx.entityId, volume: 0.8, pitch: ctx.random.range(0.95, 1.05), refDistance: 5, maxDistance: 70 });
  const came = shoot(ctx, { origin: muzzle, way, damage: p.damage, range: 60, muzzle, past: [ctx.entityId, p.foot, player], ...(met !== null ? { until: met.distance } : {}) });
  if (met !== null && came >= met.distance - 0.01) ctx.health.damage(player, p.damage * (met.head ? 1.5 : 1), ctx.entityId);
}

function colour(s: State, ctx: BehaviorContext, p: Record<string, any>, to: string): void {
  if (s.colour === to || p.eye === null) return;
  s.colour = to;
  ctx.look.set(p.eye, { emissive: to, emissiveIntensity: to === DARK ? 0 : 4, tint: to });
}
