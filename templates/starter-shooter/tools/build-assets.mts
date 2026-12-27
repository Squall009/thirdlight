/**
 * The shooter starter's files: its pictures, the building kit, the weapons
 * and the sounds, all made by the scripts beside this one (no third-party
 * content). `build-template.mts` puts the course together from them. What
 * the guards need as well (their movements, which are the player's too, the
 * rifle they carry, dust, shots, steps) the same scripts make for the Guards
 * pack, `packs/guards`, which the course is built on.
 *
 * Re-running it gives the same bytes. Name what to make (`pictures`, `kit`,
 * `weapons`, `sounds`) or nothing for all of it.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-shooter/tools/build-assets.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-shooter-assets.mjs \
 *     && node node_modules/.cache/tl-starter-shooter-assets.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { PICTURES as PACK_PICTURES, SOUNDS as PACK_SOUNDS } from '../../../packs/guards/tools/shared.mts';
import { kit, pieceFile } from './kit.mts';
import { course } from './level.mts';
import { PICTURES, pictureFiles } from './pictures.mts';
import { sounds } from './sounds.mts';
import { carriedFile, knifeFile, pistolFile, rifleFile } from './weapon-files.mts';

// Bundled elsewhere, so the folder comes from the working directory (the repo root).
const OUT = resolve('templates', 'starter-shooter', 'setup', 'assets');

const MAKES: Readonly<Record<string, () => Promise<Iterable<readonly [file: string, bytes: Uint8Array]>>>> = {
  pictures: async () => (await Promise.all(PICTURES.filter((name) => PACK_PICTURES[name] === undefined).map(pictureFiles))).flat(),
  kit: async () => Object.entries({ ...(await kit()), ground: { ...course(), name: 'Ground' } }).map(([id, p]) => [`${id}.glb`, pieceFile(p)] as const),
  weapons: async () => [['rifle.glb', await rifleFile()], ['pistol.glb', await pistolFile()], ['knife.glb', await knifeFile()], ['pistol-carried.glb', carriedFile('pistol')], ['knife-carried.glb', carriedFile('knife')]],
  sounds: async () => Object.entries(sounds()).filter(([id]) => PACK_SOUNDS[id] === undefined).map(([id, s]) => [`${id}.wav`, s.wav] as const),
};

const asked = process.argv.slice(2);
mkdirSync(OUT, { recursive: true });
for (const [what, make] of Object.entries(MAKES)) {
  if (asked.length > 0 && !asked.includes(what)) continue;
  let bytes = 0;
  let files = 0;
  for (const [file, data] of await make()) {
    writeFileSync(join(OUT, file), data);
    bytes += data.byteLength;
    files += 1;
  }
  console.log(`${what}: ${files} files, ${bytes} B`);
}
