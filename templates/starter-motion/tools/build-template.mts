/**
 * The motion starter template: a character whose every move is picked from clips as it is steered (motion matching):
 * recorded people who walk, run, jump and are pushed, and climbing moves set by hand. Beside it the same character with
 * a state for each move, one key apart. A tiled yard, so a foot that slides shows, with a climbing course, a square with
 * people to walk into, posts, steps and crates. No game rules.
 *
 * What a new project gets comes from two places:
 * - `thirdlight/` and `assets/` (the project as a new one starts, in the current storage and schema versions; change it
 *   by opening a project made from the template and copying its files back): the first camera, the lights and the
 *   character (the 2D starter's file, `assets/Character.glb` links to it);
 * - `setup/pack.json` (a pack of asset files, a script and ordinary commands, run once the project exists): the
 *   recorded motion (`build-motion.mts` makes it), the climbing moves (`build-climb.mts`), the clips the usual way plays
 *   (links to the climbing and the street starter's), the pictures, the animator (`animators.mts`), the controls, the
 *   HUD, the script, and every object of the yard (`yard.mts`).
 *
 * This script draws the pictures and writes the setup. Re-running it gives the same bytes. The yard is played by
 * `tests/integration/motion/yard.test.ts`: a change of it may need one there.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-motion/tools/build-template.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-motion-setup.mjs \
 *     && node node_modules/.cache/tl-starter-motion-setup.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DEFAULT_INPUT_3D } from '@thirdlight/project-model';
import { readGlb } from '@thirdlight/shared';

import { walker, WALKER } from './animators.mts';
import { clipsOf, floorTiles, LOOK, object, packAsset, type Command, type PackAsset, type Vec3 } from './pieces.mts';
import { CHARACTER, COLOURS, PEOPLE, SCENE, STANDS, yard } from './yard.mts';
import { climbingWall } from '../../starter-climb/tools/pictures.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-motion');
const TEMPLATE = 'starter-motion';
const MOVEMENT = 'movement';
const CLIMBING = 'climbing';
const USUAL_CLIMBING = 'usual-climbing';
const USUAL_STREET = 'usual-street';
/** How fast the recorded people walk and run, and how high they jump: the character does the same (m/s). */
const WALK = 1.65;
const RUN = 3.6;
const JUMP = 6;

/** The 3D controls, a look with the mouse or the right stick, and the keys of the yard. */
const INPUT: Command = {
  op: 'setInput',
  args: {
    input: {
      actions: [
        ...DEFAULT_INPUT_3D.actions,
        { name: 'look', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'pointerDelta' }, { kind: 'gamepadStick', x: 2, y: 3 }] },
        { name: 'letGo', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyC' }, { kind: 'gamepadButton', button: 1 }] },
        { name: 'shove', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyE' }, { kind: 'gamepadButton', button: 2 }] },
        { name: 'switch', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyM' }, { kind: 'gamepadButton', button: 3 }] },
      ],
      cursor: { gameplay: 'locked' },
    },
  },
};

const line = (text: string, color = '#c9d4e0', more: Record<string, unknown> = {}): Record<string, unknown> => ({ type: 'text', text, css: { fontSize: 14, color, ...more } });
/** Who the recorded motion is from: its licences ask a game to say so. */
const CREDITS = [
  'Motion data: Open Motion Project by ACCAD/The Ohio State University, CC BY 3.0',
  'Jumps: Environment-aware Motion Matching by J. L. Ponton et al., CC BY 4.0. Pushes: DeCIMo by T. Chatagnon et al., INRIA, CC BY 4.0',
];
/** What is on, how to change it, and what the colours of the yard mean. */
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
              line('{moving}', '#ffffff', { fontSize: 22, bold: true }),
              line('{switch}: switch, {run}: run, {jump}: jump, {letGo}: let go, {shove}: shove'),
              line('Orange edges hold your hands', '#ff9a5c'),
              line('Climb what is green, jump over what is yellow', '#6fd0c8'),
              line('People in yellow step aside, the one in black stands firm', '#f2c652'),
            ],
          },
          { type: 'stack', anchor: [1, 1], offset: [-12, -10], gap: 2, css: { background: '#12181f8c', padding: [4, 8, 4, 8], radius: 4 }, children: CREDITS.map((text) => ({ type: 'text', wrap: false, text, css: { fontSize: 11, align: 'right', color: '#ffffffd9' } })) },
        ],
      },
    },
  },
};

/** It starts with the course to its left and the people to its right. */
const START: Vec3 = [-3, STANDS, 18];
const START_YAW = 180;

const PLAYER: Command[] = [
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: 'Player', tags: [PEOPLE], keepLoaded: true, model: { asset: { assetId: CHARACTER } }, transform: { position: START },
      components: { controller: { walkSpeed: WALK, runSpeed: RUN, jumpSpeed: JUMP, acceleration: 8, deceleration: 10, turnSpeed: 360, letGoAction: 'letGo' }, animator: { controller: WALKER }, materials: { mat_Character: 'suit-blue' } },
    },
    ref: 'player',
  },
  { op: 'setBehaviorProperties', args: { entityId: '$ref:player', behaviorId: 'yard', values: {} } },
  object('Spawn', START, { playerSpawn: { yaw: START_YAW } }),
  object('Follow camera', [START[0], 3, START[2] + 5], { virtualCamera: { rig: 'follow', target: '$ref:player', targetOffset: [0, 0.2, 0], distance: 5, minDistance: 1.5, maxDistance: 12, pitch: 14, yawAction: 'look', damping: 0.12, fovY: 45, priority: 10 } }, { keepLoaded: true }),
];

/** The bones of the character's file, by name. */
function bonesOf(bytes: Uint8Array): string[] {
  const glb = readGlb(bytes);
  if (typeof glb === 'string') throw new Error(glb);
  const nodes = glb.json['nodes'] as { name: string }[];
  return ((glb.json['skins'] as { joints: number[] }[])[0]!).joints.map((j) => nodes[j]!.name);
}

async function main(): Promise<void> {
  const file = (name: string): string => join(ROOT, 'setup', 'assets', name);
  const assets: PackAsset[] = [];
  const add = (assetId: string, kind: PackAsset['kind'], displayName: string, name: string, bytes: Uint8Array): Uint8Array => {
    assets.push(packAsset(assetId, kind, displayName, name, bytes));
    return bytes;
  };
  const clips = (assetId: string, displayName: string, name: string): ReturnType<typeof clipsOf> => clipsOf(assetId, add(assetId, 'model', displayName, name, readFileSync(file(name))));
  const character = readFileSync(join(ROOT, 'assets', 'Character.glb'));
  const animator = walker({
    recorded: clips(MOVEMENT, 'Movement', 'Movement.glb'),
    climbing: clips(CLIMBING, 'Climbing', 'Climbing.glb'),
    own: clipsOf(CHARACTER, character),
    usualClimbing: clips(USUAL_CLIMBING, 'Climbing, made in place', 'UsualClimbing.glb'),
    street: clips(USUAL_STREET, 'Staggers and a shove, made in place', 'UsualStreet.glb'),
  }, bonesOf(character));
  for (const [id, name, make] of [['floor-tiles', 'floor.ktx2', floorTiles], ['climbing-wall', 'climbing-wall.ktx2', climbingWall]] as const) {
    const picture = await make();
    writeFileSync(file(name), picture);
    add(id, 'texture', id === 'floor-tiles' ? 'Floor tiles' : 'Climbing wall', name, picture);
  }

  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Motion starter setup',
    description: 'What the motion starter makes by commands once a project exists: the recorded motion and the climbing moves on the character’s rig, the animator that matches them and the usual states beside it, the controls, the HUD, the script that switches between the two and shoves, the yard with its people, the player and the camera that follows it.',
    folder: 'assets/motion',
    assets,
    scripts: [{ behaviorId: 'yard', displayName: 'Yard', files: ['src/index.ts'] }],
    commands: [
      { op: 'setTags', args: { tags: [{ name: PEOPLE }] } },
      ...[MOVEMENT, CLIMBING, USUAL_CLIMBING, USUAL_STREET].map((assetId) => ({ op: 'setAssetOptions', args: { assetId, clipsFor: CHARACTER } })),
      animator,
      INPUT,
      HUD,
      { op: 'setShell', args: { shell: { hud: ['hud'] } } },
      ...COLOURS,
      ...yard(),
      ...PLAYER,
      LOOK,
    ],
  };
  writeFileSync(join(ROOT, 'setup', 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`setup: ${assets.length} files (${assets.reduce((n, a) => n + a.bytes, 0)} B), ${pack.commands.length} commands`);
}

await main();
