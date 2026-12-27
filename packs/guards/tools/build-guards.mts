/**
 * The Guards pack: enemies who walk their rounds, notice the players and
 * fight as a group from behind cover, allies who go along with a player, and
 * a gun to try them with, for any project. Its scripts and the library they
 * share are in `scripts/` and `libraries/`; this makes the models, the
 * movements, the pictures and the sounds, and writes `pack.json`: the files,
 * the animator (`animator.mts`), what the screen shows (`screen.mts`) and the
 * prefabs (`pieces.mts`). The rifle, the movements, the pictures and the
 * sounds are made by the shooter starter's scripts, which is played with
 * them; the character is the 2D starter's (a link). Re-running it gives the
 * same bytes.
 *
 * Run (from the repository root):
 *   npx esbuild packs/guards/tools/build-guards.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-guards.mjs && node node_modules/.cache/tl-guards.mjs
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { BodyRig } from '../../../templates/starter-climb/tools/body.mts';
import { bake, clipsGlb, skeletonOf } from '../../../templates/starter-climb/tools/clip-file.mts';
import { clipsOf, packAsset, plain, type Command, type PackAsset } from '../../../templates/starter-motion/tools/pieces.mts';
import { FIGURE } from '../../../templates/starter-shooter/tools/figure.mts';
import { pieceFile } from '../../../templates/starter-shooter/tools/kit.mts';
import { edges, pictureFiles } from '../../../templates/starter-shooter/tools/pictures.mts';
import { sounds } from '../../../templates/starter-shooter/tools/sounds.mts';
import { clipsBy } from '../../../templates/starter-shooter/tools/states.mts';
import { carriedFile } from '../../../templates/starter-shooter/tools/weapon-files.mts';
import { figureAnimator } from './animator.mts';
import { EFFECTS } from './effects.mts';
import { outfit } from './outfit.mts';
import { CHARACTER, prefabs } from './pieces.mts';
import { SCREENS } from './screen.mts';
import { PICTURES, SOUNDS } from './shared.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const PACK = resolve('packs', 'guards');
const MOVEMENTS = 'guard-movements';

/** The material each slot of the models wears. */
const WEARS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  vest: { paint: 'guard-paint', dark: 'guard-dark', mark: 'guard-mark' },
  helmet: { paint: 'guard-paint', dark: 'guard-dark', mark: 'guard-mark' },
  visor: { lamp: 'guard-lamp' },
  rifle: { steel: 'guard-steel', dark: 'guard-dark', mark: 'guard-mark' },
  streak: { streak: 'guard-streak' },
};
const painted = (materialId: string, name: string, color: string): Command => plain(materialId, name, color, { roughness: 0.55 }, { map: 'guard-paintwork' });
const MATERIALS: readonly Command[] = [
  painted('guard-paint', 'Paint of a guard', '#e6e8e4'),
  painted('guard-paint-ally', 'Paint of an ally', '#3f78b5'),
  painted('guard-mark', 'Marking orange', '#f07a2a'),
  plain('guard-dark', 'Dark metal', '#33383d', { roughness: 0.5, metalness: 0.4 }),
  plain('guard-steel', 'Steel', '#96989a', { roughness: 0.45, metalness: 0.5 }),
  plain('guard-lamp', 'Lamp of a visor', '#ffffff', { emissive: '#fff2d8', emissiveIntensity: 2 }),
  plain('guard-streak', 'Tracer', '#000000', { emissive: '#ffc27a', emissiveIntensity: 10 }),
  // Laid over the surface a bullet struck.
  { op: 'setMaterial', args: { material: { materialId: 'guard-hole', name: 'Bullet hole', shader: 'decal', params: {}, textures: { map: 'guard-hole-picture', normalMap: 'guard-hole-normal' } } } },
];

/** What a project of its own may lack: the tags that tell the two sides apart, and the controls of the gun. */
const NEEDS = {
  tags: ['foe', 'ally'],
  actions: [
    { name: 'fire', type: 'button', map: 'gameplay', bindings: [{ kind: 'pointerButton', button: 'left' }, { kind: 'gamepadButton', button: 7 }] },
    { name: 'reload', type: 'button', map: 'gameplay', bindings: [{ kind: 'key', code: 'KeyR' }, { kind: 'gamepadButton', button: 2 }] },
  ],
};

const files = (folder: string): string[] => readdirSync(join(PACK, folder, 'src')).sort().map((file) => `src/${file}`);

async function main(): Promise<void> {
  const assets: PackAsset[] = [];
  const listed = (assetId: string, kind: PackAsset['kind'], name: string, file: string, bytes: Uint8Array, wears?: Readonly<Record<string, string>>): void =>
    void assets.push({ ...packAsset(assetId, kind, `${name} (Guards)`, file, bytes), ...(wears !== undefined ? { materials: wears } : {}) });
  const add = (assetId: string, kind: PackAsset['kind'], name: string, file: string, bytes: Uint8Array, wears?: Readonly<Record<string, string>>): void => {
    writeFileSync(join(PACK, 'assets', file), bytes);
    listed(assetId, kind, name, file, bytes, wears);
  };

  const character = readFileSync(join(PACK, 'assets', 'Character.glb'));
  listed(CHARACTER, 'model', 'Character', 'Character.glb', character);
  const rig = new BodyRig(skeletonOf(join(PACK, 'assets', 'Character.glb')));
  const movements = clipsGlb(rig.bones, FIGURE.map((clip) => bake(rig, clip)), 'templates/starter-shooter/tools/figure.mts');
  add(MOVEMENTS, 'model', 'Movements with a weapon', 'movements.glb', movements);
  for (const [what, piece] of Object.entries(await outfit())) add(`guard-${what}`, 'model', piece.name, `${what}.glb`, pieceFile(piece), WEARS[what]);
  add('guard-rifle', 'model', 'Rifle', 'rifle.glb', carriedFile('rifle'), WEARS['rifle']);

  for (const [there, [file, assetId, name]] of Object.entries(PICTURES)) {
    const [picture, faces] = await pictureFiles(there);
    add(assetId, 'texture', name, `${file}.ktx2`, picture![1]);
    if (faces !== undefined) add(`guard-${file}-normal`, 'texture', `${name} (normal map)`, `${file}-normal.ktx2`, faces[1]);
  }
  add('guard-hurt-edges', 'texture', 'Red edges', 'hurt-edges.png', edges());
  const all = sounds();
  for (const [there, file] of Object.entries(SOUNDS)) add(`guard-${file}`, 'audio', all[there]!.name, `${file}.wav`, all[there]!.wav);

  const commands: Command[] = [
    { op: 'setAssetOptions', args: { assetId: MOVEMENTS, clipsFor: CHARACTER } },
    ...MATERIALS, ...EFFECTS, ...SCREENS,
    figureAnimator(clipsBy(clipsOf(CHARACTER, character), clipsOf(MOVEMENTS, movements))),
    ...prefabs(rig),
  ];
  const pack = {
    format: 1,
    packId: 'guards',
    name: 'Guards',
    description: 'Enemies for any project: they walk their rounds, look up at a noise, and once they have found a player they fight as a group. They fire from behind cover, take turns, go round the side, duck under fire, reload, and search where they lost sight of you. With allies who go along with a player and fight on their side, a gun to try them with, and their scripts to change.',
    folder: 'assets/guards',
    assets,
    libraries: [{ libraryId: 'guards', name: 'Guards', files: files('libraries/guards') }],
    scripts: [
      { behaviorId: 'guard', displayName: 'Guard', files: files('scripts/guard') },
      { behaviorId: 'guard-gun', displayName: 'Gun for the player', files: files('scripts/guard-gun') },
    ],
    needs: NEEDS,
    commands,
  };
  writeFileSync(join(PACK, 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`guards: ${assets.length} files (${assets.reduce((n, a) => n + a.bytes, 0)} B), ${commands.length} commands`);
}

await main();
