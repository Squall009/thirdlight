/**
 * What people do in the street starter besides walking,
 * `setup/assets/Street.glb`: bones and clips only (an animation file for the
 * starter character's rig).
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-street/tools/build-clips.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-street-clips.mjs && node node_modules/.cache/tl-street-clips.mjs
 */
import { writeFileSync } from 'node:fs';
import process from 'node:process';

import { BodyRig } from '../../starter-climb/tools/body.mts';
import { bake, clipsGlb, skeletonOf } from '../../starter-climb/tools/clip-file.mts';
import { CLIPS } from './clips.mts';

const CHARACTER = 'templates/starter/assets/Character.glb';
const OUT = process.argv[2] ?? 'templates/starter-street/setup/assets/Street.glb';

const rig = new BodyRig(skeletonOf(CHARACTER));
const glb = clipsGlb(rig.bones, CLIPS.map((c) => bake(rig, c)), 'templates/starter-street/tools/build-clips.mts');
writeFileSync(OUT, glb);
console.log(`${CLIPS.length} clips, ${(glb.length / 1024).toFixed(0)} KB`);
