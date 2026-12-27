/** The descriptor of `content.players` (players.ts): the project's Players settings. */
import { bool, color, enm, int, num, obj, ref, str, when } from './descriptor-builders';
import type { ContentBlockDescriptor } from './descriptor-types';
import { DYNAMIC_SCREEN_LIMITS, FOUR_PLAYER_LAYOUTS, PLAYER_SCREEN_DEFAULTS, PLAYER_SCREEN_MODES, SCREEN_LINE_MAX_PX, THREE_PLAYER_LAYOUTS, TWO_PLAYER_LAYOUTS } from './player-screens';
import { MAX_LOCAL_PLAYERS, MAX_PLAYERS, PLAYER_ARRIVE_PLACES, PLAYER_JOIN_WAYS, PLAYER_UNPLAYED_WAYS } from './players';

const D = PLAYER_SCREEN_DEFAULTS;
const DYNAMIC = when('mode', 'dynamic');
const LAYOUTS = { sideBySide: 'Side by side', stacked: 'One above the other', quarters: 'A quarter each', firstWide: 'The first on top, the others below' };

const screen = obj('screen', 'Screen', 'How the players of one machine share its screen (absent: one picture for all of them).', [
  enm('mode', 'Pictures', "One picture for everybody at the machine, which follows the first player; a picture for each player through their own camera (a camera that follows a player's character follows each one's own); or one picture that follows the middle of them while they are together and splits while they are apart.", PLAYER_SCREEN_MODES, { default: D.mode, labels: { shared: 'One for everybody', split: 'Split screen, one each', dynamic: 'One together, split apart' } }),
  enm('two', 'Two players', 'How the screen is parted for two players. Each one\'s HUD is drawn in their part, whether they share a picture or not.', TWO_PLAYER_LAYOUTS, { default: D.two, labels: { sideBySide: LAYOUTS.sideBySide, stacked: LAYOUTS.stacked } }),
  enm('three', 'Three players', 'How the screen is parted for three players (with a quarter each, the last quarter stays empty).', THREE_PLAYER_LAYOUTS, { default: D.three, labels: LAYOUTS }),
  enm('four', 'Four players', 'How the screen is parted for four players.', FOUR_PLAYER_LAYOUTS, { default: D.four, labels: { quarters: LAYOUTS.quarters, sideBySide: LAYOUTS.sideBySide, stacked: LAYOUTS.stacked } }),
  int('line', 'Line', 'The width of the line between two pictures (0: none).', { min: 0, max: SCREEN_LINE_MAX_PX, default: D.line, unit: 'px' }),
  color('lineColor', 'Line color', 'The color of the line between the pictures.', { default: D.lineColor }),
  num('backAway', 'Backs away up to', 'How many times its own distance the camera stands back at most to keep everybody in the one picture. When that is not enough the screen splits.', { when: DYNAMIC, ...DYNAMIC_SCREEN_LIMITS.backAway, step: 0.1, unit: '×', default: D.backAway }),
  num('joinTime', 'Splits in', 'How long the screen takes to split, and to join again.', { when: DYNAMIC, ...DYNAMIC_SCREEN_LIMITS.joinTime, step: 0.1, unit: 's', default: D.joinTime }),
  bool('lineTurns', 'Line turns', 'With two players the line between the pictures lies across the way from one to the other, and turns with them. Off: it lies as set for two players.', { when: DYNAMIC, default: D.lineTurns }),
]);

export const players: ContentBlockDescriptor = {
  key: 'players',
  label: 'Players',
  tooltip: 'How many people play the game together and how they come in. Every player reads the same input actions on their own device, drives the character placed for them (its Player number) or a copy of the Character prefab and, with a split screen, looks through a view of their own. Absent: a game of one player.',
  required: false,
  value: obj('players', 'Players', 'The players the game is for.', [
    int('max', 'Most players', 'The most players in one game, every machine counted.', { required: true, min: 1, max: MAX_PLAYERS, default: 2 }),
    int('local', 'On one machine', `The most players on one machine, each on their own devices (absent: as many as the game takes, up to ${MAX_LOCAL_PLAYERS}).`, { min: 1, max: MAX_LOCAL_PLAYERS }),
    int('start', 'At the start', 'How many players are there on this machine when the game starts (0: nobody until somebody joins).', { min: 0, max: MAX_LOCAL_PLAYERS, default: 1 }),
    enm('join', 'Others join', 'How further players come in on this machine: with a press on a gamepad nobody plays with, or only when a script or a menu says so (ctx.players.join).', PLAYER_JOIN_WAYS, { default: 'press', labels: { press: 'By pressing a button', script: 'By script or menu' } }),
    str('joinAction', 'Join action', 'The input action whose press joins on a device nobody plays with (absent: a gamepad\'s Start button).', { format: 'identifier', minLength: 1, maxLength: 32 }),
    ref('character', 'Character', 'The prefab a joining player plays as when no character is placed for them (its root has a player controller).', 'prefab'),
    enm('arrive', 'Appears', 'Where a player who joins appears: beside a player who is already there, or at the active player spawn.', PLAYER_ARRIVE_PLACES, { default: 'beside', labels: { beside: 'Beside another player', spawn: 'At the player spawn' } }),
    enm('unplayed', 'Nobody plays it', 'What a placed character does while its player is not in the game: it is not there either, or it stands where it is and scripts can move it (a companion the game plays until a friend joins).', PLAYER_UNPLAYED_WAYS, { default: 'away', labels: { away: 'It is not in the game', stay: 'It stays, scripts can move it' } }),
    screen,
  ], { rules: ['on one machine ≤ most players', 'at the start ≤ on one machine'] }),
  ops: ['setPlayers'],
};
