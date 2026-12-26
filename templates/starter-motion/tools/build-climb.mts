/**
 * The motion starter's moves with the hands, `setup/assets/Climbing.glb`
 * (`climb-clips.mts`): bones and clips only, an animation file for the
 * character's rig, with the way each clip goes on its `root` bone.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-motion/tools/build-climb.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-motion-climb.mjs && node node_modules/.cache/tl-motion-climb.mjs
 */
import { writeFileSync } from 'node:fs';
import process from 'node:process';

import { MOVES } from './climb-clips.mts';
import { BodyRig } from '../../starter-climb/tools/body.mts';
import { bake, clipsGlb, skeletonOf } from '../../starter-climb/tools/clip-file.mts';

const CHARACTER = 'templates/starter/assets/Character.glb';
const OUT = process.argv[2] ?? 'templates/starter-motion/setup/assets/Climbing.glb';

const rig = new BodyRig(skeletonOf(CHARACTER));
const glb = clipsGlb(rig.bones, MOVES.map(({ clip }) => bake(rig, clip)), 'templates/starter-motion/tools/build-climb.mts');
writeFileSync(OUT, glb);
console.log(`${MOVES.length} clips, ${(glb.length / 1024).toFixed(0)} KB`);
