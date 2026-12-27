/**
 * The street starter template: a street with a square, full of people with a
 * day of their own and animals to walk into, crates and barrels to run
 * through, and a ramp from which barrels roll into the crowd. No game rules.
 *
 * What a new project gets comes from three places:
 * - `thirdlight/` (the project as a new one starts, in the current storage and
 *   schema versions; change it by opening a project made from the template and
 *   copying its files back): the first camera and the lights;
 * - the Townspeople pack (`packs/townspeople`, named in `template.json`): the
 *   character with every movement, the people's scripts, their animator, and
 *   the prefabs of people and places;
 * - `setup/pack.json` (a pack of asset files, a script and ordinary commands,
 *   run after it): the animals, houses and things, their pictures and sounds,
 *   the player's and the animals' animators (`animators.mts`), the controls,
 *   the screen's text, the light of day and night (`daylight.mts`), the
 *   player's script, every object of the street (`street.mts`), and who lives
 *   there and does what (`town.mts`).
 *
 * This script makes the models, the pictures and the sounds and writes the
 * setup. Re-running it gives the same bytes. The street is played by
 * `tests/integration/street/street.test.ts`: a change of it may need one there.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-street/tools/build-template.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-street-setup.mjs \
 *     && node node_modules/.cache/tl-starter-street-setup.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DEFAULT_INPUT_3D } from '@thirdlight/project-model';

import { cow, dog, hen } from './animals.mts';
import { animalAnimator, playerAnimator } from './animators.mts';
import { DAYLIGHT } from './daylight.mts';
import { FIRECRACKER } from './firecracker.mts';
import { doorModel, houseModel, houses, housesGlow } from './houses.mts';
import { ball, boards, crate, hides, setts, slabs, things } from './pictures.mts';
import { ballKnock, bang, barrelKnock, crateKnock } from './sounds.mts';
import { BALL, BARREL, HOUSE_LIST, street } from './street.mts';
import { ballModel, barrelModel, stall } from './things.mts';
import { town } from './town.mts';
import { CHARACTER } from '../../../packs/townspeople/tools/pieces.mts';
import { clipsOf, packAsset, plain, upperBody, type Command, type PackAsset } from '../../starter-motion/tools/pieces.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-street');
const TEMPLATE = 'starter-street';
/** The Townspeople pack's files. */
const PEOPLE = resolve('packs', 'townspeople', 'assets');

/** The 3D controls, a look with the mouse or the right stick, and the keys of the street. */
const INPUT: Command = {
  op: 'setInput',
  args: {
    input: {
      actions: [
        ...DEFAULT_INPUT_3D.actions,
        { name: 'look', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'pointerDelta' }, { kind: 'gamepadStick', x: 2, y: 3 }] },
        { name: 'shove', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyE' }, { kind: 'gamepadButton', button: 2 }] },
        { name: 'throw', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyF' }, { kind: 'gamepadButton', button: 1 }] },
        { name: 'time', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyT' }, { kind: 'gamepadButton', button: 13 }] },
        { name: 'barrels', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyB' }, { kind: 'gamepadButton', button: 3 }] },
        { name: 'again', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyR' }, { kind: 'gamepadButton', button: 8 }] },
      ],
      cursor: { gameplay: 'locked' },
    },
  },
};

const line = (text: string, color = '#c9d4e0', more: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'text', text, css: { fontSize: 14, color, ...more } });
/** What the last bump was, the keys, and what the colours of the suits mean. */
const HUD: Command = {
  op: 'setUiDocument',
  args: {
    document: {
      uiDocumentId: 'hud',
      name: 'HUD',
      root: {
        type: 'panel',
        stretch: 'both',
        children: [
          {
            type: 'stack',
            anchor: [0, 0],
            offset: [16, 16],
            gap: 4,
            css: { background: '#12181fd9', padding: [10, 14, 10, 14], radius: 8, color: '#ffffff' },
            children: [
              line('{run}: run, {shove}: shove', '#ffffff', { fontSize: 18, bold: true }),
              line('{throw}: throw a firecracker, {time}: let time pass'),
              line('{barrels}: {barrelsDo}, {again}: start again'),
              line('Yellow: looks out and makes room', '#f2c652'),
              line('Black: guards, and stands firm', '#a9b4c0'),
              line('Last bump: {bump}'),
            ],
          },
        ],
      },
    },
  },
};

const SUITS: readonly (readonly [materialId: string, name: string, color: string])[] = [
  ['suit-blue', 'Suit: the player', '#2f6fd0'],
  ['suit-yellow', 'Suit: looks out', '#dcac38'],
  ['suit-red', 'Suit: on their way', '#b9483a'],
  ['suit-green', 'Suit: green', '#6f9468'],
  ['suit-purple', 'Suit: purple', '#7d6d96'],
  ['suit-brown', 'Suit: brown', '#94785c'],
  ['suit-orange', 'Suit: child', '#d9813f'],
  ['suit-white', 'Suit: stall keeper', '#ddd8cc'],
  ['suit-black', 'Suit: guard', '#2c2f36'],
  ['firecracker', 'Firecracker', '#c8322a'],
];

async function main(): Promise<void> {
  const file = (name: string): string => join(ROOT, 'setup', 'assets', name);
  const assets: PackAsset[] = [];
  const listed = (assetId: string, kind: PackAsset['kind'], displayName: string, name: string, bytes: Uint8Array): void => void assets.push(packAsset(assetId, kind, displayName, name, bytes));
  const add = (assetId: string, kind: PackAsset['kind'], displayName: string, name: string, bytes: Uint8Array): void => {
    writeFileSync(file(name), bytes);
    listed(assetId, kind, displayName, name, bytes);
  };
  const of = (assetId: string, name: string): ReturnType<typeof clipsOf> => clipsOf(assetId, readFileSync(join(PEOPLE, name)));
  const animals = [
    ['cow', 'Cow', cow(), 'Walk', 1],
    ['dog', 'Dog', dog(), 'Trot', 2],
    ['hen', 'Hen', hen(), 'Walk', 0.5],
  ] as const;
  for (const [id, name, bytes] of animals) add(id, 'model', name, `${name}.glb`, bytes);
  add('barrel', 'model', 'Barrel', 'Barrel.glb', barrelModel(BARREL.radius, BARREL.high));
  add('ball', 'model', 'Ball', 'Ball.glb', ballModel(BALL));
  add('stall', 'model', 'Market stall', 'Stall.glb', stall());
  for (const [id, house] of HOUSE_LIST) add(id, 'model', house.name, `${id}.glb`, houseModel(house));
  for (const plaster of new Set(HOUSE_LIST.map(([, h]) => h.plaster))) add(`door-${plaster}`, 'model', 'Front door', `door-${plaster}.glb`, doorModel(plaster));
  const pictures = { hides, crate, things, ball, setts, slabs, boards, houses, 'houses-glow': housesGlow } as const;
  for (const [id, draw] of Object.entries(pictures)) add(`${id}-picture`, 'texture', `${id[0]!.toUpperCase()}${id.slice(1)}`, `${id}.ktx2`, await draw());
  // What the firecracker's sparks and smoke are drawn with (links to the shooter starter's).
  for (const [id, name] of [['glow', 'Glow'], ['dust', 'Dust']] as const) listed(id, 'texture', name, `${id}.ktx2`, readFileSync(file(`${id}.ktx2`)));
  add('crate-knock', 'audio', 'Crate knock', 'crate-knock.wav', crateKnock());
  add('barrel-knock', 'audio', 'Barrel knock', 'barrel-knock.wav', barrelKnock());
  add('ball-knock', 'audio', 'Ball knock', 'ball-knock.wav', ballKnock());
  add('bang', 'audio', 'Bang', 'bang.wav', bang());

  /** A material that shows a picture, `across` by `up` times over each side of a box. */
  const pictured = (id: string, name: string, across = 1, up = 1, picture = id): Command => plain(id, name, '#ffffff', { ...(across !== 1 || up !== 1 ? { tiling: [across, up] } : {}) }, { map: `${picture}-picture` });
  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Street starter setup',
    description: 'What the street starter makes by commands once a project exists: the animals, houses and things with their pictures and sounds, the controls, the HUD and its script, the street with everything in it, the people who live there and the places they go to, the light of day and night, the player and the camera that follows them.',
    folder: 'assets/street',
    assets,
    scripts: [{ behaviorId: 'street', displayName: 'Street', files: ['src/index.ts'] }],
    commands: [
      { op: 'setTags', args: { tags: [{ name: 'movable' }, { name: 'ramp' }] } },
      playerAnimator({ movement: of('town-movement', 'Movement.glb'), pushes: of('town-pushes', 'Pushes.glb'), own: of(CHARACTER, 'Person.glb') }, of('town-clips', 'Townspeople.glb'), upperBody(readFileSync(join(PEOPLE, 'Person.glb')))),
      ...animals.map(([id, name, bytes, gait, speed]) => animalAnimator(id, name, clipsOf(id, bytes), gait, speed)),
      INPUT,
      HUD,
      { op: 'setShell', args: { shell: { hud: ['hud'] } } },
      ...SUITS.map(([id, name, color]) => plain(id, name, color)),
      pictured('hides', 'Hides'),
      pictured('crate', 'Crate'),
      pictured('things', 'Barrels and stalls'),
      pictured('ball', 'Ball'),
      // Dark within until somebody is home.
      plain('houses', 'Houses', '#ffffff', { emissive: '#000000' }, { map: 'houses-picture', emissiveMap: 'houses-glow-picture' }),
      pictured('setts', 'Setts', 16, 32),
      pictured('slabs', 'Pavement', 2.15, 17),
      pictured('boards', 'Boards'),
      plain('beam', 'Beam', '#6d4f35'),
      plain('kerb', 'Kerb', '#a5a39d'),
      FIRECRACKER,
      ...street(),
      ...town(),
      ...DAYLIGHT,
    ],
  };
  writeFileSync(join(ROOT, 'setup', 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`setup: ${assets.length} files (${assets.reduce((n, a) => n + a.bytes, 0)} B), ${pack.commands.length} commands`);
}

await main();
