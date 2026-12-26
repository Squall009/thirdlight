/**
 * The climbing clips of the starter character, `setup/assets/Climbing.glb`:
 * bones and clips only (an animation file for the character's rig).
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-climb/tools/build-clips.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-climb-clips.mjs && node node_modules/.cache/tl-climb-clips.mjs
 */
import { writeFileSync } from 'node:fs';
import process from 'node:process';

import { BodyRig } from './body.mts';
import { bake, clipsGlb, skeletonOf } from './clip-file.mts';
import { CLIPS } from './clips.mts';

const CHARACTER = 'templates/starter/assets/Character.glb';
const OUT = process.argv[2] ?? 'templates/starter-climb/setup/assets/Climbing.glb';

const rig = new BodyRig(skeletonOf(CHARACTER));
const glb = clipsGlb(rig.bones, CLIPS.map((c) => bake(rig, c)), 'templates/starter-climb/tools/build-clips.mts');
writeFileSync(OUT, glb);
console.log(`${CLIPS.length} clips, ${(glb.length / 1024).toFixed(0)} KB`);
