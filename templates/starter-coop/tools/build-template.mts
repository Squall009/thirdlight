/**
 * The co-op starter template: a short course for two to four players, at one machine on one picture that splits when
 * they part, or online. One holds the gate open for the other, two ways open each other's bridges, and a lift waits for
 * everybody. Alone it can be played too. Its rules are four small scripts.
 *
 * What a new project gets comes from two places:
 * - `thirdlight/` and `assets/` (the project as a new one starts, in the current storage and schema versions; change it
 *   by opening a project made from the template and copying its files back): the first camera, the lights and the
 *   character (the 2D starter's file, `assets/Character.glb` links to it);
 * - `setup/pack.json` (a pack of asset files, scripts and ordinary commands, run once the project exists): the players'
 *   settings, the controls, the animator, the HUD, the scripts, and every object of the course (`course.mts`).
 *
 * This script draws the floor's picture, works out the sounds and writes the setup. Re-running it gives the same bytes.
 * The course is played from start to end by `tests/integration/players/coop-starter.test.ts`, and parts of it by the
 * test of the same name for online games: a change of the course may need one there.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-coop/tools/build-template.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-coop-setup.mjs \
 *     && node node_modules/.cache/tl-starter-coop-setup.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DEFAULT_INPUT_3D } from '@thirdlight/project-model';

import { COIN_COUNT, course, courseMaterials, START } from './course.mts';
import { arrived, coin, plateDown } from './sounds.mts';
import { clipsOf, floorTiles, LOOK, packAsset, type Command } from '../../starter-motion/tools/pieces.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-coop');
const TEMPLATE = 'starter-coop';
const SCENE = 'scene-main';
const CHARACTER = 'starter-character';
/** What everybody plays as. */
const PLAYER = 'player';

/** How fast somebody runs with the stick pushed all the way (m/s). */
const RUN = 4.6;

/* --------------------------------------------------------- movement --- */

/** Standing, walking and running by the speed, and the way through the air. */
function animator(): Command {
  const clips = clipsOf(CHARACTER, readFileSync(join(ROOT, 'assets', 'Character.glb')));
  const clip = (name: string): unknown => {
    const found = clips.get(name);
    if (found === undefined) throw new Error(`the character has no clip "${name}"`);
    return found;
  };
  const state = (id: string, name: string, motion: unknown, position: readonly [number, number], loop = true): Record<string, unknown> => ({ id, name, motion, speed: 1, loop, position });
  const when = (parameter: string, op: string, value?: number): Record<string, unknown> => ({ parameter, op, ...(value !== undefined ? { value } : {}) });
  return {
    op: 'setAnimator',
    args: {
      controller: {
        controllerId: PLAYER,
        name: 'Player',
        parameters: [{ name: 'speed', type: 'float', default: 0 }, { name: 'grounded', type: 'bool', default: true }, { name: 'velocityY', type: 'float', default: 0 }],
        states: [
          state('on-foot', 'On foot', { kind: 'blend1d', parameter: 'speed', children: [[0, 'Idle'], [1.8, 'Walk'], [RUN, 'Run']].map(([threshold, name]) => ({ threshold, clip: clip(name as string) })) }, [180, 40]),
          state('jump', 'Jump', { kind: 'clip', clip: clip('Jump') }, [420, 40], false),
          state('airborne', 'Airborne', { kind: 'clip', clip: clip('Airborne') }, [420, 160]),
          state('land', 'Land', { kind: 'clip', clip: clip('Land') }, [180, 160], false),
        ],
        transitions: [
          { from: 'on-foot', to: 'jump', conditions: [when('grounded', 'false'), when('velocityY', 'greater', 1)], duration: 0.06 },
          { from: 'on-foot', to: 'airborne', conditions: [when('grounded', 'false')], duration: 0.15 },
          { from: 'jump', to: 'airborne', conditions: [when('velocityY', 'less', 0)], duration: 0.2 },
          { from: 'jump', to: 'on-foot', conditions: [when('grounded', 'true')], duration: 0.12 },
          { from: 'airborne', to: 'on-foot', conditions: [when('grounded', 'true'), when('speed', 'greater', 0.3)], duration: 0.12 },
          { from: 'airborne', to: 'land', conditions: [when('grounded', 'true')], duration: 0.06 },
          { from: 'land', to: 'jump', conditions: [when('grounded', 'false')], duration: 0.06 },
          { from: 'land', to: 'on-foot', conditions: [when('speed', 'greater', 0.3)], duration: 0.12 },
          { from: 'land', to: 'on-foot', conditions: [], exitTime: 0.9, duration: 0.12 },
        ],
        entry: 'on-foot',
        events: [],
      },
    },
  };
}

/** Moving and jumping, and a button to join with and one to leave. Nobody needs a second set of keys: everybody has these on a device of their own. */
const INPUT: Command = {
  op: 'setInput',
  args: {
    input: {
      actions: [
        ...DEFAULT_INPUT_3D.actions.filter((a) => !['run', 'attack', 'interact'].includes(a.name)),
        { name: 'join', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 9 }, { kind: 'key', code: 'Enter' }] },
        { name: 'leave', type: 'button', map: 'gameplay', bindings: [{ kind: 'gamepadButton', button: 8 }, { kind: 'key', code: 'KeyL' }] },
      ],
    },
  },
};

const PEOPLE: Command[] = [
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: 'Player', keepLoaded: true, model: { asset: { assetId: CHARACTER } }, transform: { position: START },
      components: { controller: { walkSpeed: RUN, jumpSpeed: 7 }, animator: { controller: PLAYER } },
    },
    ref: 'player',
  },
  { op: 'setBehaviorProperties', args: { entityId: '$ref:player', behaviorId: 'player', values: {} } },
  { op: 'createPrefab', args: { prefabId: PLAYER, displayName: 'Player', sourceEntityId: '$ref:player' } },
  // Everybody beside the first one plays as a copy of the first one's character.
  { op: 'setPlayers', args: { players: { max: 4, joinAction: 'join', character: PLAYER, screen: { mode: 'dynamic', backAway: 1.4, line: 6, lineColor: '#12181f' } } } },
  // One camera for all of them: it looks the same way all the time, so the picture does not turn when it splits.
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'group', name: 'Follow camera', transform: { position: [START[0], 7, START[2] + 9] },
      components: { virtualCamera: { rig: 'follow', target: '$ref:player', targetOffset: [0, 0.3, 0], distance: 11, pitch: 38, yaw: 0, fovY: 45, damping: 0.15, occlusion: 'none', priority: 10 } },
    },
  },
];

/* ---------------------------------------------------------- screen --- */

const CHIP = { background: '#12181fd9', radius: 8, color: '#ffffff' } as const;

/** Hangs over something in the world, in the picture of whoever's it is. */
const over = (entity: unknown, up: number): Record<string, unknown> => ({ pivot: [0.5, 1], worldAnchor: { entity, offset: [0, up, 0] } });

/**
 * What is on the screen. Each player has the first document in their own part of it, with their own values (`me`: from
 * the script on their character, or for them from another). The second is there once, with everybody's (`team`: from the
 * course's script), and the third lies over all when they are through.
 */
const SCREENS: Command[] = [
  {
    uiDocumentId: 'mine',
    name: 'Each player\'s HUD',
    perPlayer: true,
    // In everybody's own corner of the screen.
    mirror: true,
    root: {
      type: 'panel', stretch: 'both', children: [
        {
          type: 'stack', anchor: [0, 0], offset: [16, 16], gap: 2, css: { ...CHIP, padding: [8, 14, 8, 14] }, children: [
            { type: 'text', text: '', content: { bind: 'me.name' }, css: { fontSize: 20, bold: true } },
            { type: 'text', text: 'Coins {me.coins}', css: { fontSize: 16 } },
          ],
        },
        { type: 'text', text: '', content: { bind: 'me.number' }, ...over('$ref:player', 1.1), css: { fontSize: 24, bold: true, textShadow: '#000000' } },
        { type: 'text', text: '', content: { bind: 'me.sign.text' }, visible: { bind: 'me.sign' }, size: [330, null], ...over({ bind: 'me.sign.at' }, 0), css: { ...CHIP, padding: [8, 14, 8, 14], fontSize: 17, align: 'center' } },
        { type: 'text', text: '{team.lift}', wrap: false, visible: { bind: 'team.lift' }, ...over('$ref:lift', 2.8), css: { ...CHIP, padding: [8, 14, 8, 14], fontSize: 17 } },
      ],
    },
  },
  {
    uiDocumentId: 'ours',
    name: 'Everybody\'s HUD',
    perPlayer: false,
    root: {
      type: 'panel', stretch: 'both', children: [
        {
          type: 'stack', direction: 'row', anchor: [0.5, 0], offset: [0, 16], gap: 14, css: { ...CHIP, padding: [8, 14, 8, 14] }, children: [
            { type: 'text', text: '{team.time}', css: { fontSize: 20, bold: true } },
            { type: 'text', text: `{team.coins} of ${COIN_COUNT}`, css: { fontSize: 20, color: '#ffd76a' } },
          ],
        },
      ],
    },
  },
  {
    uiDocumentId: 'done',
    name: 'Everybody is there',
    modal: true,
    layer: 5,
    initialFocus: 'again',
    root: {
      type: 'stack', anchor: [0.5, 0.5], pivot: [0.5, 0.5], gap: 12, align: 'center', css: { background: '#12181ff2', radius: 14, padding: 32, color: '#ffffff' }, children: [
        { type: 'text', text: 'Everybody is there!', css: { fontSize: 32, bold: true } },
        { type: 'text', text: `{team.time}, with {team.coins} of ${COIN_COUNT} coins`, css: { fontSize: 18, color: '#ffd76a' } },
        { type: 'button', id: 'again', text: 'Once more', size: [220, 48], css: { background: '#2f5d8f', radius: 8, fontSize: 18, color: '#ffffff', align: 'center' }, onClick: { do: 'event', name: 'again' } },
      ],
    },
  },
].map((document) => ({ op: 'setUiDocument', args: { document } }));

/* ------------------------------------------------------------- main --- */

async function main(): Promise<void> {
  const made = [
    ['floor-tiles', 'texture', 'Floor tiles', 'floor.ktx2', await floorTiles()],
    ['coin', 'audio', 'Coin', 'coin.wav', coin()],
    ['plate', 'audio', 'Plate', 'plate.wav', plateDown()],
    ['arrived', 'audio', 'Arrived', 'arrived.wav', arrived()],
  ] as const;
  for (const [, , , file, bytes] of made) writeFileSync(join(ROOT, 'setup', 'assets', file), bytes);
  const assets = made.map((m) => packAsset(...m));

  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Co-op starter setup',
    description: 'What the co-op starter makes by commands once a project exists: the players’ settings with one picture that splits, the controls, the animator, the HUD, the course with its plates, gates, bridges and lift, its four scripts and three sounds, and the scene’s sky.',
    folder: 'assets/course',
    assets,
    scripts: [['course', 'Course'], ['plate', 'Plate'], ['player', 'Player'], ['sign', 'Sign']].map(([behaviorId, displayName]) => ({ behaviorId, displayName, files: ['src/index.ts'] })),
    commands: [
      animator(),
      INPUT,
      ...courseMaterials('floor-tiles'),
      ...PEOPLE,
      ...course(),
      ...SCREENS,
      { op: 'setShell', args: { shell: { hud: ['mine', 'ours'] } } },
      { op: 'setOnline', args: { online: {} } },
      { op: 'setEventCues', args: { cues: [{ on: 'event', name: 'collected', assetId: 'coin', volume: 0.5 }, { on: 'event', name: 'enter', assetId: 'plate', volume: 0.6 }, { on: 'signal', name: 'done', assetId: 'arrived', volume: 0.7 }] } },
      LOOK,
    ],
  };
  writeFileSync(join(ROOT, 'setup', 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`setup: ${assets.length} files (${assets.reduce((n, a) => n + a.bytes, 0)} B), ${pack.commands.length} commands`);
}

await main();
