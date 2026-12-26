/** The descriptor of `content.players` (players.ts): the project's Players settings. */
import { enm, int, obj, ref, str } from './descriptor-builders';
import type { ContentBlockDescriptor } from './descriptor-types';
import { MAX_LOCAL_PLAYERS, MAX_PLAYERS, PLAYER_ARRIVE_PLACES, PLAYER_JOIN_WAYS, PLAYER_UNPLAYED_WAYS } from './players';

export const players: ContentBlockDescriptor = {
  key: 'players',
  label: 'Players',
  tooltip: 'How many people play the game together and how they come in. Every player reads the same input actions on their own device and drives the character placed for them (its Player number) or a copy of the Character prefab. Absent: a game of one player.',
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
  ], { rules: ['on one machine ≤ most players', 'at the start ≤ on one machine'] }),
  ops: ['setPlayers'],
};
