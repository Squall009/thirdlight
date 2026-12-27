/**
 * What a bullet does to what it hits: sparks, splinters or dust, a sound and
 * a hole, for each kind of surface. The tag of the object says which kind it
 * is; one without a tag is stone, and a guard's armour is metal that keeps
 * no hole. Change a surface here and every weapon does it (the guards of the
 * depot have their own Marks of bullets switched off).
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, ownerOf, playerOf } from '@lib/combat';

export const properties = {
  stone_effect: property.string('guard-dust', { group: 'Stone (no tag)', label: 'Effect', tooltip: 'The effect at the spot; it goes out from the surface.' }),
  stone_sound: property.assetRef('guard-chip-1', { group: 'Stone (no tag)', label: 'Sound' }),
  stone_other: property.assetRef('guard-chip-2', { group: 'Stone (no tag)', label: 'Another sound' }),
  stone_hole: property.number(1.2, { min: 0, max: 10, group: 'Stone (no tag)', label: 'Size of the hole', tooltip: '0: no hole stays.' }),
  metal_effect: property.string('guard-sparks', { group: 'Metal', label: 'Effect' }),
  metal_sound: property.assetRef('hit-metal-1', { group: 'Metal', label: 'Sound' }),
  metal_other: property.assetRef('hit-metal-2', { group: 'Metal', label: 'Another sound' }),
  metal_hole: property.number(0.75, { min: 0, max: 10, group: 'Metal', label: 'Size of the hole' }),
  wood_effect: property.string('hit-wood', { group: 'Wood', label: 'Effect' }),
  wood_sound: property.assetRef('hit-wood-1', { group: 'Wood', label: 'Sound' }),
  wood_other: property.assetRef('hit-wood-2', { group: 'Wood', label: 'Another sound' }),
  wood_hole: property.number(0.9, { min: 0, max: 10, group: 'Wood', label: 'Size of the hole' }),
  soft_effect: property.string('hit-soft', { group: 'Soft', label: 'Effect' }),
  soft_sound: property.assetRef('hit-soft', { group: 'Soft', label: 'Sound' }),
  soft_other: property.assetRef('hit-soft', { group: 'Soft', label: 'Another sound' }),
  soft_hole: property.number(0.6, { min: 0, max: 10, group: 'Soft', label: 'Size of the hole' }),
};

/** The kinds that have a tag. */
const TAGGED = ['metal', 'wood', 'soft'] as const;
/** Seconds a hole stays. */
const STAYS = 90;

export default {
  step(_state: unknown, ctx: BehaviorContext): void {
    const p = ctx.properties as Record<string, any>;
    for (const m of ctx.messages.received(TELL.struck)) {
      const [entityId, ...numbers] = String(m.value).split(' ');
      const [x, y, z, out, up, along] = numbers.map(Number);
      const who = ownerOf(ctx, entityId, 'characterBody');
      if (entityId === playerOf(ctx)) continue;
      const kind = who !== null ? 'metal' : (TAGGED.find((tag) => ctx.tags.has(entityId, ctx.tags.mask(tag))) ?? 'stone');
      const position: [number, number, number] = [x, y, z];
      const normal: [number, number, number] = [out, up, along];
      ctx.effects.play(p[`${kind}_effect`], { position, params: { out: normal } });
      ctx.audio.play(p[ctx.random.chance(0.5) ? `${kind}_sound` : `${kind}_other`], { position, volume: 0.9, pitch: ctx.random.range(0.92, 1.1), refDistance: 3, maxDistance: 60 });
      const hole = p[`${kind}_hole`];
      // A hole stays where it is while they move.
      if (hole > 0 && who === null) ctx.decals.spawn('guard-hole', { position, normal, angle: ctx.random.range(0, 360), scale: hole * ctx.random.range(0.85, 1.2), lifetime: STAYS, entityId });
    }
  },
};
