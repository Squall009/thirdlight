/**
 * What the motion starter's usual way plays, a clip for each state,
 * `setup/assets/Usual.glb`: the climbing moves, the staggers and the shove as
 * they are made in place, bones and clips only (an animation file for the
 * character's rig).
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-motion/tools/build-usual.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-motion-usual.mjs && node node_modules/.cache/tl-motion-usual.mjs
 */
import { writeFileSync } from 'node:fs';
import process from 'node:process';

import { BodyRig } from '../../starter-climb/tools/body.mts';
import { bake, clipsGlb, skeletonOf } from '../../starter-climb/tools/clip-file.mts';
import { CLIPS } from '../../starter-climb/tools/clips.mts';
import { SHOVE, STAGGERS } from '../../starter-street/tools/clips.mts';

const CHARACTER = 'templates/starter/assets/Character.glb';
const OUT = process.argv[2] ?? 'templates/starter-motion/setup/assets/Usual.glb';

const all = [...CLIPS, ...STAGGERS, SHOVE];
const rig = new BodyRig(skeletonOf(CHARACTER));
const glb = clipsGlb(rig.bones, all.map((clip) => bake(rig, clip)), 'templates/starter-motion/tools/build-usual.mts');
writeFileSync(OUT, glb);
console.log(`${all.length} clips, ${(glb.length / 1024).toFixed(0)} KB`);
