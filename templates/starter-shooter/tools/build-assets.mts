/**
 * The shooter starter's files: its pictures, the building kit, the guards'
 * outfit, the weapons, the movements of a figure with one and the sounds, all made by the scripts beside this
 * one (no third-party content). `build-template.mts` puts the course
 * together from them.
 *
 * Re-running it gives the same bytes. Name what to make (`pictures`, `kit`,
 * `weapons`, `figure`, `sounds`) or nothing for all of it.
 *
 * Run (from the repository root):
 *   npx esbuild templates/starter-shooter/tools/build-assets.mts --bundle --platform=node --format=esm \
 *     --external:ktx2-encoder --outfile=node_modules/.cache/tl-starter-shooter-assets.mjs \
 *     && node node_modules/.cache/tl-starter-shooter-assets.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { BodyRig } from '../../starter-climb/tools/body.mts';
import { bake, clipsGlb, skeletonOf } from '../../starter-climb/tools/clip-file.mts';
import { FIGURE } from './figure.mts';
import { guardPieces } from './guard.mts';
import { kit, pieceFile } from './kit.mts';
import { edges, pictures, textureFile } from './pictures.mts';
import { course } from './level.mts';
import { sounds } from './sounds.mts';
import { carriedFiles, knifeFile, pistolFile, rifleFile } from './weapon-files.mts';

// Bundled elsewhere, so the folder comes from the working directory (the repo root).
const TEMPLATE = resolve('templates', 'starter-shooter');
const OUT = join(TEMPLATE, 'setup', 'assets');

/** The clips of the player's body, on the bones of its character. */
function figure(): Uint8Array {
  const rig = new BodyRig(skeletonOf(join(TEMPLATE, 'assets', 'Character.glb')));
  return clipsGlb(rig.bones, FIGURE.map((c) => bake(rig, c)), 'templates/starter-shooter/tools/figure.mts');
}

const MAKES: Readonly<Record<string, () => Promise<Iterable<readonly [file: string, bytes: Uint8Array]>>>> = {
  pictures: async () => [...(await Promise.all(Object.entries(pictures()).map(async ([file, p]) => [`${file}.ktx2`, await textureFile(p.picture, p.kind)] as const))), ['hurt-edges.png', edges()]],
  kit: async () => [...Object.entries({ ...(await kit()), ...(await guardPieces()), ground: { ...course(), name: 'Ground' } }).map(([id, p]) => [`${id}.glb`, pieceFile(p)] as const)],
  weapons: async () => [['rifle.glb', await rifleFile()], ['pistol.glb', await pistolFile()], ['knife.glb', await knifeFile()], ...carriedFiles()],
  figure: async () => [['figure.glb', figure()]],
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
