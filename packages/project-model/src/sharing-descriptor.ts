/** The descriptor of the `sharing` component (sharing.ts): who decides an object in an online game. */
import { enm, obj } from './descriptor-builders';
import type { ComponentDescriptor } from './descriptor-types';
import { SHARING_WAYS } from './sharing';

export const sharing: ComponentDescriptor = {
  name: 'sharing',
  label: 'Online sharing',
  tooltip: 'Who decides this object, and what is below it, in an online game. Without it an object is shared when the game turns on it (it moves by itself, has health, can be collected, notices others, a player drives it) and is each machine\'s own otherwise. Add it to share an object only a script moves, or to leave one out.',
  category: 'Scripting',
  value: obj('sharing', 'Online sharing', 'Who decides the object.', [
    enm('by', 'Decided by', 'The server: its scripts run there, and every player sees the same object. Its player: the machine of the player who plays the character or whose script made the copy, so it answers at once; the server until then. Every machine by itself: nothing is told, its scripts run everywhere (scenery, effects).', SHARING_WAYS, { default: 'server', labels: { server: 'The server', player: 'Its player', none: 'Every machine by itself' } }),
  ]),
  add: { kind: 'menu', value: {} },
  handles: [],
  excludes: [],
  prefab: true,
};
