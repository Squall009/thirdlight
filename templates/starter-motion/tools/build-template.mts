/**
 * The motion starter template: a character whose steps are picked from recorded motion as it is steered (motion
 * matching), beside the same character on a blend tree, one key apart. A tiled yard, so a foot that slides shows;
 * posts to weave round, steps up to a deck, crates to jump on. No game rules.
 *
 * What a new project gets comes from two places:
 * - `thirdlight/` and `assets/` (the project as a new one starts, in the current storage and schema versions; change it
 *   by opening a project made from the template and copying its files back): the first camera, the lights and the
 *   character (the 2D starter's file, `assets/Character.glb` links to it);
 * - `setup/pack.json` (a pack of asset files, a script and ordinary commands, run once the project exists): the
 *   recorded motion (`build-motion.mts` makes it), the floor's picture, the animator, the controls, the HUD, the
 *   script that switches, and every object of the yard.
 *
 * This script draws the floor and writes the setup. Re-running it gives the same bytes.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-motion/tools/build-template.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-motion-setup.mjs \
 *     && node node_modules/.cache/tl-starter-motion-setup.mjs
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import * as ktx2 from 'ktx2-encoder';

import { DEFAULT_INPUT_3D, NEW_PROJECT_ENVIRONMENT, readModelRig, type AnimatorClipRef } from '@thirdlight/project-model';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-motion');
const TEMPLATE = 'starter-motion';
const SCENE = 'scene-main';

type Vec3 = readonly [number, number, number];
type Command = { op: string; args: Record<string, unknown>; ref?: string };

/* ------------------------------------------------------------ files --- */

interface PackAsset { assetId: string; kind: 'texture' | 'model'; displayName: string; file: string; sha256: string; bytes: number }
const assets: PackAsset[] = [];

const listed = (assetId: string, kind: PackAsset['kind'], displayName: string, file: string, bytes: Uint8Array): void => {
  assets.push({ assetId, kind, displayName, file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength });
};

/** The floor: two by two tiles of a metre, one pair darker, thin joints between them. */
async function floorTiles(): Promise<Uint8Array> {
  const side = 512;
  const joint = 3;
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const half = side / 2;
      const inJoint = x % half < joint || y % half < joint;
      const dark = (x < half) !== (y < half);
      data.set(inJoint ? [118, 124, 132, 255] : dark ? [172, 178, 186, 255] : [203, 207, 212, 255], (y * side + x) * 4);
    }
  }
  return await ktx2.encodeToKTX2(new Uint8Array(0), { imageDecoder: async () => ({ width: side, height: side, data }), isUASTC: false, generateMipmap: true, isKTX2File: true, isNormalMap: false, isPerceptual: true, isSetKTX2SRGBTransferFunc: true, qualityLevel: 255, enableDebug: false });
}

/* --------------------------------------------------------- movement --- */

const CHARACTER = 'starter-character';
const MOVEMENT = 'movement';
/** How fast the recorded actor walks and runs: the character moves at the same speeds. */
const WALK = 1.65;
const RUN = 3.6;

/** A model file's clips by name, as animator states name them. */
function clipsOf(assetId: string, bytes: Uint8Array): Map<string, AnimatorClipRef> {
  const read = readModelRig(bytes, assetId);
  if (!read.ok) throw new Error(read.message);
  return new Map(read.rig.clips.map((c) => [c.name, { assetId, clip: c.name, duration: c.duration }]));
}

/**
 * Two ways to move, chosen by `matching`: the recorded motion, and the character's usual clips on a blend tree (each
 * clip's own ground speed told, so the tree keeps step as well as one can). Jumps are the character's clips in both.
 */
function animator(own: Map<string, AnimatorClipRef>, recorded: Map<string, AnimatorClipRef>): Command {
  const clip = (name: string): AnimatorClipRef => own.get(name)!;
  const moves = [{ parameter: 'grounded', op: 'true' }];
  return {
    op: 'setAnimator',
    args: {
      controller: {
        controllerId: 'walker',
        name: 'Walker',
        parameters: [
          { name: 'matching', type: 'bool', default: true },
          { name: 'speed', type: 'float', default: 0 },
          { name: 'grounded', type: 'bool', default: true },
        ],
        states: [
          { id: 'matched', name: 'Matched', motion: { kind: 'match', clips: [...recorded.values()], root: 'root', feet: ['foot_L', 'foot_R'] }, speed: 1, loop: true, position: [180, 40] },
          { id: 'blended', name: 'Blended', motion: { kind: 'blend1d', parameter: 'speed', children: [{ threshold: 0, clip: clip('Idle'), speed: 0 }, { threshold: 1.5, clip: clip('Walk'), speed: 1.5 }, { threshold: 4, clip: clip('Run'), speed: 4 }] }, speed: 1, loop: true, position: [460, 40] },
          { id: 'airborne', name: 'Airborne', motion: { kind: 'clip', clip: clip('Airborne') }, speed: 1, loop: true, position: [320, 190] },
        ],
        transitions: [
          { from: '*', to: 'airborne', conditions: [{ parameter: 'grounded', op: 'false' }], duration: 0.15 },
          { from: 'airborne', to: 'matched', conditions: [...moves, { parameter: 'matching', op: 'true' }], duration: 0.2 },
          { from: 'airborne', to: 'blended', conditions: moves, duration: 0.2 },
          { from: 'matched', to: 'blended', conditions: [{ parameter: 'matching', op: 'false' }], duration: 0.25 },
          { from: 'blended', to: 'matched', conditions: [{ parameter: 'matching', op: 'true' }], duration: 0.25 },
        ],
        entry: 'matched',
        events: [],
      },
    },
  };
}

/** The 3D controls, a look with the mouse or the right stick, and the switch. */
const INPUT: Command = {
  op: 'setInput',
  args: {
    input: {
      actions: [
        ...DEFAULT_INPUT_3D.actions,
        { name: 'look', type: 'axis2d', map: 'gameplay', bindings: [{ kind: 'pointerDelta' }, { kind: 'gamepadStick', x: 2, y: 3 }] },
        { name: 'switch', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyM' }, { kind: 'gamepadButton', button: 3 }] },
      ],
      cursor: { gameplay: 'locked' },
    },
  },
};

/** What is on, how to change it, and who the motion is from (its licence asks a game to say so). */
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
              { type: 'text', text: '{moving}', css: { fontSize: 22, bold: true } },
              { type: 'text', text: '{switchKey}: switch, Shift: run, Space: jump', css: { fontSize: 14, color: '#c9d4e0' } },
            ],
          },
          { type: 'text', anchor: [1, 1], offset: [-12, -10], wrap: false, text: 'Motion data: Open Motion Project by ACCAD/The Ohio State University, CC BY 3.0', css: { fontSize: 11, color: '#ffffffb0', textShadow: '#00000090' } },
        ],
      },
    },
  },
};

/* ----------------------------------------------------------- objects --- */

const plain = (materialId: string, name: string, color: string, more: Record<string, unknown> = {}, textures: Record<string, string> = {}): Command => ({ op: 'setMaterial', args: { material: { materialId, name, shader: 'standard', params: { color, roughness: 0.85, ...more }, textures } } });

/** A solid box standing on `at` (the middle of its underside). */
const box = (name: string, at: Vec3, size: Vec3, material: string): Command => ({
  op: 'createEntity',
  args: {
    sceneId: SCENE, kind: 'box', name, static: true, box: { size },
    transform: { position: [at[0], at[1] + size[1] / 2, at[2]] },
    components: { materials: { '*': material }, collider: { shape: { type: 'box', hx: size[0] / 2, hy: size[1] / 2, hz: size[2] / 2 } } },
  },
});
const object = (name: string, at: Vec3, components: Record<string, unknown>, more: Record<string, unknown> = {}): Command => {
  const { ref, ...rest } = more as { ref?: string };
  return { op: 'createEntity', args: { sceneId: SCENE, kind: 'group', name, transform: { position: at }, components, ...rest }, ...(ref !== undefined ? { ref } : {}) };
};

/** The yard's side, metres. */
const YARD = 40;
/** The character's origin is its middle, so it starts half its height over the floor. */
const START: Vec3 = [0, 0.91, 0];

function yard(): Command[] {
  const edge = YARD / 2;
  const out = edge + 0.2;
  return [
    box('Floor', [0, -1, 0], [YARD, 1, YARD], 'floor'),
    box('Wall north', [0, 0, -out], [YARD + 0.8, 1.1, 0.4], 'wall'),
    box('Wall south', [0, 0, out], [YARD + 0.8, 1.1, 0.4], 'wall'),
    box('Wall west', [-out, 0, 0], [0.4, 1.1, YARD], 'wall'),
    box('Wall east', [out, 0, 0], [0.4, 1.1, YARD], 'wall'),
    // A row to weave through, and four corners to go round.
    ...Array.from({ length: 6 }, (_, i) => box(`Post ${i + 1}`, [-6, 0, 2 - i * 3], [0.35, 2, 0.35], 'post')),
    ...([[5, -5], [11, -5], [11, -11], [5, -11]] as const).map(([x, z], i) => box(`Corner ${i + 1}`, [x, 0, z], [0.35, 2, 0.35], 'post')),
    // Steps up to a deck, each no higher than the character climbs without a jump.
    ...[1, 2, 3].map((n) => box(`Step ${n}`, [9 + n * 0.5, 0, 7], [0.5, n * 0.2, 4], 'deck')),
    box('Deck', [12.25, 0, 7], [3, 0.8, 4], 'deck'),
    box('Low crate', [-11, 0, 8], [1.6, 0.5, 1.6], 'crate'),
    box('Crate', [-13, 0, 8.4], [1.6, 0.9, 1.6], 'crate'),
  ];
}

const PLAYER: Command[] = [
  {
    op: 'createEntity',
    args: {
      sceneId: SCENE, kind: 'model', name: 'Player', keepLoaded: true, model: { asset: { assetId: CHARACTER } }, transform: { position: START },
      components: { controller: { walkSpeed: WALK, runSpeed: RUN, acceleration: 8, deceleration: 10, turnSpeed: 360 }, animator: { controller: 'walker' } },
    },
    ref: 'player',
  },
  { op: 'setBehaviorProperties', args: { entityId: '$ref:player', behaviorId: 'switch-movement', values: {} } },
  object('Spawn', START, { playerSpawn: {} }),
  object('Follow camera', [0, 3, 5], { virtualCamera: { rig: 'follow', target: '$ref:player', targetOffset: [0, 0.2, 0], distance: 4.5, minDistance: 1.5, maxDistance: 12, pitch: 14, occlusion: 'seeThrough', yawAction: 'look', damping: 0.12, fovY: 45, priority: 10 } }, { keepLoaded: true }),
];

const LOOK: Command = {
  op: 'setEnvironment',
  args: { sceneId: SCENE, environment: { sky: { ...NEW_PROJECT_ENVIRONMENT.sky }, fog: { mode: 'exp2', color: '#b9cbe0', density: 0.004 }, post: { antialias: 'smaa' } } },
};

/* ------------------------------------------------------------- main --- */

async function main(): Promise<void> {
  const file = (name: string): string => join(ROOT, 'setup', 'assets', name);
  const motion = readFileSync(file('Movement.glb'));
  const tiles = await floorTiles();
  writeFileSync(file('floor.ktx2'), tiles);
  listed(MOVEMENT, 'model', 'Movement', 'Movement.glb', motion);
  listed('floor-tiles', 'texture', 'Floor tiles', 'floor.ktx2', tiles);

  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Motion starter setup',
    description: 'What the motion starter makes by commands once a project exists: the recorded motion on the character’s rig, the animator that matches it and its blend tree, the controls, the HUD, the script that switches between the two, the yard, the player and the camera that follows it.',
    folder: 'assets/motion',
    assets,
    scripts: [{ behaviorId: 'switch-movement', displayName: 'Switch movement', files: ['src/index.ts'] }],
    commands: [
      { op: 'setAssetOptions', args: { assetId: MOVEMENT, clipsFor: CHARACTER } },
      animator(clipsOf(CHARACTER, readFileSync(join(ROOT, 'assets', 'Character.glb'))), clipsOf(MOVEMENT, motion)),
      INPUT,
      HUD,
      { op: 'setShell', args: { shell: { hud: ['hud'] } } },
      plain('floor', 'Floor', '#ffffff', { tiling: [YARD / 2, YARD / 2] }, { map: 'floor-tiles' }),
      plain('wall', 'Wall', '#e7e3da'),
      plain('post', 'Post', '#e0662f'),
      plain('deck', 'Deck', '#4f7fa8'),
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
