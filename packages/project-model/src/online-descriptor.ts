/** The descriptor of `content.online` (online.ts): the project's Online play settings. */
import { bool, enm, int, list, num, obj, ref, scene, str, when } from './descriptor-builders';
import type { ContentBlockDescriptor } from './descriptor-types';
import { GAME_OPTION_TYPES, ONLINE_DEFAULTS, ONLINE_LIMITS } from './online';

const L = ONLINE_LIMITS;
const START = { label: 'Default', tip: 'What it is when whoever runs the server sets nothing.' };

const option = obj('*', 'Option', 'Something whoever runs a server may choose.', [
  str('id', 'Name in scripts', 'How scripts (ctx.online.option) and the server\'s settings file spell it: a lower-case letter, then lower-case letters, digits or _.', { required: true, format: 'identifier', minLength: 1, maxLength: 32, default: 'option' }),
  enm('type', 'Kind', 'What kind of value it has.', GAME_OPTION_TYPES, { required: true, default: 'switch', labels: { switch: 'On or off', number: 'Number', text: 'Text', choice: 'One of several' } }),
  str('label', 'Label', 'Its name on the host\'s screen (absent: its name in scripts).', { minLength: 1, maxLength: L.label }),
  str('help', 'What it does', 'One sentence, beside the field on the host\'s screen and above its line in the server\'s settings file.', { minLength: 1, maxLength: L.help }),
  list('choices', 'Choices', 'What can be chosen.', str('*', 'Choice', 'A choice.', { minLength: 1, maxLength: L.choice }), { required: true, when: when('type', 'choice'), minItems: 1, maxItems: L.choices, unique: true, default: ['normal'] }),
  num('min', 'Smallest', 'The smallest number it can be.', { when: when('type', 'number') }),
  num('max', 'Largest', 'The largest number it can be.', { when: when('type', 'number') }),
  bool('whole', 'Whole numbers', 'It has no fraction.', { when: when('type', 'number'), default: false }),
  bool('default', START.label, START.tip, { required: true, when: when('type', 'switch'), default: false }),
  num('default', START.label, START.tip, { required: true, when: when('type', 'number'), default: 1 }),
  str('default', START.label, START.tip, { required: true, when: when('type', 'text'), maxLength: L.text, default: '' }),
  str('default', START.label, `${START.tip} One of the choices.`, { required: true, when: when('type', 'choice'), minLength: 1, maxLength: L.choice, default: 'normal' }),
], { rules: ['smallest ≤ default ≤ largest', 'the default is one of the choices'] });

export const online: ContentBlockDescriptor = {
  key: 'online',
  label: 'Online play',
  tooltip: 'Several machines play one game: over the internet with a server of its own, or on a home network with one player hosting. The server decides what everybody shares (an object\'s Online sharing). How many can play is Players → Most players. Absent: the game is played on one machine.',
  required: false,
  value: obj('online', 'Online play', 'How the game is played online.', [
    int('port', 'Port', 'Where a server listens when its settings name no other.', { ...L.port, default: ONLINE_DEFAULTS.port }),
    int('rate', 'News per second', 'How many times a second every machine is told what changed. More is smoother and sends more.', { ...L.rate, default: ONLINE_DEFAULTS.rate }),
    bool('menu', 'Ready-made screens', 'The game shows the engine\'s screens for joining, hosting and who plays (from its title menu and its pause menu). Off: the game\'s scripts do it (ctx.online).', { default: ONLINE_DEFAULTS.menu }),
    scene('scene', 'Server starts in', 'The scene a server starts the game with, where the game itself opens on a title screen (absent: the game\'s start scenes).'),
    ref('mode', 'Server\'s start mode', 'The game mode a server starts the game with (absent: the first mode).', 'mode'),
    list('options', 'Game options', 'What whoever runs a server may choose: each is a line in the server\'s settings file and a field on the host\'s screen, and scripts read it.', option, { default: [] }),
  ]),
  ops: ['setOnline'],
};
