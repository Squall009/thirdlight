/**
 * What people do in the street starter besides walking,
 * `setup/assets/Street.glb`: bones and clips only (an animation file for the
 * starter character's rig).
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-street/tools/build-clips.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-street-clips.mjs && node node_modules/.cache/tl-street-clips.mjs
 */
import process from 'node:process';

import { writeClips } from '../../starter-climb/tools/bake.mts';
import { CLIPS } from './clips.mts';

writeClips(process.argv[2] ?? 'templates/starter-street/setup/assets/Street.glb', CLIPS, 'templates/starter-street/tools/build-clips.mts');
