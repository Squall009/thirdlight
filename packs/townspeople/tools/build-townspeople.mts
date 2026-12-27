/**
 * The Townspeople pack: people with a day of their own for any project, and
 * the clock, the places, the doors and the lamps they need. Its scripts and
 * the library they share are in `scripts/` and `libraries/`; this makes the
 * models, the picture and the sounds, and writes `pack.json`: the files, the
 * animator (`animator.mts`), what the screen shows (`screen.mts`) and the
 * prefabs (`pieces.mts`). What they do besides walking is a file of its own
 * (`build-clips.mts` makes it). The recorded people who walk and are pushed
 * are the motion starter's, the character is the 2D starter's (links).
 * Re-running it gives the same bytes.
 *
 * Run (from the repository root):
 *   npx esbuild packs/townspeople/tools/build-townspeople.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-townspeople.mjs && node node_modules/.cache/tl-townspeople.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { skeletonOf } from '../../../templates/starter-climb/tools/clip-file.mts';
import type { MatchedClips } from '../../../templates/starter-motion/tools/matched.mts';
import { clipsOf, packAsset, plain, upperBody, type Command, type PackAsset } from '../../../templates/starter-motion/tools/pieces.mts';
import { thump } from '../../../templates/starter-street/tools/sounds.mts';
import { personAnimator } from './animator.mts';
import { rightPalm } from './clips.mts';
import { CHARACTER, prefabs } from './pieces.mts';
import { bench, broom, doorLeaf, flame, lamp, lampGlass, pole, thingsPicture } from './props.mts';
import { SCREEN } from './screen.mts';
import { cry, door, lampLit } from './sounds.mts';

// Bundled elsewhere, so the folders come from the working directory (the repo root).
const PACK = resolve('packs', 'townspeople');
const SCRIPTS = [
  { behaviorId: 'town-day', displayName: 'Day of a town', files: ['src/index.ts', 'src/check.ts'] },
  { behaviorId: 'town-person', displayName: 'Townsperson', files: ['src/index.ts', 'src/body.ts', 'src/day.ts', 'src/fear.ts', 'src/help.ts', 'src/manners.ts', 'src/state.ts'] },
  { behaviorId: 'town-place', displayName: 'Place in a town', files: ['src/index.ts'] },
  { behaviorId: 'town-door', displayName: 'Front door', files: ['src/index.ts'] },
  { behaviorId: 'town-lamp', displayName: 'Street lamp', files: ['src/index.ts'] },
];
const LIBRARY = { libraryId: 'town', name: 'Town', files: ['src/index.ts', 'src/clock.ts', 'src/lines.json', 'src/places.ts', 'src/plan.ts', 'src/vectors.ts', 'src/words.ts'] };

async function main(): Promise<void> {
  const assets: PackAsset[] = [];
  const listed = (assetId: string, kind: PackAsset['kind'], name: string, file: string, bytes: Uint8Array): Uint8Array => {
    assets.push(packAsset(assetId, kind, `${name} (Townspeople)`, file, bytes));
    return bytes;
  };
  const add = (assetId: string, kind: PackAsset['kind'], name: string, file: string, bytes: Uint8Array): void => {
    writeFileSync(join(PACK, 'assets', file), listed(assetId, kind, name, file, bytes));
  };
  const found = (assetId: string, name: string, file: string): Uint8Array => listed(assetId, 'model', name, file, readFileSync(join(PACK, 'assets', file)));

  const character = found(CHARACTER, 'Person', 'Person.glb');
  const people: MatchedClips = { own: clipsOf(CHARACTER, character), movement: clipsOf('town-movement', found('town-movement', 'Movement', 'Movement.glb')), pushes: clipsOf('town-pushes', found('town-pushes', 'Pushes', 'Pushes.glb')) };
  const clips = clipsOf('town-clips', found('town-clips', 'What people do', 'Townspeople.glb'));
  add('town-things-picture', 'texture', 'Things', 'things.ktx2', await thingsPicture());
  for (const [id, name, bytes] of [
    ['town-bench', 'Bench', bench()], ['town-lamp-post', 'Street lamp', lamp()], ['town-lamp-glass', 'Lamp glass', lampGlass()], ['town-door-leaf', 'Door', doorLeaf()], ['town-broom', 'Broom', broom()], ['town-pole', 'Pole', pole()], ['town-flame', 'Flame', flame()],
  ] as const) add(id, 'model', name, `${id.slice('town-'.length)}.glb`, bytes);
  for (const [id, name, bytes] of [['town-door-sound', 'Door', door()], ['town-lamp-sound', 'Lamp', lampLit()], ['town-scream', 'Cry', cry()], ['town-bump', 'Bump', thump()]] as const) add(id, 'audio', name, `${id.slice('town-'.length)}.wav`, bytes);

  const upper = upperBody(character);
  const commands: Command[] = [
    ...['town-movement', 'town-pushes', 'town-clips'].map((assetId) => ({ op: 'setAssetOptions', args: { assetId, clipsFor: CHARACTER } })),
    personAnimator(people, clips, upper, upper.filter((bone) => /^(shoulder|upperarm|lowerarm|hand).*_R$/.test(bone))),
    SCREEN,
    plain('town-things', 'Things of the town', '#ffffff', {}, { map: 'town-things-picture' }),
    plain('town-glass', 'Lamp glass', '#f1ead8', { roughness: 0.35 }),
    plain('town-dark', 'Dark doorway', '#07080a', { roughness: 1 }),
    plain('town-flame', 'Flame', '#ffcf8a', { emissive: '#ff9c3a', emissiveIntensity: 3 }),
    ...prefabs(rightPalm(skeletonOf(join(PACK, 'assets', 'Person.glb')))),
  ];
  const pack = {
    format: 1,
    packId: 'townspeople',
    name: 'Townspeople',
    description: 'People with a day of their own: they work, shop, talk, sit on benches, sweep, light the lamps in the evening and go home at night, each by a line of text. They greet players, mind being run into, run from danger and hide, call the guard and come back. With a clock of the day, meeting points, benches, lamps and front doors as prefabs, and their scripts to change.',
    folder: 'assets/townspeople',
    assets, libraries: [LIBRARY], scripts: SCRIPTS, commands,
  };
  writeFileSync(join(PACK, 'pack.json'), `${JSON.stringify(pack, null, 1)}\n`);
  console.log(`townspeople: ${assets.length} files (${assets.reduce((n, a) => n + a.bytes, 0)} B), ${commands.length} commands`);
}

await main();
