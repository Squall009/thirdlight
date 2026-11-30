/**
 * The 3D starter template: 3D physics, the starter's character with the
 * controller on a spawn point, a follow / orbit camera, a sun and the
 * physical sky, and a small square of flat voxel ground whose grass grows
 * the Basic Kit's Meadow. No game rules.
 *
 * What a new project gets comes from three places, so nothing is copied:
 * - `thirdlight/` and `assets/` (the project as a new one starts, in the
 *   current storage and schema versions; change it by opening a project made
 *   from the template and copying its files back): the 3D settings, the
 *   character (the 2D starter's file, `assets/Character.glb` links to it),
 *   the player, its spawn and the lights;
 * - `template.json` `packs: ["basic-kit"]`: the engine's Basic Kit, added
 *   from `packs/basic-kit/pack.json` when the project is made, so the
 *   template always has the kit's plants and dressings as the engine ships
 *   them;
 * - `setup/pack.json` (a pack of ordinary commands, run after the kit): the
 *   scene's look, the grass and gravel materials (the world mode's own
 *   starter grounds, naming the kit's Meadow and Gravel), the voxel world
 *   (`createVoxelWorld`, flat grass over a square) and the object that
 *   streams it, and the camera.
 *
 * The script writes the setup pack. Re-running it gives the same bytes.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-3d/tools/build-template.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-starter-3d.mjs \
 *     && node node_modules/.cache/tl-starter-3d.mjs
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { NEW_PROJECT_ENVIRONMENT } from '@thirdlight/project-model';
import { STARTER_GROUNDS, starterGround, type StarterGround } from '../../../packages/editor/src/session/world-mode';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const ROOT = resolve('templates', 'starter-3d');
const PROJECT_ID = 'starter-3d';
/** The player's id in the template's scene (the follow camera targets it). */
const PLAYER_ID = 'model-000001';
/** The world's folder name (`voxels/<name>/`). */
const WORLD = 'ground';
/** The ground's square, metres from the origin on x and z, and its top (the player stands on y = 0). */
const GROUND = { half: 32, top: 0 } as const;

/** The two ground materials, as the world mode makes its starter grounds; each names the Basic Kit's dressing (added before the setup). */
const MATERIALS: readonly { readonly ground: StarterGround; readonly materialId: string; readonly voxelId: number }[] = [
  { ground: STARTER_GROUNDS.find((g) => g.id === 'grass')!, materialId: 'starter-grass', voxelId: 1 },
  { ground: STARTER_GROUNDS.find((g) => g.id === 'gravel')!, materialId: 'starter-gravel', voxelId: 2 },
];

const T = (x: number, y: number, z: number): Record<string, unknown> => ({ position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });

function setupCommands(playerId: string): Record<string, unknown>[] {
  const kitDressings = MATERIALS.map((m) => ({ dressingId: m.ground.dressing }));
  return [
    // The physical sky every new project starts with, and a light haze. Edges are smoothed by SMAA, not the
    // renderer's MSAA: ground cover's thin blades make 4x MSAA cost about 5 ms more GPU a frame at 1080p on an
    // integrated GPU.
    {
      op: 'setEnvironment',
      args: {
        sceneId: 'scene-main',
        environment: {
          sky: { ...NEW_PROJECT_ENVIRONMENT.sky },
          fog: { mode: 'exp2', color: '#9fbfe3', density: 0.0015 },
          post: { antialias: 'smaa' },
        },
      },
    },
    // The ground materials first: a flat start names its material by voxel id, which must be a terrain material.
    ...MATERIALS.map((m) => ({ op: 'setMaterial', args: { material: starterGround(m.ground, m.materialId, m.voxelId, kitDressings) } })),
    // The world: grass up to y = 0 over the square (the gravel is the palette's second ground, laid by the user).
    { op: 'createVoxelWorld', args: { world: WORLD, start: { kind: 'flat', height: GROUND.top, material: MATERIALS[0]!.voxelId, min: [-GROUND.half, -GROUND.half], max: [GROUND.half, GROUND.half] } } },
    { op: 'createEntity', args: { sceneId: 'scene-main', kind: 'group', name: 'Ground', transform: T(0, 0, 0), components: { voxelWorld: { world: WORLD } } } },
    // The camera: follows and orbits the player.
    { op: 'createEntity', args: { sceneId: 'scene-main', kind: 'group', name: 'Follow camera', transform: T(0, 4, 9), components: { virtualCamera: { rig: 'follow', target: playerId, targetOffset: [0, 1.2, 0], distance: 8, pitch: 18, damping: 0.15, priority: 10 } } } },
  ];
}

function main(): void {
  const pack = {
    format: 1,
    packId: PROJECT_ID,
    name: '3D starter setup',
    description: 'What the 3D starter makes by commands once a project exists: the scene’s sky, a grass and a gravel material naming the Basic Kit’s Meadow and Gravel, a voxel world of flat grass over a 64 m square and the object that streams it, the camera.',
    folder: 'assets/ground',
    assets: [],
    commands: setupCommands(PLAYER_ID),
  };
  writeFileSync(join(ROOT, 'setup', 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`setup: ${pack.commands.length} commands`);
}

main();
