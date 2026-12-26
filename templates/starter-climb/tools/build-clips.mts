/**
 * The climbing clips of the starter character, `setup/assets/Climbing.glb`:
 * bones and clips only (an animation file for the character's rig).
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-climb/tools/build-clips.mts --bundle --platform=node \
 *     --format=esm --outfile=node_modules/.cache/tl-climb-clips.mjs && node node_modules/.cache/tl-climb-clips.mjs
 */
import process from 'node:process';

import { writeClips } from './bake.mts';
import { CLIPS } from './clips.mts';

writeClips(process.argv[2] ?? 'templates/starter-climb/setup/assets/Climbing.glb', CLIPS, 'templates/starter-climb/tools/build-clips.mts');
