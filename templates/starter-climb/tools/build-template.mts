/**
 * The climbing starter template: a yard with a way up it that takes every climbing move in turn, over fences, up a
 * terrace, across a gap, round a tower by its sill, up a climbing wall, down and along a row of ledges to the highest
 * wall, with a lift and a loose crate beside it. The character's animator is one state that matches it all: recorded
 * people who walk, run and jump, and climbing moves set by hand. No game rules.
 *
 * What a new project gets comes from two places:
 * - `thirdlight/` and `assets/` (the project as a new one starts, in the current storage and schema versions; change it
 *   by opening a project made from the template and copying its files back): the first camera, the lights and the
 *   character (the 2D starter's file, `assets/Character.glb` links to it);
 * - `setup/pack.json` (a pack of asset files, a script and ordinary commands, run once the project exists): the
 *   recorded motion (a link to the motion starter's), the climbing moves (`build-clips.mts` makes them), the two
 *   pictures, the animator, the controls, the HUD, its script, and every object of the yard.
 *
 * This script draws the pictures and writes the setup. Re-running it gives the same bytes. The course is played from
 * start to end by `tests/integration/parkour/course.test.ts`: a change of the yard may need one there.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-climb/tools/build-template.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-climb-setup.mjs \
 *     && node node_modules/.cache/tl-starter-climb-setup.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { DEFAULT_INPUT_3D } from '@thirdlight/project-model';

import { block, course, courseColours, sill } from './course.mts';
import { climbingWall } from './pictures.mts';
import { matched, type MatchedClips } from '../../starter-motion/tools/matched.mts';
import { AS_RECORDED, box, clipsOf, credits, floorTiles, LOOK, object, packAsset, plain, type Command, type Vec3 } from '../../starter-motion/tools/pieces.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-climb');
const TEMPLATE = 'starter-climb';
const SCENE = 'scene-main';
const CHARACTER = 'starter-character';
/** The files of clips, made for the character's rig. */
const MOVEMENT = 'movement';
const CLIMBING = 'climbing';

/* --------------------------------------------------------- movement --- */

/** One state for everything: what the character does and how far it is, the matching knows from its controller. */
const animator = (clips: MatchedClips): Command => ({
  op: 'setAnimator',
  args: { controller: { controllerId: 'climber', name: 'Climber', parameters: [], states: [matched(clips)], transitions: [], entry: 'matched', events: [] } },
});

/** The 3D controls, a look with the mouse or the right stick, and a key that lets go. */
const INPUT: Command = {
  op: 'setInput',
  args: {
    input: {
      actions: [
        ...DEFAULT_INPUT_3D.actions,
        { name: 'look', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'pointerDelta' }, { kind: 'gamepadStick', x: 2, y: 3 }] },
        { name: 'letGo', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyC' }, { kind: 'gamepadButton', button: 1 }] },
      ],
      cursor: { gameplay: 'locked' },
    },
  },
};

/** What the character does, the keys, and what the colours of the yard mean. */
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
              { type: 'text', text: '{doing}', css: { fontSize: 22, bold: true } },
              { type: 'text', text: '{jump}: jump, {run}: run, {letGo}: let go', css: { fontSize: 14, color: '#c9d4e0' } },
              { type: 'text', text: 'Orange edges hold your hands', css: { fontSize: 14, color: '#ff9a5c' } },
              { type: 'text', text: 'Climb what is green', css: { fontSize: 14, color: '#6fd0c8' } },
              { type: 'text', text: 'Jump over what is yellow', css: { fontSize: 14, color: '#f2c652' } },
            ],
          },
          credits(['walks'], ['jumps']),
        ],
      },
    },
  },
};

/* ----------------------------------------------------------- objects --- */

/** The yard's side, metres. */
const YARD = 44;
/** The character's origin is its middle, so it starts half its height over the floor; it looks at the first fence. */
const START: Vec3 = [-9, 0.91, 18];
const START_YAW = 180;

function yard(): Command[] {
  const edge = YARD / 2;
  const out = edge + 0.2;
  return [
    box('Floor', [0, -1, 0], [YARD, 1, YARD], 'floor'),
    box('Wall north', [0, 0, -out], [YARD + 0.8, 1.1, 0.4], 'border'),
    box('Wall south', [0, 0, out], [YARD + 0.8, 1.1, 0.4], 'border'),
    box('Wall west', [-out, 0, 0], [0.4, 1.1, YARD], 'border'),
    box('Wall east', [out, 0, 0], [0.4, 1.1, YARD], 'border'),

    ...course(),
    // From the roof to the high wall's first ledge, over to the second, and up to the top.
    ...block('High wall', [9, 0, -6.6], [16, 12.6, 1]),
    sill('Ledge 1', [3.2, 10.7, -7.2], [2.4, 0.2, 0.2]),
    sill('Ledge 2', [6.9, 10.7, -7.2], [2.4, 0.2, 0.2]),
    // Up and down beside the high wall; its edges hold while it goes.
    ...block('Lift', [18.6, 1, -6.6], [3, 0.5, 3], { mover: { waypoints: [[0, 11.1, 0]], speed: 1.6, mode: 'pingpong', wait: 2, easing: 'smooth' } }),
    // Too high for a jump from the floor: from the crate, once it is pushed to the wall.
    ...block('Lookout', [9, 0, 8], [6, 4.4, 5]),
    box('Crate', [9, 0, 13.5], [1.2, 1.1, 1.2], 'crate', { components: { physicsBody: { mass: 40, turn: 'upright' }, climbable: {} } }),
  ];
}

const PLAYER: Command[] = [
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: 'Player', keepLoaded: true, model: { asset: { assetId: CHARACTER } }, transform: { position: START },
      components: { controller: { ...AS_RECORDED, letGoAction: 'letGo' }, animator: { controller: 'climber' } },
    },
    ref: 'player',
  },
  { op: 'setBehaviorProperties', args: { entityId: '$ref:player', behaviorId: 'show-move', values: {} } },
  object('Spawn', START, { playerSpawn: { yaw: START_YAW } }),
  object('Follow camera', [START[0], 3, START[2] + 5], { virtualCamera: { rig: 'follow', target: '$ref:player', targetOffset: [0, 0.3, 0], distance: 5.5, minDistance: 1.5, maxDistance: 12, pitch: 14, yawAction: 'look', damping: 0.12, fovY: 50, priority: 10 } }, { keepLoaded: true }),
];

/* ------------------------------------------------------------- main --- */

async function main(): Promise<void> {
  const file = (name: string): string => join(ROOT, 'setup', 'assets', name);
  const [movement, climbing] = [readFileSync(file('Movement.glb')), readFileSync(file('Climbing.glb'))];
  const [tiles, wall] = [await floorTiles(), await climbingWall()];
  writeFileSync(file('floor.ktx2'), tiles);
  writeFileSync(file('climbing-wall.ktx2'), wall);
  const assets = [
    packAsset(MOVEMENT, 'model', 'Movement', 'Movement.glb', movement),
    packAsset(CLIMBING, 'model', 'Climbing', 'Climbing.glb', climbing),
    packAsset('floor-tiles', 'texture', 'Floor tiles', 'floor.ktx2', tiles),
    packAsset('climbing-wall', 'texture', 'Climbing wall', 'climbing-wall.ktx2', wall),
  ];

  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Climbing starter setup',
    description: 'What the climbing starter makes by commands once a project exists: the recorded motion and the climbing moves on the character’s rig, the animator that matches them, the controls, the HUD and its script, the yard with its marked objects, the player and the camera that follows it.',
    folder: 'assets/climbing',
    assets,
    scripts: [{ behaviorId: 'show-move', displayName: 'Show move', files: ['src/index.ts'] }],
    commands: [
      ...[MOVEMENT, CLIMBING].map((assetId) => ({ op: 'setAssetOptions', args: { assetId, clipsFor: CHARACTER } })),
      animator({ movement: clipsOf(MOVEMENT, movement), climbing: clipsOf(CLIMBING, climbing), own: clipsOf(CHARACTER, readFileSync(join(ROOT, 'assets', 'Character.glb'))) }),
      INPUT,
      HUD,
      { op: 'setShell', args: { shell: { hud: ['hud'] } } },
      plain('floor', 'Floor', '#ffffff', { tiling: [YARD / 2, YARD / 2] }, { map: 'floor-tiles' }),
      plain('border', 'Border', '#e7e3da'),
      ...courseColours('climbing-wall'),
      plain('crate', 'Crate', '#c9a25a'),
      ...yard(),
      ...PLAYER,
      LOOK,
    ],
  };
  writeFileSync(join(ROOT, 'setup', 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`setup: ${assets.length} files (${assets.reduce((n, a) => n + a.bytes, 0)} B), ${pack.commands.length} commands`);
}

await main();
