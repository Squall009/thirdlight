/**
 * A street lamp. Somebody whose day has `lights` in it comes in the evening
 * and lights it; where nobody does it goes on by itself, later. In the morning
 * it goes out. Whoever lights it stands before it, as it faces.
 */
import type { BehaviorContext, BehaviorMessage } from '@thirdlight/runtime';

import { TELL, between, hourOf, stepOf } from '@lib/town';

export const properties = {
  light: property.entityRef(null, { tooltip: 'The light it gives.' }),
  glass: property.entityRef(null, { tooltip: 'What glows.' }),
  brightness: property.number(22, { min: 0, tooltip: 'How bright its light is.' }),
  colour: property.string('#ffc88c'),
  from: property.number(18, { min: 0, max: 24, step: 0.25, group: 'Hours', label: 'Can be lit from' }),
  to: property.number(21, { min: 0, max: 24, step: 0.25, group: 'Hours', label: 'Goes on by itself at' }),
  out: property.number(6, { min: 0, max: 24, step: 0.25, group: 'Hours', label: 'Goes out at' }),
  sound: property.assetRef('town-lamp-sound', { group: 'Sound' }),
};

interface State {
  lit: boolean | null;
  /** How bright it is, from 0 to 1. */
  bright: number;
}

/** Seconds it takes to come up. */
const RISES = 0.8;

export default {
  instantiate: (): State => ({ lit: null, bright: 0 }),

  onMessage(s: State, e: BehaviorMessage, ctx: BehaviorContext): void {
    if (e.name !== TELL.done || s.lit === true) return;
    ctx.audio.play(String(ctx.properties.sound), { entityId: ctx.entityId, volume: 0.5, pitch: ctx.random.range(0.92, 1.08), refDistance: 3, maxDistance: 30 });
    turns(s, ctx, true);
  },

  step(s: State, ctx: BehaviorContext): void {
    const hour = hourOf(ctx);
    if (hour === null) return;
    const { to, out } = ctx.properties;
    const night = between(hour, Number(to), Number(out));
    const first = s.lit === null;
    // From the hour it can be lit on until that at which it goes on by itself only somebody who comes by lights it.
    if (first || (night ? !s.lit : s.lit && between(hour, Number(out), 12))) turns(s, ctx, night);
    const goal = s.lit ? 1 : 0;
    if (s.bright === goal && !first) return;
    const more = first ? 1 : stepOf(ctx) / RISES;
    s.bright = s.lit ? Math.min(1, s.bright + more) : Math.max(0, s.bright - more);
    shines(s, ctx);
  },
};

function turns(s: State, ctx: BehaviorContext, on: boolean): void {
  s.lit = on;
  // One that burns needs nobody to light it.
  ctx.messages.send(TELL.opens, !on);
}

function shines(s: State, ctx: BehaviorContext): void {
  const { light, glass, brightness, colour } = ctx.properties;
  if (light !== null) ctx.entity(String(light))?.set('light', { intensity: Number(brightness) * s.bright });
  if (glass !== null) ctx.look.set(String(glass), { emissive: String(colour), emissiveIntensity: 3 * s.bright });
}
