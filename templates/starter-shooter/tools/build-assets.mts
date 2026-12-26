/**
 * The shooter starter's files: its pictures, the building kit, the weapons
 * and the sounds, all made by the scripts beside this one (no third-party
 * content). `build-template.mts` puts the course together from them.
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

import { kit, pieceFile } from './kit.mts';
import { edges, pictures, textureFile } from './pictures.mts';
import { course } from './level.mts';
import { sounds } from './sounds.mts';
import { knifeFile, pistolFile, rifleFile } from './weapon-files.mts';

// Bundled elsewhere, so the folder comes from the working directory (the repo root).
const OUT = resolve('templates', 'starter-shooter', 'setup', 'assets');

const MAKES: Readonly<Record<string, () => Promise<Iterable<readonly [file: string, bytes: Uint8Array]>>>> = {
  pictures: async () => [...(await Promise.all(Object.entries(pictures()).map(async ([file, p]) => [`${file}.ktx2`, await textureFile(p.picture, p.kind)] as const))), ['hurt-edges.png', edges()]],
  kit: async () => [...Object.entries({ ...(await kit()), ground: { ...course(), name: 'Ground' } }).map(([id, p]) => [`${id}.glb`, pieceFile(p)] as const)],
  weapons: async () => [['rifle.glb', await rifleFile()], ['pistol.glb', await pistolFile()], ['knife.glb', await knifeFile()]],
  sounds: async () => Object.entries(sounds()).map(([id, s]) => [`${id}.wav`, s.wav] as const),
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
