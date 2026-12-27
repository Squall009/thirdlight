/** The player's life: wounds that are felt and heal, and another start when nothing is left. */
import { clamp, settle } from '@lib/guards';

import { plays, sounds, type Gun } from './gun';

/** Seconds without a wound before it heals. */
const HEALS_AFTER = 4;
/** Seconds somebody who is down lies there, and how long before the end of that the screen is dark. */
const LIES = 1.8;
const DARK = 0.4;

/** How dark the screen is while the player is down (0–1). */
export const dark = ({ s, now }: Gun): number => (s.over === 0 ? 0 : clamp(1 - (s.over - now - DARK) / DARK, 0, 1));

/** Looks after them. True while they are on their feet. */
export function lives(gun: Gun): boolean {
  const { s, ctx, p, player, who, now, dt } = gun;
  const life = ctx.health.get(who);
  const me = ctx.physics.characterState(who)!;
  s.start ??= [me.position.x, me.position.y, me.position.z];
  s.pain = settle(s.pain, 0, 0.5, dt);
  if (life === null) return true;
  for (const e of ctx.health.events()) {
    if (e.entity !== who || e.type !== 'damaged') continue;
    s.hurtAt = now;
    s.pain = Math.min(1, s.pain + e.amount / (0.4 * life.max));
    plays(gun, 'Hit');
    sounds(gun, p.hurt_sound, 0.6);
    player.camera.kick(ctx.random.range(0.3, 0.8), ctx.random.range(-0.6, 0.6), 0.3);
  }
  if (life.current > 0 && s.over === 0) {
    if (now - s.hurtAt > HEALS_AFTER && life.current < life.max && p.heals > 0) ctx.health.heal(who, Math.min(p.heals * dt, life.max - life.current));
    return true;
  }
  if (!p.starts_again) return false;
  if (s.over === 0) {
    s.over = now + LIES;
    s.loads = s.raised = 0;
    ctx.character.setEnabled(false, who);
    ctx.animator(s.body)?.set('down', true);
  } else if (now >= s.over) {
    s.over = s.pain = 0;
    s.rounds = p.magazine;
    ctx.health.heal(who, life.max);
    ctx.character.setEnabled(true, who);
    ctx.animator(s.body)?.set('down', false);
    if (!ctx.lifecycle.respawn(undefined, who)) ctx.character.place(s.start, undefined, who);
  }
  return false;
}
