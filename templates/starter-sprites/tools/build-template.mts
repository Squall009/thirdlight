/**
 * The sprite starter template: pixel-art figures in a lit 3D world. A square at the end of an afternoon, made of blocks
 * with pixel-art textures: a wall with a gateway, a terrace with a tree, a house, a lamp; a walker with the character
 * controller, whose sprite plays by an animator; two people who stand about; a camera that follows at a steady angle, a
 * depth of field that follows the walker, and sharp pixels at every quality level. No game rules.
 *
 * What a new project gets comes from two places:
 * - `thirdlight/` (the project as a new one starts, in the current storage and schema versions; change it by opening a
 *   project made from the template and copying its files back): the project's settings, the first camera and the lights;
 * - `setup/pack.json` (a pack of asset files and ordinary commands, run once the project exists): the pictures, the
 *   sprite sheets and the animator, the materials, the block world with its house, and every object that stands on it.
 *
 * This script draws every picture (people.mts, scenery.mts, props.mts) and writes the setup. Nothing in it is
 * downloaded or taken from elsewhere. Re-running it gives the same bytes.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-sprites/tools/build-template.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-sprites.mjs \
 *     && node node_modules/.cache/tl-starter-sprites.mjs
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

import * as ktx2 from 'ktx2-encoder';

import { PNG_SIGNATURE, pngChunk } from '@thirdlight/shared';

import { CELL, PEOPLE, PICTURES, SIDES, TEXELS_A_METRE, page, type Picture, type Side } from './people.mts';
import { PROPS, propsPage } from './props.mts';
import { framed, grass, paving, roofTiles, stoneWall, type Tile } from './scenery.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-sprites');
const TEMPLATE = 'starter-sprites';
const SCENE = 'scene-main';
/** The world's folder name (`voxels/<name>/`). */
const WORLD = 'square';

type Vec3 = readonly [number, number, number];
type Command = { op: string; args: Record<string, unknown>; ref?: string };

/* ------------------------------------------------------------ files --- */

/** Texels are drawn this many times as large in a wall's texture: its edges then stay sharp close up, and it has its own smaller levels for far off. */
const ENLARGED = 8;

function png(w: number, h: number, rgba: Uint8Array): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, w);
  view.setUint32(4, h);
  header.set([8, 6], 8);
  const raw = new Uint8Array(h * (w * 4 + 1));
  for (let y = 0; y < h; y += 1) raw.set(rgba.subarray(y * w * 4, (y + 1) * w * 4), y * (w * 4 + 1) + 1);
  return Buffer.concat([PNG_SIGNATURE, pngChunk('IHDR', header), pngChunk('IDAT', deflateSync(raw, { level: 9 })), pngChunk('IEND', new Uint8Array(0))]);
}

/** A block's texture as the engine takes it: KTX2 with its whole chain of smaller levels. */
async function blockTexture(tile: Tile): Promise<Uint8Array> {
  const [width, height] = [tile.w * ENLARGED, tile.h * ENLARGED];
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const from = (Math.floor(y / ENLARGED) * tile.w + Math.floor(x / ENLARGED)) * 4;
      data.set(tile.rgba.subarray(from, from + 4), (y * width + x) * 4);
    }
  }
  return await ktx2.encodeToKTX2(new Uint8Array(0), { imageDecoder: async () => ({ width, height, data }), isUASTC: false, generateMipmap: true, isKTX2File: true, isNormalMap: false, isPerceptual: true, isSetKTX2SRGBTransferFunc: true, qualityLevel: 255, enableDebug: false });
}

interface PackAsset { assetId: string; kind: 'texture'; displayName: string; file: string; sha256: string; bytes: number }
const assets: PackAsset[] = [];

function asset(assetId: string, displayName: string, file: string, bytes: Uint8Array): string {
  const path = join(ROOT, 'setup', 'assets', file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
  assets.push({ assetId, kind: 'texture', displayName, file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength });
  return assetId;
}

/* ----------------------------------------------------------- figures --- */

const pictureId = (side: Side, picture: Picture): string => `${side}-${picture}`;

/** One person's sheet: even cells, three sides drawn and the left one the right one flipped. */
function personSheet(id: string, name: string, image: string): Command {
  const directions = (pictures: readonly Picture[]): Record<string, unknown> => ({
    front: pictures.map((p) => pictureId('front', p)),
    right: pictures.map((p) => pictureId('right', p)),
    back: pictures.map((p) => pictureId('back', p)),
    left: { mirror: 'right' },
  });
  return {
    op: 'setSpriteSheet',
    args: {
      sheet: {
        spriteSheetFormat: 1,
        sheetId: id,
        name,
        pixelsPerMetre: TEXELS_A_METRE,
        pages: [{ color: image, size: [CELL.w * PICTURES.length, CELL.h * SIDES.length] }],
        frames: SIDES.flatMap((side, row) => PICTURES.map((p, col) => [pictureId(side, p), 0, col * CELL.w, row * CELL.h, CELL.w, CELL.h])),
        animations: [
          { name: 'Idle', loop: true, steps: [[900], [700]], directions: directions(['stand-1', 'stand-2']) },
          { name: 'Walk', loop: true, steps: [[140, 'step'], [140], [140, 'step'], [140]], directions: directions(['walk-1', 'walk-2', 'walk-3', 'walk-4']) },
          { name: 'Jump', steps: [[1000]], directions: directions(['air']) },
        ],
      },
    },
  };
}

/** What stands about: one picture each. */
const propsSheet = (image: string, glow: string): Command => {
  const { w, h } = propsPage();
  return {
    op: 'setSpriteSheet',
    args: {
      sheet: {
        spriteSheetFormat: 1,
        sheetId: 'props',
        name: 'Props',
        pixelsPerMetre: TEXELS_A_METRE,
        pages: [{ color: image, emissive: glow, size: [w, h] }],
        frames: PROPS.map((p) => { const d = p.draw(); return [p.id, 0, p.x, p.y, d.w, d.h]; }),
        animations: [],
      },
    },
  };
};

/** Standing, walking and in the air, by what the character controller tells its animator. The walk keeps step with the walker's speed. */
const ANIMATOR: Command = {
  op: 'setAnimator',
  args: {
    controller: {
      controllerId: 'person',
      name: 'Person',
      parameters: [
        { name: 'speed', type: 'float', default: 0 },
        { name: 'grounded', type: 'bool', default: true },
      ],
      states: [
        { id: 'idle', name: 'Idle', motion: { kind: 'sprite', animation: 'Idle' }, speed: 1, loop: true, position: [180, 40] },
        { id: 'walk', name: 'Walk', motion: { kind: 'sprite', animation: 'Walk' }, speed: 0.45, speedParameter: 'speed', loop: true, position: [420, 40] },
        { id: 'jump', name: 'Jump', motion: { kind: 'sprite', animation: 'Jump' }, speed: 1, loop: false, position: [300, 170] },
      ],
      transitions: [
        { from: '*', to: 'jump', conditions: [{ parameter: 'grounded', op: 'false' }], duration: 0 },
        { from: 'jump', to: 'walk', conditions: [{ parameter: 'grounded', op: 'true' }, { parameter: 'speed', op: 'greater', value: 0.2 }], duration: 0 },
        { from: 'jump', to: 'idle', conditions: [{ parameter: 'grounded', op: 'true' }], duration: 0 },
        { from: 'idle', to: 'walk', conditions: [{ parameter: 'speed', op: 'greater', value: 0.2 }], duration: 0 },
        { from: 'walk', to: 'idle', conditions: [{ parameter: 'speed', op: 'less', value: 0.2 }], duration: 0 },
      ],
      entry: 'idle',
      events: [],
    },
  },
};

/* --------------------------------------------------------- materials --- */

const BLOCKS = {
  grass: { id: 1, name: 'Grass', use: 'terrain', tile: grass, metres: 2 },
  paving: { id: 2, name: 'Paving', use: 'terrain', tile: paving, metres: 2 },
  stone: { id: 3, name: 'Stone wall', use: 'construction', tile: stoneWall, metres: 2 },
  framed: { id: 4, name: 'Timber frame', use: 'construction', tile: framed, metres: 4 },
  roof: { id: 5, name: 'Roof tiles', use: 'construction', tile: roofTiles, metres: 2 },
} as const;
type Block = keyof typeof BLOCKS;

const blockMaterial = (block: Block, texture: string): Command => {
  const b = BLOCKS[block];
  return {
    op: 'setMaterial',
    args: { material: { materialId: `block-${block}`, name: b.name, shader: 'standard', params: { roughness: 1 }, textures: {}, voxel: { id: b.id, use: b.use, tileMetres: b.metres, blendMetres: 0, surfaces: { wall: { albedo: texture } } } } },
  };
};

const plain = (materialId: string, name: string, params: Record<string, unknown>): Command => ({ op: 'setMaterial', args: { material: { materialId, name, shader: 'standard', params, textures: {} } } });

/* ------------------------------------------------------------ blocks --- */

/** What a cell is for, as the block world numbers it. */
const ROLE = { terrain: 1, wall: 3, foundation: 6, barrier: 12 } as const;

/** A box of cells (half a metre each) from its lowest corner. */
const cells = (at: Vec3, size: Vec3, block: Block, role: number): Command => stroke({ kind: 'fill', min: at, max: at.map((v, i) => v + size[i]! - 1), mode: 'place', voxel: { material: BLOCKS[block].id, role, wetness: 0 } });
/** Another material on the ground's top row, its shape kept. */
const laid = (x: number, z: number, w: number, d: number, block: Block): Command => stroke({ kind: 'fill', min: [x, -1, z], max: [x + w - 1, -1, z + d - 1], mode: 'paint', voxel: { material: BLOCKS[block].id, wetness: 0 } });
const stroke = (command: Record<string, unknown>): Command => ({ op: 'editVoxels', args: { world: WORLD, command: { v: 3, grid: 0, ...command } } });

/** Half the ground's side, and how far out a fence nobody sees keeps the walker in, in cells. */
const GROUND = 96;
const FENCE = 58;

function ground(): Command[] {
  const fence = (at: Vec3, size: Vec3): Command => cells(at, size, 'grass', ROLE.barrier);
  return [
    { op: 'createVoxelWorld', args: { world: WORLD, start: { kind: 'flat', height: 0, material: BLOCKS.grass.id, min: [-GROUND / 2, -GROUND / 2], max: [GROUND / 2, GROUND / 2] } } },
    // The square, and the ways that lead to it, their edges worn.
    laid(-13, -10, 27, 19, 'paving'),
    laid(-3, -60, 6, 50, 'paving'),
    laid(14, 0, 46, 6, 'paving'),
    ...([[-15, -7, 2, 3], [-14, 1, 1, 5], [-9, 9, 5, 1], [2, 9, 7, 1], [4, 10, 3, 1], [14, -3, 2, 3], [14, 6, 1, 2]] as const).map((b) => laid(...b, 'paving')),
    ...([[-13, 7, 2, 2], [-13, 6, 1, 1], [12, 8, 2, 1], [13, 7, 1, 1], [-13, -2, 1, 1]] as const).map((b) => laid(...b, 'grass')),
    // The wall along the back, two posts and what lies over them for a gateway.
    cells([-44, 0, -13], [39, 5, 1], 'stone', ROLE.wall),
    ...[-40, -32, -24, -16].map((x) => cells([x, 0, -14], [2, 6, 3], 'stone', ROLE.wall)),
    cells([5, 0, -13], [4, 5, 1], 'stone', ROLE.wall),
    ...[-6, 3].map((x) => cells([x, 0, -14], [3, 7, 3], 'stone', ROLE.wall)),
    cells([-6, 7, -13], [12, 1, 1], 'stone', ROLE.wall),
    // The terrace: stone round a bed of earth, and two steps up to it.
    cells([-24, 0, -12], [10, 2, 12], 'stone', ROLE.foundation),
    cells([-23, 0, -11], [8, 2, 10], 'grass', ROLE.terrain),
    cells([-14, 0, -8], [2, 1, 5], 'stone', ROLE.foundation),
    // Nothing draws these, but nobody walks through them.
    fence([-FENCE, 0, -FENCE], [2 * FENCE, 6, 1]),
    fence([-FENCE, 0, FENCE - 1], [2 * FENCE, 6, 1]),
    fence([-FENCE, 0, -FENCE], [1, 6, 2 * FENCE]),
    fence([FENCE - 1, 0, -FENCE], [1, 6, 2 * FENCE]),
  ];
}

/* ----------------------------------------------------------- objects --- */

/** Turned about the vertical, in degrees. */
const turned = (degrees: number): number[] => [0, Math.sin((degrees * Math.PI) / 360), 0, Math.cos((degrees * Math.PI) / 360)].map((v) => Math.round(v * 1e6) / 1e6);

const object = (name: string, at: Vec3, components: Record<string, unknown>, more: Record<string, unknown> = {}): Command => {
  const { rotation, ref, ...rest } = more as { rotation?: number[]; ref?: string };
  return { op: 'createEntity', args: { sceneId: SCENE, kind: 'group', name, transform: { position: at, ...(rotation !== undefined ? { rotation } : {}) }, components, ...rest }, ...(ref !== undefined ? { ref } : {}) };
};
const box = (name: string, at: Vec3, size: Vec3, material: string, more: Record<string, unknown> = {}): Command => object(name, at, { materials: { '*': material } }, { kind: 'box', box: { size }, ...more });
/** One picture of the props, standing on its feet. */
const prop = (name: string, frame: string, at: Vec3, sprite: Record<string, unknown> = {}, more: Record<string, unknown> = {}): Command => object(name, at, { sprite: { sheet: 'props', frame, ...sprite }, ...((more['components'] as Record<string, unknown> | undefined) ?? {}) }, { static: true, ...Object.fromEntries(Object.entries(more).filter(([k]) => k !== 'components')) });
/** What a walker bumps into at a tree's foot. */
const trunk = { components: { collider: { shape: { type: 'cylinder', radius: 0.35, height: 2, center: [0, 1, 0] } } } };

/** Where the walker starts. */
const START: Vec3 = [-0.5, 0, 0.5];
const HOUSE = { at: [4.5, 0, -10] as Vec3, wide: 14, deep: 10 } as const;

function objects(): Command[] {
  // The house's front, from where its door and windows are counted.
  const front = HOUSE.at[2] + (HOUSE.deep + 1) / 2 + 0.03;
  const left = HOUSE.at[0] + 0.5;
  return [
    object('Square', [0, 0, 0], { voxelWorld: { world: WORLD } }),
    object('House', HOUSE.at, {
      voxelStructure: {
        world: WORLD,
        footprint: [{ id: 'main', points: [[0, 0], [HOUSE.wide, 0], [HOUSE.wide, HOUSE.deep], [0, HOUSE.deep]] }],
        storeys: 1,
        storeyHeight: 6,
        foundationDepth: 1,
        roof: { shape: 'gable', overhang: 1, axis: 'x' },
        materials: { wall: BLOCKS.framed.id, floor: BLOCKS.stone.id, roof: BLOCKS.roof.id, foundation: BLOCKS.stone.id, stair: BLOCKS.stone.id },
        openings: [],
        stairs: [],
      },
    }),
    // Painted boards on the wall: the panes glow by the sheet's emissive picture.
    prop('Door', 'door', [left + 3.05, 0, front], { facing: 'fixed', castShadow: false }),
    prop('Window left', 'window', [left + 1.15, 1, front], { facing: 'fixed', castShadow: false }),
    prop('Window right', 'window', [left + 5.15, 1, front], { facing: 'fixed', castShadow: false }),

    // A sprite stands on its object's place, so the capsule is lifted by half its height: the object is where the feet are.
    object('Player', START, { sprite: { sheet: 'walker', direction: 'movement' }, animator: { controller: 'person' }, controller: { capsule: { radius: 0.3, height: 1.8, offset: [0, 0.9] }, walkSpeed: 2.6, runSpeed: 4.4, stepHeight: 0.55 } }, { keepLoaded: true, ref: 'player' }),
    object('Spawn', START, { playerSpawn: {} }),
    object('Follow camera', [0, 7, 13], { virtualCamera: { rig: 'follow', target: '$ref:player', targetOffset: [0, 1.4, 0], distance: 14, pitch: 24, fovY: 30, damping: 0.12, occlusion: 'seeThrough', priority: 10 } }, { keepLoaded: true }),

    // Two people who stand about; both stay sharp when the walker is far from them.
    object('Keeper', [2.9, 0, -3.4], { sprite: { sheet: 'keeper', animation: 'Idle', direction: 'left', randomStart: true, inFocus: true } }),
    object('Gardener', [-4.2, 0, -4.2], { sprite: { sheet: 'gardener', animation: 'Idle', direction: 'left', randomStart: true, inFocus: true } }),

    object('Lamp', [4.1, 0, -3.6], {}, { ref: 'lamp' }),
    box('Lamp post', [0, 1.1, 0], [0.125, 2.2, 0.125], 'iron', { parentId: '$ref:lamp' }),
    box('Lamp glass', [0, 2.4, 0], [0.3, 0.4, 0.3], 'lamp-glass', { parentId: '$ref:lamp' }),
    box('Lamp cap', [0, 2.65, 0], [0.5, 0.1, 0.5], 'iron', { parentId: '$ref:lamp' }),
    object('Lamp light', [0, 2.4, 0.3], { light: { type: 'point', color: '#ffb562', intensity: 14, range: 9, castShadow: true } }, { parentId: '$ref:lamp' }),

    prop('Tree on the terrace', 'tree', [-9.5, 1, -3.4], {}, trunk),
    prop('Tree by the gate', 'tree', [-5.5, 0, -9.4], { tint: '#d8e6c8' }, trunk),
    prop('Tree behind the house', 'tree', [14.2, 0, -8.6], {}, trunk),
    prop('Tree far left', 'tree', [-15.5, 0, -11.5], { tint: '#cfdcc4' }, trunk),
    prop('Tree far right', 'tree', [3.4, 0, -15.2], { tint: '#c8d8c4' }, trunk),
    prop('Tree in front, left', 'tree', [-8.6, 0, 5.6], {}, trunk),
    prop('Bush by the wall', 'bush', [-5.6, 0, -5]),
    prop('Bush by the house', 'bush', [11.2, 0, -3.7]),
    prop('Bush in front, left', 'bush', [-4.4, 0, 5]),
    prop('Bush in front, right', 'bush', [4.7, 0, 5.1]),
    prop('Long grass 1', 'long-grass', [-7.6, 0, 3]),
    prop('Long grass 2', 'long-grass', [-3.1, 0, 4.9]),
    prop('Long grass 3', 'long-grass', [3.5, 0, 5]),
    prop('Long grass 4', 'long-grass', [-11, 1, -0.9]),
  ];
}

/* -------------------------------------------------------------- look --- */

const LOOK: Command = {
  op: 'setEnvironment',
  args: {
    sceneId: SCENE,
    environment: {
      // An evening sky no brighter than a white: a daylight one would glow through the bloom and lay a veil over whatever stands before it.
      sky: { mode: 'gradient', topColor: '#7d92cc', horizonColor: '#e9c3a8', bottomColor: '#66627a', environmentIntensity: 1.6 },
      fog: { mode: 'exp2', color: '#c9a7a0', density: 0.006 },
      post: {
        // Colours stay as they were drawn (the other curves pale them).
        toneMapping: 'neutral',
        antialias: 'smaa',
        bloom: { enabled: true, strength: 0.2, radius: 0.4, threshold: 1 },
        dof: { enabled: true, focus: 14, followTarget: true, aperture: 0.0008, maxBlur: 0.006 },
        vignette: { enabled: true, darkness: 0.35, offset: 0.9 },
      },
    },
  },
};

/* ------------------------------------------------------------- main --- */

async function main(): Promise<void> {
  rmSync(join(ROOT, 'setup'), { recursive: true, force: true });
  const names = { walker: 'Walker', keeper: 'Keeper', gardener: 'Gardener' } as Record<string, string>;
  const sheets = PEOPLE.map((p) => {
    const { w, h, rgba } = page(p);
    return personSheet(p.id, names[p.id]!, asset(`${p.id}-image`, `${names[p.id]!} image`, `${p.id}.png`, png(w, h, rgba)));
  });
  const props = propsPage();
  sheets.push(propsSheet(asset('props-image', 'Props image', 'props.png', png(props.w, props.h, props.colour)), asset('props-glow', 'Props glow', 'props-glow.png', png(props.w, props.h, props.glow))));
  const blocks: Command[] = [];
  for (const block of Object.keys(BLOCKS) as Block[]) blocks.push(blockMaterial(block, asset(`${block}-texture`, `${BLOCKS[block].name} texture`, `${block}.ktx2`, await blockTexture(BLOCKS[block].tile()))));

  const pack = {
    format: 1,
    packId: TEMPLATE,
    name: 'Sprite starter setup',
    description: 'What the sprite starter makes by commands once a project exists: three people and some props as sprite sheets, their animator, five block materials with pixel-art textures, a square of blocks with a wall, a terrace and a house, the walker and the camera that follows it, two people, a lamp, plants, and the look.',
    folder: 'assets/square',
    assets,
    commands: [
      ...sheets,
      ANIMATOR,
      ...blocks,
      plain('iron', 'Iron', { color: '#2f2a33', roughness: 0.8 }),
      plain('lamp-glass', 'Lamp glass', { color: '#ffd9a0', emissive: '#ffb45a', emissiveIntensity: 1.6 }),
      ...ground(),
      ...objects(),
      LOOK,
    ],
  };
  writeFileSync(join(ROOT, 'setup', 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`setup: ${assets.length} files (${assets.reduce((n, a) => n + a.bytes, 0)} B), ${pack.commands.length} commands`);
  for (const file of readdirSync(join(ROOT, 'setup', 'assets'))) console.log(`  ${file}`);
}

await main();
