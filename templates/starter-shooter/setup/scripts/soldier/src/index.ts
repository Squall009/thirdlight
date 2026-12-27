/**
 * The player: wounds that heal when it keeps out of the way, back on its
 * feet at the last start it came by when they do not, the sound of its
 * steps, and what the screen says of it. Its body goes with the view: its
 * shadow leans out of cover with the player and looks where they look.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { add, clamp, settle, stepOf, timeOf } from '@lib/combat';

export const properties = {
  eyes: property.entityRef(null, { tooltip: 'The camera the player looks through.' }),
  heal_after: property.number(4, { min: 0, group: 'Health', tooltip: 'Seconds without a wound before it heals.' }),
  heal_rate: property.number(28, { min: 0, group: 'Health', tooltip: 'Health a second.' }),
  stride: property.number(1.45, { min: 0.2, group: 'Steps', tooltip: 'Metres from one step to the next while walking.' }),
  step_volume: property.number(0.35, { min: 0, max: 1, group: 'Steps' }),
  step_heard: property.number(6, { min: 0, group: 'Steps', label: 'Steps heard from', tooltip: 'Metres a step carries to the ears of guards: three times as far running, a quarter crouched.' }),
  hurt_sound: property.assetRef('guard-hurt', { group: 'Sounds' }),
  step_1: property.assetRef('guard-step-1', { group: 'Sounds' }),
  step_2: property.assetRef('guard-step-2', { group: 'Sounds' }),
  step_3: property.assetRef('guard-step-3', { group: 'Sounds' }),
  step_4: property.assetRef('guard-step-4', { group: 'Sounds' }),
};

interface State {
  hurtAt: number;
  pain: number;
  walked: number;
  air: number;
  /** When it is back on its feet; 0: it is on them. */
  over: number;
  /** The start it comes back to. */
  start: string | undefined;
}
const STANCES: Readonly<Record<string, string>> = { stand: '', crouch: 'Crouched', prone: 'Lying down' };
/** Seconds the view stays dark before the player is back. */
const DARK = 1.4;
/** A start this near is the one it comes back to (metres). */
const NEAR = 2.5;

export default {
  instantiate: (): State => ({ hurtAt: -100, pain: 0, walked: 0, air: 0, over: 0, start: undefined }),
  step(s: State, ctx: BehaviorContext): void {
    const p = ctx.properties as Record<string, any>;
    const [now, dt] = [timeOf(ctx), stepOf(ctx)];
    health(s, ctx, p, now, dt);
    if (s.over > 0) return;
    const me = ctx.physics.characterState(ctx.entityId);
    if (me === undefined) return;
    if (ctx.stepIndex % 30 === 0) s.start = startNear(ctx, me.position) ?? s.start;
    follow(ctx, p.eyes, me.stance === 'prone');
    const speed = Math.hypot(me.velocity.x, me.velocity.z);
    if (me.grounded) {
      if (s.air > 0.25) {
        step(ctx, Math.min(1, 0.5 + s.air * 0.5), 0.8);
        ctx.senses.noise([me.position.x, me.position.y, me.position.z], p.step_heard * 2, 'step', ctx.entityId);
      }
      s.air = 0;
      s.walked += speed * dt;
      // Longer steps running, and none to be heard on hands and knees.
      if (s.walked > p.stride * (speed > 4 ? 1.35 : 1)) {
        s.walked = 0;
        if (me.stance !== 'prone') {
          step(ctx, p.step_volume * (me.stance === 'crouch' ? 0.35 : speed > 4 ? 1.5 : 1), 1);
          ctx.senses.noise([me.position.x, me.position.y, me.position.z], p.step_heard * (me.stance === 'crouch' ? 0.25 : speed > 4 ? 3 : 1), 'step', ctx.entityId);
        }
      }
    } else s.air += dt;
    ctx.ui.set('player.stance', STANCES[me.stance]);
  },
};

/** The body leans and looks as the view does; lying down its head is up already. */
function follow(ctx: BehaviorContext, eyes: string, lies: boolean): void {
  const body = ctx.animator(ctx.entityId);
  if (body === null) return;
  const { origin, direction } = ctx.camera.screenToRay(0.5, 0.5);
  body.set('lean', ctx.camera.get(eyes)?.lean ?? 0);
  body.setLookPoint(add(origin, direction, 20));
  body.setLookWeight(lies ? 0 : 1);
}

const startNear = (ctx: BehaviorContext, at: { x: number; z: number }): string | undefined =>
  ctx.world.withComponent('playerSpawn').find((id) => {
    const start = ctx.world.worldTransform(id).position;
    return Math.hypot(start[0] - at.x, start[2] - at.z) < NEAR;
  });

const step = (ctx: BehaviorContext, volume: number, pitch: number): number => ctx.audio.play(String(ctx.properties[`step_${ctx.random.int(1, 4)}`]), { volume: Math.min(1, volume), pitch: pitch * ctx.random.range(0.93, 1.07) });

function health(s: State, ctx: BehaviorContext, p: Record<string, any>, now: number, dt: number): void {
  const mine = ctx.health.get(ctx.entityId);
  if (mine === null) return;
  for (const e of ctx.health.events()) {
    if (e.entity !== ctx.entityId || e.type !== 'damaged') continue;
    s.hurtAt = now;
    s.pain = Math.min(1, s.pain + e.amount / 40);
    ctx.audio.play(p.hurt_sound, { volume: 0.6, pitch: ctx.random.range(0.94, 1.06) });
    ctx.camera.kick(ctx.random.range(0.6, 1.4), ctx.random.range(-1.2, 1.2), 0.3, ctx.random.range(-1, 1));
    ctx.input.rumble(Math.min(1, 0.35 + e.amount / 40), 0.4, 0.25);
  }
  if (mine.current <= 0 && s.over === 0) {
    s.over = now + DARK;
    ctx.character.setEnabled(false, ctx.entityId);
  }
  if (s.over > 0 && now >= s.over) {
    s.over = 0;
    s.pain = 0;
    ctx.health.heal(ctx.entityId, mine.max);
    ctx.character.setEnabled(true, ctx.entityId);
    ctx.character.setStance('stand', ctx.entityId);
    ctx.lifecycle.respawn(s.start, ctx.entityId);
  } else if (s.over === 0 && now - s.hurtAt > p.heal_after && mine.current < mine.max) ctx.health.heal(ctx.entityId, Math.min(p.heal_rate * dt, mine.max - mine.current));
  s.pain = settle(s.pain, 0, 0.5, dt);
  const share = mine.current / mine.max;
  ctx.ui.set('player.health', Math.round(share * 100) / 100);
  ctx.ui.set('player.hurt', Math.round(Math.min(1, s.pain + (1 - share) * 0.55) * 50) / 50);
  ctx.ui.set('player.dark', s.over === 0 ? 0 : Math.round(clamp((DARK - (s.over - now)) * 3, 0, 1) * 20) / 20);
}
