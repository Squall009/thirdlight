/**
 * The climbing starter template: a yard with a way up it that takes every climbing move in turn, over fences, up a
 * terrace, across a gap, round a tower by its sill, up a climbing wall, down and along a row of ledges to the highest
 * wall, with a lift and a loose crate beside it. No game rules.
 *
 * What a new project gets comes from two places:
 * - `thirdlight/` and `assets/` (the project as a new one starts, in the current storage and schema versions; change it
 *   by opening a project made from the template and copying its files back): the first camera, the lights and the
 *   character (the 2D starter's file, `assets/Character.glb` links to it);
 * - `setup/pack.json` (a pack of asset files, a script and ordinary commands, run once the project exists): the
 *   climbing clips (`build-clips.mts` makes them), the two pictures, the animator, the controls, the HUD, its script,
 *   and every object of the yard.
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

import { DEFAULT_INPUT_3D, type AnimatorClipRef } from '@thirdlight/project-model';

import { box, clipsOf, floorTiles, LOOK, object, packAsset, plain, type Command, type Vec3 } from '../../starter-motion/tools/pieces.mts';
import { climbingWall } from './pictures.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-climb');
const TEMPLATE = 'starter-climb';
const SCENE = 'scene-main';
const CHARACTER = 'starter-character';
const CLIMBING = 'climbing';

/* --------------------------------------------------------- movement --- */

/** The moves by the number the animator is told (the manual's climbing page lists them). */
const MOVE = { none: 0, grab: 1, hang: 2, corner: 3, climbUp: 4, jumpUp: 5, leap: 6, wall: 7, vault: 8 } as const;

/**
 * On foot, in the air, and one state for each climbing move. The states that hold on play their clips as fast as the
 * character goes along or up; the others follow how far the move is, so that hands and feet are on the edge when the
 * body is there, whatever its height and the character's speed.
 */
function animator(own: Map<string, AnimatorClipRef>, climbing: Map<string, AnimatorClipRef>): Command {
  const clip = (name: string): AnimatorClipRef => (own.get(name) ?? climbing.get(name))!;
  const tree = (parameter: string, children: readonly (readonly [threshold: number, clip: string])[]): Record<string, unknown> => ({ kind: 'blend1d', parameter, children: children.map(([threshold, name]) => ({ threshold, clip: clip(name), speed: Math.abs(threshold) })) });
  const single = (name: string): Record<string, unknown> => ({ kind: 'clip', clip: clip(name) });
  const state = (id: string, name: string, motion: Record<string, unknown>, position: readonly [number, number]): Record<string, unknown> => ({ id, name, motion, speed: 1, loop: true, position });
  const following = (id: string, name: string, motion: Record<string, unknown>, position: readonly [number, number]): Record<string, unknown> => ({ ...state(id, name, motion, position), loop: false, timeParameter: 'parkourProgress' });
  const move = (to: string, value: number, duration: number, ...more: Record<string, unknown>[]): Record<string, unknown> => ({ from: '*', to, conditions: [{ parameter: 'parkour', op: 'equals', value }, ...more], duration });
  const is = (parameter: string, op: 'greater' | 'less', value: number): Record<string, unknown> => ({ parameter, op, value });
  const free = { parameter: 'parkour', op: 'equals', value: MOVE.none };
  return {
    op: 'setAnimator',
    args: {
      controller: {
        controllerId: 'climber',
        name: 'Climber',
        parameters: [
          { name: 'speed', type: 'float', default: 0 },
          { name: 'grounded', type: 'bool', default: true },
          { name: 'parkour', type: 'int', default: 0 },
          { name: 'parkourProgress', type: 'float', default: 1 },
          { name: 'parkourAlong', type: 'float', default: 0 },
          { name: 'parkourUp', type: 'float', default: 0 },
        ],
        states: [
          state('ground', 'On foot', tree('speed', [[0, 'Idle'], [1.5, 'Walk'], [4, 'Run']]), [320, 40]),
          state('air', 'In the air', single('Airborne'), [560, 40]),
          state('hang', 'Hang', tree('parkourAlong', [[-1, 'Shimmy left'], [0, 'Hang'], [1, 'Shimmy right']]), [320, 180]),
          state('wall', 'Wall', tree('parkourUp', [[-2, 'Wall down'], [0, 'Wall'], [2, 'Wall up']]), [560, 180]),
          state('wall-side', 'Wall sideways', tree('parkourAlong', [[-2, 'Wall left'], [0, 'Wall'], [2, 'Wall right']]), [800, 180]),
          following('jump-up', 'Jump up', single('Jump up'), [320, 320]),
          following('leap', 'Leap', { kind: 'blend1d', parameter: 'parkourAlong', children: [[-1, 'Leap left'], [0, 'Leap up'], [1, 'Leap right']].map(([threshold, name]) => ({ threshold, clip: clip(name as string) })) }, [560, 320]),
          following('pull-up', 'Pull up', single('Pull up'), [320, 460]),
          following('vault', 'Vault', single('Vault'), [560, 460]),
        ],
        transitions: [
          { from: '*', to: 'ground', conditions: [free, { parameter: 'grounded', op: 'true' }], duration: 0.18 },
          { from: '*', to: 'air', conditions: [free, { parameter: 'grounded', op: 'false' }], duration: 0.15 },
          // A corner keeps the state it comes from: it goes on along the ledge or the wall.
          move('hang', MOVE.grab, 0.1),
          move('hang', MOVE.hang, 0.15),
          move('jump-up', MOVE.jumpUp, 0.06),
          move('leap', MOVE.leap, 0.08),
          move('pull-up', MOVE.climbUp, 0.12),
          move('vault', MOVE.vault, 0.12),
          // Sideways on a wall when it goes that way only; up, down, across and still with the other one.
          move('wall-side', MOVE.wall, 0.12, is('parkourAlong', 'greater', 0.5), is('parkourUp', 'less', 0.5), is('parkourUp', 'greater', -0.5)),
          move('wall-side', MOVE.wall, 0.12, is('parkourAlong', 'less', -0.5), is('parkourUp', 'less', 0.5), is('parkourUp', 'greater', -0.5)),
          move('wall', MOVE.wall, 0.12, is('parkourUp', 'greater', 0.5)),
          move('wall', MOVE.wall, 0.12, is('parkourUp', 'less', -0.5)),
          move('wall', MOVE.wall, 0.12, is('parkourAlong', 'less', 0.5), is('parkourAlong', 'greater', -0.5)),
        ],
        entry: 'ground',
        events: [],
      },
    },
  };
}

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

/** How high the orange along a block's top edges is, and how wide it lies on the top. */
const LIP = 0.12;
/**
 * A grey block whose top edges can be held: an orange slab lies on it, and a thinner grey one on that, both only to
 * look at. The block's own collider is as high as all of it; feet stand a centimetre over a floor, so on the grey.
 */
function block(name: string, at: Vec3, size: Vec3, components: Record<string, unknown> = {}): Command[] {
  const ref = name.toLowerCase().replaceAll(' ', '-');
  const [w, h, d] = size;
  const under = h - LIP;
  const solid = { shape: { type: 'box', hx: w / 2, hy: h / 2, hz: d / 2, center: [0, LIP / 2, 0] } };
  return [
    box(name, at, [w, under, d], 'stone', { ref, components: { collider: solid, climbable: { vault: false }, ...components } }),
    box(`${name} edges`, [0, under / 2, 0], [w, LIP, d], 'edge', { parent: ref, look: true }),
    box(`${name} top`, [0, under / 2 + LIP - 0.01, 0], [w - 2 * LIP, 0.02, d - 2 * LIP], 'top', { parent: ref, look: true }),
  ];
}
/** A narrow ledge along a wall: hands hold it, and there is no room to stand on it. */
const sill = (name: string, at: Vec3, size: Vec3): Command => box(name, at, size, 'edge', { components: { climbable: { vault: false } } });

function yard(): Command[] {
  const edge = YARD / 2;
  const out = edge + 0.2;
  return [
    box('Floor', [0, -1, 0], [YARD, 1, YARD], 'floor'),
    box('Wall north', [0, 0, -out], [YARD + 0.8, 1.1, 0.4], 'border'),
    box('Wall south', [0, 0, out], [YARD + 0.8, 1.1, 0.4], 'border'),
    box('Wall west', [-out, 0, 0], [0.4, 1.1, YARD], 'border'),
    box('Wall east', [out, 0, 0], [0.4, 1.1, YARD], 'border'),

    // Jumped over at a walk or a run.
    box('Fence', [-9, 0, 13], [6, 1, 0.15], 'over', { components: { climbable: { ledges: false } } }),
    box('Low wall', [-9, 0, 9], [6, 1.1, 0.7], 'over', { components: { climbable: {} } }),
    // Higher than a person: up the wall to its edge, and up onto it.
    ...block('Terrace', [-9, 0, 1.5], [10, 2.6, 7]),
    // Farther than a jump goes, but not than a jump and two hands.
    ...block('Landing', [-9, 0, -7.2], [5, 3.9, 4]),
    // Round the tower by its sill, over the drop, to the balcony behind it.
    box('Tower', [-9, 0, -11.7], [4, 9.2, 5], 'stone'),
    sill('Tower sill', [-9, 6, -11.7], [4.3, 0.2, 5.3]),
    ...block('Balcony', [-5.5, 0, -16.7], [11, 3.9, 5]),
    // The climbing wall, from the balcony to the roof of the hall.
    ...block('Hall', [4, 0, -15.2], [8, 9, 10]),
    box('Climbing wall', [-0.1, 3.9, -16.7], [0.2, 5.1, 5], 'climb', { components: { climbable: { walls: true, vault: false } } }),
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
      components: { controller: { acceleration: 14, deceleration: 18, turnSpeed: 540, letGoAction: 'letGo' }, animator: { controller: 'climber' } },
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
  const clips = readFileSync(file('Climbing.glb'));
  const [tiles, wall] = [await floorTiles(), await climbingWall()];
  writeFileSync(file('floor.ktx2'), tiles);
  writeFileSync(file('climbing-wall.ktx2'), wall);
  const assets = [
    packAsset(CLIMBING, 'model', 'Climbing', 'Climbing.glb', clips),
    packAsset('floor-tiles', 'texture', 'Floor tiles', 'floor.ktx2', tiles),
    packAsset('climbing-wall', 'texture', 'Climbing wall', 'climbing-wall.ktx2', wall),
  ];

  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Climbing starter setup',
    description: 'What the climbing starter makes by commands once a project exists: the climbing clips on the character’s rig, the animator that plays them, the controls, the HUD and its script, the yard with its marked objects, the player and the camera that follows it.',
    folder: 'assets/climbing',
    assets,
    scripts: [{ behaviorId: 'show-move', displayName: 'Show move', files: ['src/index.ts'] }],
    commands: [
      { op: 'setAssetOptions', args: { assetId: CLIMBING, clipsFor: CHARACTER } },
      animator(clipsOf(CHARACTER, readFileSync(join(ROOT, 'assets', 'Character.glb'))), clipsOf(CLIMBING, clips)),
      INPUT,
      HUD,
      { op: 'setShell', args: { shell: { hud: ['hud'] } } },
      plain('floor', 'Floor', '#ffffff', { tiling: [YARD / 2, YARD / 2] }, { map: 'floor-tiles' }),
      plain('border', 'Border', '#e7e3da'),
      plain('stone', 'Stone', '#7f8b98'),
      plain('top', 'Stone top', '#aab3bd'),
      plain('edge', 'Edge to hold', '#e0662f'),
      plain('over', 'To jump over', '#e8b63a'),
      plain('climb', 'Wall to climb', '#ffffff', { tiling: [2, 2] }, { map: 'climbing-wall' }),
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
