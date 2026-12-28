/**
 * Breakable Concrete: a concrete that wears its damage. The wall cracks, then
 * loses its skin round the steel in it, then stands shattered, its breaks show
 * the stone inside with bars left in it, and what falls lies as rubble: five
 * voxel materials whose textures are made here (`concrete-maps.mts`), the
 * first naming the others as what it breaks into.
 *
 * The script writes the fifteen textures (KTX2 with every mip level, as voxel
 * textures must be: the colour ETC1S with its height in alpha, the normals
 * UASTC, occlusion, roughness and metalness ETC1S) and `pack.json`. The five
 * surfaces are made side by side, each in its own thread, in a few minutes.
 * Re-running it gives the same bytes.
 *
 * Run (from the repository root):
 *   npx esbuild packs/breakable-concrete/tools/build-breakable-concrete.mts --bundle \
 *     --platform=node --format=esm --external:ktx2-encoder \
 *     --outfile=node_modules/.cache/tl-breakable-concrete.mjs \
 *     && node node_modules/.cache/tl-breakable-concrete.mjs [--maps <dir>] [--size <texels>]
 *
 * `--maps <dir>` also writes every map there as a PNG, to look at or to paint
 * over. `--size` (2048 unless given, a power of two) is the side of a wall's
 * colour: the pack ships 512 texels a metre, what the lower quality levels
 * keep; 4096 is the engine's full wall density.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { crc32, deflateSync } from 'node:zlib';

import * as ktx2 from 'ktx2-encoder';
import type { MaterialDef } from '@thirdlight/project-model';
import { brokenConcrete, concrete, GROUND_TILE_METRES, insideConcrete, rubble, shatteredConcrete, WALL_TILE_METRES, type SurfaceMaps } from './concrete-maps.mts';

// Bundled elsewhere, so the pack folder comes from the working directory (the repo root).
const ROOT = resolve('packs', 'breakable-concrete');
const ASSETS = join(ROOT, 'assets');
const PACK = 'breakable-concrete';

/** The maps of a texture set, as the material names them, and how each is encoded: `half` at half the colour's side (what the light shows of them there cannot be told from the whole, at a quarter of the bytes). */
const MAPS = {
  albedo: { label: 'colour and height', fine: false, half: false },
  // ETC1S keeps one tint for each 4 × 4 texels: a normal map of broken stone would show the blocks.
  normal: { label: 'normal', fine: true, half: true },
  orm: { label: 'occlusion, roughness, metal', fine: false, half: true },
} as const;
type MapName = keyof typeof MAPS;

interface Surface {
  readonly id: string;
  readonly name: string;
  readonly make: (size: number) => SurfaceMaps;
  /** Its texture's side as a share of the wall's (the ground's and the inside's tile is half as wide: the same texels a metre). */
  readonly scale: number;
}

const HALF_WIDE = GROUND_TILE_METRES / WALL_TILE_METRES;

const SURFACES: readonly Surface[] = [
  { id: PACK, name: 'Breakable concrete', make: concrete, scale: 1 },
  { id: `${PACK}-broken`, name: 'Breakable concrete, broken', make: brokenConcrete, scale: 1 },
  { id: `${PACK}-shattered`, name: 'Breakable concrete, shattered', make: shatteredConcrete, scale: 1 },
  { id: `${PACK}-inside`, name: 'Breakable concrete, inside', make: insideConcrete, scale: HALF_WIDE },
  { id: `${PACK}-rubble`, name: 'Concrete rubble', make: rubble, scale: HALF_WIDE },
];

const textureId = (surface: string, map: MapName): string => `${surface}-${map}`;
const textureFile = (surface: string, map: MapName): string => `textures/${textureId(surface, map)}.ktx2`;

const argument = (name: string): string | undefined => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? undefined : process.argv[at + 1];
};

/** An 8-bit RGBA image as a PNG file (no filter: these are to look at). */
function pngOf(size: number, rgba: Uint8Array): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 6, 0, 0, 0], 8);
  const rows = Buffer.alloc(size * (size * 4 + 1));
  for (let r = 0; r < size; r++) rows.set(rgba.subarray(r * size * 4, (r + 1) * size * 4), r * (size * 4 + 1) + 1);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows, { level: 6 })), chunk('IEND', new Uint8Array(0))]);
}

/** A map at half its side: each texel the mean of four (of normals, turned to length one again). */
function halved(size: number, rgba: Uint8Array, normals: boolean): Uint8Array {
  const half = size / 2;
  const out = new Uint8Array(half * half * 4);
  for (let r = 0; r < half; r++) for (let c = 0; c < half; c++) {
    const at = (r * 2 * size + c * 2) * 4;
    const sum = [0, 1, 2, 3].map((k) => rgba[at + k]! + rgba[at + 4 + k]! + rgba[at + size * 4 + k]! + rgba[at + size * 4 + 4 + k]!);
    if (normals) {
      const n = sum.slice(0, 3).map((v) => v / 510 - 1);
      const long = Math.hypot(...n);
      n.forEach((v, k) => (sum[k] = ((v / long) * 0.5 + 0.5) * 1020));
    }
    out.set(sum.map((v) => Math.round(v / 4)), (r * half + c) * 4);
  }
  return out;
}

async function encoded(m: SurfaceMaps, map: MapName): Promise<Uint8Array> {
  const colour = map === 'albedo';
  const { fine, half } = MAPS[map];
  const size = half ? m.size / 2 : m.size;
  const data = half ? halved(m.size, m[map], map === 'normal') : m[map];
  return ktx2.encodeToKTX2(new Uint8Array(0), {
    imageDecoder: async () => ({ width: size, height: size, data }),
    isUASTC: fine,
    generateMipmap: true,
    isKTX2File: true,
    isNormalMap: map === 'normal',
    isPerceptual: colour,
    isSetKTX2SRGBTransferFunc: colour,
    ...(fine ? { needSupercompression: true, enableRDO: true, rdoQualityLevel: 8 } : { qualityLevel: colour ? 220 : 128 }),
    enableDebug: false,
  });
}

/** One surface, in its own thread: its maps made, encoded and written; its material's depth answered. */
async function makeSurface(index: number, size: number, pngs: string | undefined): Promise<number> {
  const s = SURFACES[index]!;
  const m = s.make(size * s.scale);
  for (const map of Object.keys(MAPS) as MapName[]) {
    if (pngs !== undefined) writeFileSync(join(pngs, `${textureId(s.id, map)}.png`), pngOf(m.size, m[map]));
    writeFileSync(join(ASSETS, textureFile(s.id, map)), await encoded(m, map));
  }
  return m.heightDepth;
}

/** The materials, what the concrete names before the concrete. The walls blend into each other over the same width. */
function materials(depths: readonly number[]): MaterialDef[] {
  const [wall, broken, shattered, inside, ground] = SURFACES.map((s, i) => ({
    ...s,
    heightDepth: depths[i]!,
    surfaces: { wall: Object.fromEntries((Object.keys(MAPS) as MapName[]).map((m) => [m, textureId(s.id, m)])) },
  })) as [Made, Made, Made, Made, Made];
  const WALL_BLEND_METRES = 0.4;
  const look = (s: Made): MaterialDef => ({ materialId: s.id, name: s.name, shader: 'standard', params: { color: '#ffffff', roughness: 1, metalness: 1 }, textures: {}, physical: { profile: 'stone' }, voxel: { use: 'construction', tileMetres: WALL_TILE_METRES, heightDepth: s.heightDepth, blendMetres: WALL_BLEND_METRES, surfaces: s.surfaces } } as unknown as MaterialDef);
  const insideMaterial = look(inside);
  const rubbleMaterial = look(ground);
  const concreteMaterial = look(wall);
  return [
    look(broken),
    look(shattered),
    { ...insideMaterial, voxel: { ...insideMaterial.voxel!, tileMetres: GROUND_TILE_METRES } },
    { ...rubbleMaterial, voxel: { ...rubbleMaterial.voxel!, use: 'terrain', tileMetres: GROUND_TILE_METRES } },
    { ...concreteMaterial, voxel: { ...concreteMaterial.voxel!, damage: { looks: [{ material: broken.id, from: 11 }, { material: shattered.id, from: 6 }], edge: 'rebar', inside: inside.id, rubble: { material: ground.id } } } },
  ];
}
interface Made extends Surface {
  readonly heightDepth: number;
  readonly surfaces: NonNullable<NonNullable<MaterialDef['voxel']>['surfaces']>;
}

async function main(): Promise<void> {
  const size = Number(argument('size') ?? 2048);
  if (!Number.isInteger(Math.log2(size)) || size < 256 || size > 4096) throw new Error('--size is a power of two, 256-4096');
  const pngs = argument('maps');
  mkdirSync(join(ASSETS, 'textures'), { recursive: true });
  if (pngs !== undefined) mkdirSync(pngs, { recursive: true });
  const depths = await Promise.all(SURFACES.map((s, index) => new Promise<number>((done, failed) => {
    const w = new Worker(new URL(import.meta.url), { workerData: { index, size, pngs: pngs === undefined ? undefined : resolve(pngs) }, stdout: true });
    w.once('message', done);
    w.once('error', failed);
    w.once('exit', (code) => failed(new Error(`${s.name}: its thread ended with ${code}`)));
  })));
  const assets = SURFACES.flatMap((s) => (Object.keys(MAPS) as MapName[]).map((map) => {
    const file = textureFile(s.id, map);
    const bytes = readFileSync(join(ASSETS, file));
    return { assetId: textureId(s.id, map), kind: 'texture', displayName: `${s.name}: ${MAPS[map].label}`, file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.byteLength };
  }));
  const pack = {
    format: 1,
    packId: PACK,
    name: 'Breakable Concrete',
    description: 'A concrete for voxel walls that shows its damage: cracks, then the skin broken off round bare reinforcement, then shattered with the bars standing free, holes that break off ragged with steel left in them, and the rubble it leaves on the ground. Give a wall the material Breakable concrete; a game breaks it with ctx.voxels.damage. Change the copies freely.',
    source: { note: 'Original content: the textures are made by this pack’s script, from noise.' },
    folder: `assets/${PACK}`,
    assets,
    commands: materials(depths).map((material) => ({ op: 'setMaterial', args: { material } })),
  };
  writeFileSync(join(ROOT, 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`);
  for (const a of assets) console.log(`  ${a.file}: ${a.bytes} B`);
  console.log(`${PACK}: ${assets.length} textures, ${assets.reduce((n, a) => n + a.bytes, 0)} B`);
}

if (isMainThread) await main();
else {
  const d = workerData as { index: number; size: number; pngs?: string };
  parentPort!.postMessage(await makeSurface(d.index, d.size, d.pngs));
}
