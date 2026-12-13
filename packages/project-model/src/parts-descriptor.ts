/**
 * The descriptor of the `parts` component (its own file, beside the format
 * in `parts.ts`). The registry (`descriptors.ts`) lists it with every other
 * component.
 *
 * Pure data.
 */
import { asset, bool, map, obj } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { PARTS_MAX_SLOTS } from './parts';

export const parts: ComponentDescriptor = {
  name: 'parts',
  label: 'Parts',
  tooltip: 'Parts the model wears (a chest, boots, a weapon): skinned meshes made for its rig, bound to its bones and moved by its animator. Scripts swap them with ctx.parts.',
  category: 'Animation',
  value: obj('parts', 'Parts', 'The slots and the part worn in each.', [
    map('slots', 'Slots', `Slot → the part worn there (the slot names are the game's; any part of the rig fits any slot; at most ${PARTS_MAX_SLOTS}).`, 'Slot', obj('*', 'Slot', 'The part worn in this slot.', [
      asset('asset', 'Part', 'A model whose Part for is this object\'s model (none: the slot is empty).', ['model'], { required: true, nullable: true, partOfModel: true }),
      bool('castShadow', 'Casts shadows', 'Off for small parts that need no shadow (it saves a draw a character in the shadow pass).', { default: true, omitDefault: true }),
    ]), { required: true, keyFormat: 'identifier', maxEntries: PARTS_MAX_SLOTS, default: {} }),
  ]),
  add: { kind: 'menu', value: { slots: {} } },
  handles: [],
  requiresAnyOf: { components: ['model'], reason: 'parts are worn by the object\'s model (the rig)' },
  excludes: [],
  prefab: true,
};
