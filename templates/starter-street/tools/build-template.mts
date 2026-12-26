/**
 * The street starter template: a street with a square, full of people and
 * animals to walk into, crates and barrels to run through, and a ramp from
 * which barrels roll into the crowd. No game rules.
 *
 * What a new project gets comes from two places:
 * - `thirdlight/` and `assets/` (the project as a new one starts, in the
 *   current storage and schema versions; change it by opening a project made
 *   from the template and copying its files back): the first camera, the
 *   lights and the character (the 2D starter's file, `assets/Character.glb`
 *   links to it);
 * - `setup/pack.json` (a pack of asset files, a script and ordinary commands,
 *   run once the project exists): recorded people who walk, run and are pushed
 *   (links to the motion starter's files), what they do when they stand about
 *   (`build-clips.mts` makes that file), the animals, houses and things, their
 *   pictures and sounds, the animators (`animators.mts`), the controls, the
 *   screen's text, the player's script, and every object of the street
 *   (`street.mts`).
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
import { animalAnimator, passerByAnimator, playerAnimator } from './animators.mts';
import { houseModel, houses } from './houses.mts';
import { ball, boards, crate, hides, setts, slabs, things } from './pictures.mts';
import { ballKnock, barrelKnock, crateKnock, thump } from './sounds.mts';
import { BALL, BARREL, CHARACTER, HOUSE_LIST, street } from './street.mts';
import { ballModel, barrelModel, stall } from './things.mts';
import type { MatchedClips } from '../../starter-motion/tools/matched.mts';
import { clipsOf, credits, LOOK, packAsset, plain, upperBody, type Command, type PackAsset } from '../../starter-motion/tools/pieces.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-street');
const TEMPLATE = 'starter-street';
/** The files of clips, all made for the character's rig. */
const STREET = 'street-people';
const MOVEMENT = 'movement';
const PUSHES = 'pushes';

/** The 3D controls, a look with the mouse or the right stick, and the keys of the street. */
const INPUT: Command = {
  op: 'setInput',
  args: {
    input: {
      actions: [
        ...DEFAULT_INPUT_3D.actions,
        { name: 'look', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'pointerDelta' }, { kind: 'gamepadStick', x: 2, y: 3 }] },
        { name: 'shove', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyE' }, { kind: 'gamepadButton', button: 2 }] },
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
              line('{barrels}: {barrelsDo}, {again}: start again'),
              line('Yellow: looks out and makes room', '#f2c652'),
              line('Red: is on their way', '#ef8a78'),
              line('Black: stands firm', '#a9b4c0'),
              line('Last bump: {bump}'),
            ],
          },
          credits(['walks'], ['jumps', 'pushes']),
        ],
      },
    },
  },
};

/** A clear day: the sky of a new project, its colours a little fuller. */
const DAY: Command = { op: LOOK.op, args: { ...LOOK.args, environment: { ...(LOOK.args['environment'] as object), fog: { mode: 'exp2', color: '#b9cbe0', density: 0.002 }, post: { antialias: 'smaa', grading: { contrast: 0.14, saturation: 0.16 } } } } };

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
];

async function main(): Promise<void> {
  const file = (name: string): string => join(ROOT, 'setup', 'assets', name);
  const assets: PackAsset[] = [];
  const listed = (assetId: string, kind: PackAsset['kind'], displayName: string, name: string, bytes: Uint8Array): Uint8Array => {
    assets.push(packAsset(assetId, kind, displayName, name, bytes));
    return bytes;
  };
  const add = (assetId: string, kind: PackAsset['kind'], displayName: string, name: string, bytes: Uint8Array): void => {
    writeFileSync(file(name), bytes);
    listed(assetId, kind, displayName, name, bytes);
  };
  const character = readFileSync(join(ROOT, 'assets', 'Character.glb'));
  const made = (assetId: string, displayName: string, name: string): ReturnType<typeof clipsOf> => clipsOf(assetId, listed(assetId, 'model', displayName, name, readFileSync(file(name))));
  const clips = made(STREET, 'Street clips', 'Street.glb');
  const people: MatchedClips = { movement: made(MOVEMENT, 'Movement', 'Movement.glb'), pushes: made(PUSHES, 'Pushes', 'Pushes.glb'), own: clipsOf(CHARACTER, character) };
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
  const pictures = { hides, crate, things, ball, setts, slabs, boards, houses } as const;
  for (const [id, draw] of Object.entries(pictures)) add(`${id}-picture`, 'texture', `${id[0]!.toUpperCase()}${id.slice(1)}`, `${id}.ktx2`, await draw());
  add('crate-knock', 'audio', 'Crate knock', 'crate-knock.wav', crateKnock());
  add('barrel-knock', 'audio', 'Barrel knock', 'barrel-knock.wav', barrelKnock());
  add('ball-knock', 'audio', 'Ball knock', 'ball-knock.wav', ballKnock());
  add('thump', 'audio', 'Thump', 'thump.wav', thump());

  /** A material that shows a picture, `across` by `up` times over each side of a box. */
  const pictured = (id: string, name: string, across = 1, up = 1, picture = id): Command => plain(id, name, '#ffffff', { ...(across !== 1 || up !== 1 ? { tiling: [across, up] } : {}) }, { map: `${picture}-picture` });
  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Street starter setup',
    description: 'What the street starter makes by commands once a project exists: the animals, houses and things with their pictures and sounds, recorded people who walk, run and are pushed, what they do when they stand about, the animators, the controls, the HUD and its script, the street with everybody and everything in it, the player and the camera that follows them.',
    folder: 'assets/street',
    assets,
    scripts: [{ behaviorId: 'street', displayName: 'Street', files: ['src/index.ts'] }],
    commands: [
      { op: 'setTags', args: { tags: [{ name: 'movable' }, { name: 'ramp' }] } },
      ...[STREET, MOVEMENT, PUSHES].map((assetId) => ({ op: 'setAssetOptions', args: { assetId, clipsFor: CHARACTER } })),
      playerAnimator(people, clips, upperBody(character)),
      passerByAnimator(people, clips, upperBody(character)),
      ...animals.map(([id, name, bytes, gait, speed]) => animalAnimator(id, name, clipsOf(id, bytes), gait, speed)),
      INPUT,
      HUD,
      { op: 'setShell', args: { shell: { hud: ['hud'] } } },
      ...SUITS.map(([id, name, color]) => plain(id, name, color)),
      pictured('hides', 'Hides'),
      pictured('crate', 'Crate'),
      pictured('things', 'Barrels and stalls'),
      pictured('ball', 'Ball'),
      pictured('houses', 'Houses'),
      pictured('setts', 'Setts', 16, 32),
      pictured('slabs', 'Pavement', 1.4, 17),
      pictured('boards', 'Boards'),
      plain('beam', 'Beam', '#6d4f35'),
      plain('kerb', 'Kerb', '#a5a39d'),
      ...street(),
      DAY,
    ],
  };
  writeFileSync(join(ROOT, 'setup', 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`setup: ${assets.length} files (${assets.reduce((n, a) => n + a.bytes, 0)} B), ${pack.commands.length} commands`);
}

await main();
