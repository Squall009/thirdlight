/**
 * Flocks: birds and fish that move together, ready to place. A project gets
 * them as ordinary items (`POST …/packs/flocks`, the editor's Create →
 * Flocks): three small models and the effects that fly them, made of the
 * effect graph's own blocks (Flock, Stay inside, Flee characters, Cruise),
 * so a project changes its copies as it does any effect.
 *
 * The script (1) builds the models from the outlines below: a bird, a bird
 * of few triangles for flocks of thousands seen from afar, and a fish, each
 * facing +Z with a colour a vertex and no texture (light ones: a particle's
 * own colour multiplies them, so one bird is a gull or a starling), and (2)
 * writes `pack.json` with the four effects. Re-running it gives the same
 * bytes.
 *
 * A bird's wingspan and a fish's length are 1 m, so a particle's size is
 * that length. The wings and the body are moved by the effect (its Mesh
 * particles output: flap, swim) from where a vertex is, so the models have
 * points along the wing and along the body for it to bend.
 *
 * Run (from the repository root):
 *   npx esbuild packs/flocks/tools/build-flocks.mts --bundle --platform=node --format=esm \
 *     --outfile=node_modules/.cache/tl-flocks.mjs && node node_modules/.cache/tl-flocks.mjs
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { canonicalEffect, effectGraphOfChains, type EffectBlock, type EffectDef } from '@thirdlight/project-model';
import { glbBytes } from '@thirdlight/shared';

// Bundled elsewhere, so the pack folder comes from the working directory (the repo root).
const ROOT = resolve('packs', 'flocks');
const ASSETS = join(ROOT, 'assets');

/** Every item the pack adds; `flocks-` keeps them clear of a project's own names. */
const IDS = {
  pack: 'flocks',
  bird: 'flocks-bird',
  birdFar: 'flocks-bird-far',
  fish: 'flocks-fish',
  birds: 'flocks-birds',
  starlings: 'flocks-starlings',
  gulls: 'flocks-gulls',
  school: 'flocks-school',
} as const;

/* ------------------------------------------------------------- models --- */

type V3 = [number, number, number];
type Triangle = [number, number, number];
interface Point {
  readonly at: V3;
  /** Linear light. */
  readonly colour: V3;
}

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mix = (a: V3, b: V3, t: number): V3 => add(a, scale(sub(b, a), Math.max(0, Math.min(1, t))));
/** `#rrggbb` in linear light, as glTF stores vertex colours. */
const colour = (hex: string): V3 =>
  [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as V3;

/** A model as smooth surfaces, each with normals of its own (where two meet, the edge stays sharp). */
class Model {
  readonly position: number[] = [];
  readonly normal: number[] = [];
  readonly colour: number[] = [];
  readonly index: number[] = [];

  /** A surface: its points, its triangles in either winding, and which way is out of it at a triangle's middle. */
  surface(points: readonly Point[], triangles: readonly Triangle[], out: (middle: V3) => V3): void {
    const base = this.position.length / 3;
    const normals = points.map((): V3 => [0, 0, 0]);
    for (const [a, b, c] of triangles) {
      const [p, q, r] = [points[a]!.at, points[b]!.at, points[c]!.at];
      const face = cross(sub(q, p), sub(r, p));
      const outward = dot(face, out(scale(add(add(p, q), r), 1 / 3))) >= 0;
      for (const i of [a, b, c]) normals[i] = add(normals[i]!, outward ? face : scale(face, -1));
      this.index.push(base + a, base + (outward ? b : c), base + (outward ? c : b));
    }
    points.forEach((p, i) => {
      this.position.push(...p.at);
      this.normal.push(...scale(normals[i]!, 1 / (Math.hypot(...normals[i]!) || 1)));
      this.colour.push(...p.colour);
    });
  }

  /** A closed tube along Z through rings of as many points each (a ring of one is a tip). */
  tube(rings: readonly (readonly Point[])[]): void {
    const triangles: Triangle[] = [];
    let at = 0;
    rings.slice(1).forEach((next, i) => {
      const ring = rings[i]!;
      const after = at + ring.length;
      const n = Math.max(ring.length, next.length);
      for (let k = 0; k < n; k++) {
        const l = (k + 1) % n;
        if (ring.length === 1) triangles.push([at, after + k, after + l]);
        else if (next.length === 1) triangles.push([at + k, after, at + l]);
        else triangles.push([at + k, after + k, after + l], [at + k, after + l, at + l]);
      }
      at = after;
    });
    this.surface(rings.flat(), triangles, (m) => [m[0], m[1], 0]);
  }
}

const PLUMAGE = { back: colour('#8d9096'), belly: colour('#f4f1ea'), tip: colour('#2b2b2e'), under: colour('#d9d6cf'), beak: colour('#e09a35') };

function bird(): Model {
  const m = new Model();
  const { back, belly, tip, under, beak } = PLUMAGE;
  // The body, from the beak to the rump: where along Z, how thick, how high its middle.
  const rings: V3[] = [[0.24, 0, -0.004], [0.198, 0.012, 0], [0.172, 0.027, 0.004], [0.13, 0.034, 0.005], [0.06, 0.045, 0], [-0.03, 0.043, -0.002], [-0.115, 0.024, 0.002], [-0.16, 0.008, 0.004]];
  m.tube(
    rings.map(([z, r, y], i): Point[] => {
      if (r === 0) return [{ at: [0, y, z], colour: beak }];
      return Array.from({ length: 6 }, (_, k): Point => {
        const a = ((k + 0.5) / 6) * Math.PI * 2;
        return { at: [Math.cos(a) * r, y + Math.sin(a) * r, z], colour: i === 1 ? mix(beak, back, 0.35) : mix(belly, back, Math.sin(a) * 1.4 + 0.45) };
      });
    }),
  );
  // A wing, from the body out: how far, its leading and trailing edge along Z, how thick.
  const stations: [x: number, lead: number, trail: number, thick: number][] = [[0.02, 0.09, -0.07, 0.02], [0.12, 0.105, -0.07, 0.016], [0.215, 0.1, -0.078, 0.012], [0.33, 0.055, -0.08, 0.008], [0.43, -0.01, -0.09, 0.005], [0.5, -0.085, -0.1, 0.001]];
  const strip = stations.slice(1).flatMap((_, i) => [i * 3, i * 3 + 1].flatMap((a): Triangle[] => [[a, a + 3, a + 4], [a, a + 4, a + 1]]));
  for (const side of [1, -1]) {
    for (const top of [true, false]) {
      const points = stations.flatMap(([x, lead, trail, thick]): Point[] => {
        const wing = top ? mix(back, tip, (x - 0.33) * 7) : mix(under, tip, (x - 0.38) * 6);
        const edge = top && x < 0.4 ? mix(wing, belly, 0.45) : wing;
        return [
          { at: [side * x, 0.014, lead], colour: wing },
          { at: [side * x, 0.014 + (top ? thick : -thick * 0.3), lead - (lead - trail) * 0.32], colour: wing },
          { at: [side * x, 0.014, trail], colour: edge },
        ];
      });
      m.surface(points, strip, () => [0, top ? 1 : -1, 0]);
    }
  }
  // The tail, a fan with a shallow notch at its end.
  for (const top of [true, false]) {
    const [y, root] = top ? [0.007, back] : [0.001, under];
    const end = mix(root, tip, 0.7);
    m.surface(
      [
        { at: [0.014, y, -0.13], colour: root },
        { at: [-0.014, y, -0.13], colour: root },
        { at: [0.05, 0.004, -0.262], colour: end },
        { at: [0, 0.004, -0.245], colour: end },
        { at: [-0.05, 0.004, -0.262], colour: end },
      ],
      [[0, 3, 2], [0, 1, 3], [1, 4, 3]],
      () => [0, top ? 1 : -1, 0],
    );
  }
  return m;
}

/** The bird of a flock of thousands: a wing of three triangles still bends in two places. */
function birdFar(): Model {
  const m = new Model();
  const { back, belly, tip, under } = PLUMAGE;
  const ring = Array.from({ length: 4 }, (_, k): Point => {
    const a = (k / 4) * Math.PI * 2;
    return { at: [Math.cos(a) * 0.046, Math.sin(a) * 0.046, 0.06], colour: mix(belly, back, Math.sin(a) + 0.5) };
  });
  m.tube([[{ at: [0, 0, 0.23], colour: back }], ring, [{ at: [0, 0, -0.17], colour: back }]]);
  for (const top of [true, false]) {
    const [y, root] = top ? [0.012, back] : [0.004, under];
    const out = (): V3 => [0, top ? 1 : -1, 0];
    for (const side of [1, -1])
      m.surface(
        [
          { at: [0, y, 0.09], colour: root },
          { at: [0, y, -0.07], colour: root },
          { at: [side * 0.24, y * 0.8, 0.09], colour: root },
          { at: [side * 0.24, y * 0.8, -0.08], colour: root },
          { at: [side * 0.5, 0.004, -0.09], colour: tip },
        ],
        [[0, 1, 2], [2, 1, 3], [2, 3, 4]],
        out,
      );
    m.surface([{ at: [0, y * 0.5, -0.1], colour: root }, { at: [0.05, 0.004, -0.26], colour: tip }, { at: [-0.05, 0.004, -0.26], colour: tip }], [[0, 1, 2]], out);
  }
  return m;
}

function fish(): Model {
  const m = new Model();
  const [back, flank, belly, fin, eye] = ['#5d6f80', '#d5dde2', '#fbfaf4', '#a9b4bc', '#121315'].map(colour) as [V3, V3, V3, V3, V3];
  // The body, from the nose to the root of the tail: where along Z, half its height, half its width.
  const rings: V3[] = [[0.5, 0, 0], [0.455, 0.036, 0.024], [0.37, 0.078, 0.047], [0.24, 0.12, 0.064], [0.07, 0.133, 0.064], [-0.1, 0.106, 0.048], [-0.24, 0.062, 0.027], [-0.355, 0.034, 0.012]];
  const shade = (up: number): V3 => (up > 0.1 ? mix(flank, back, (up - 0.1) * 1.6) : mix(flank, belly, -up * 1.3));
  m.tube(
    rings.map(([z, h, w]): Point[] => {
      if (h === 0) return [{ at: [0, 0, z], colour: flank }];
      return Array.from({ length: 8 }, (_, k): Point => {
        const a = (k / 8) * Math.PI * 2;
        return { at: [Math.cos(a) * w, Math.sin(a) * h, z], colour: shade(Math.sin(a)) };
      });
    }),
  );
  // Fins (thin wedges, thick where they leave the body) and an eye: one side, then its mirror.
  for (const side of [1, -1]) {
    const part = (points: [x: number, y: number, z: number, colour: V3][], triangles: Triangle[]): void =>
      m.surface(points.map(([x, y, z, c]) => ({ at: [x * side, y, z], colour: c })), triangles, () => [side, 0, 0]);
    // The tail's fork, the back fin, the belly fin.
    part([[0.011, 0.034, -0.34, flank], [0.011, -0.03, -0.34, flank], [0, 0.15, -0.5, fin], [0, 0.004, -0.425, fin], [0, -0.14, -0.49, fin]], [[0, 1, 3], [0, 3, 2], [1, 4, 3]]);
    part([[0.007, 0.12, 0.14, back], [0, 0.205, 0, fin], [0, 0.15, -0.13, fin], [0.007, 0.095, -0.11, back]], [[0, 3, 1], [3, 2, 1]]);
    part([[0.006, -0.1, -0.07, flank], [0.005, -0.06, -0.22, flank], [0, -0.145, -0.17, fin]], [[0, 2, 1]]);
    // The side fin, folded back, and the eye.
    part([[0.064, -0.03, 0.22, fin], [0.098, -0.075, 0.09, fin], [0.07, -0.02, 0.15, fin]], [[0, 1, 2]]);
    part([[0.0475, 0.045, 0.385, eye], [0.05, 0.026, 0.362, eye], [0.0475, 0.007, 0.385, eye], [0.044, 0.026, 0.408, eye]], [[0, 1, 2], [0, 2, 3]]);
  }
  return m;
}

/** A model's GLB: one node, one mesh, one white material its vertex colours tint. */
function modelGlb(name: string, m: Model, roughness: number): Uint8Array {
  const count = m.position.length / 3;
  const axis = (k: number): number[] => m.position.filter((_, i) => i % 3 === k).map(Math.fround);
  const views: Uint8Array[] = [m.position, m.normal, m.colour].map((v) => new Uint8Array(new Float32Array(v).buffer));
  const index = new Uint8Array(new Uint16Array(m.index).buffer);
  const offsets = views.map((_, i) => views.slice(0, i).reduce((n, v) => n + v.length, 0));
  const vertices = views.reduce((n, v) => n + v.length, 0);
  const bin = new Uint8Array(vertices + Math.ceil(index.length / 4) * 4);
  views.forEach((v, i) => bin.set(v, offsets[i]!));
  bin.set(index, vertices);
  const json = {
    asset: { version: '2.0', generator: 'thirdlight-flocks' },
    scene: 0,
    scenes: [{ name, nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3, material: 0, mode: 4 }] }],
    materials: [{ name, pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: roughness } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count, type: 'VEC3', min: [0, 1, 2].map((k) => Math.min(...axis(k))), max: [0, 1, 2].map((k) => Math.max(...axis(k))) },
      { bufferView: 1, componentType: 5126, count, type: 'VEC3' },
      { bufferView: 2, componentType: 5126, count, type: 'VEC3' },
      { bufferView: 3, componentType: 5123, count: m.index.length, type: 'SCALAR' },
    ],
    bufferViews: [...views.map((v, i) => ({ buffer: 0, byteOffset: offsets[i]!, byteLength: v.length, target: 34962 })), { buffer: 0, byteOffset: vertices, byteLength: index.length, target: 34963 }],
    buffers: [{ byteLength: bin.length }],
  };
  return glbBytes(JSON.stringify(json), bin);
}

/* ------------------------------------------------------------ effects --- */

/** What sets one flock apart; lengths in metres, speeds in metres a second. */
interface FlockLook {
  readonly effectId: string;
  readonly name: string;
  readonly seed: number;
  readonly count: number;
  readonly model: string;
  /** Wingspan or length, smallest and largest. */
  readonly size: readonly [number, number];
  /** Their colours (gradient stops: t, r, g, b, a), one picked for each. */
  readonly colours: number[];
  /** The area it keeps to: its middle over where the effect is placed, its size, and how near its sides they turn. */
  readonly centre: V3;
  readonly area: V3;
  readonly margin: number;
  readonly turnBack: number;
  /** The box they start in, about the middle of the area, and the way they all start off (give or take a little). */
  readonly start: V3;
  readonly way: V3;
  readonly turbulence: Record<string, number>;
  readonly flock: Record<string, number>;
  readonly flee: { radius: number; strength: number };
  readonly cruise: Record<string, number>;
  readonly output: Record<string, number | string>;
}

/** Shrinks to nothing at the end of its life: the way one leaves when its flock is stopped. */
const LEAVE = [0, 1, 0.6, 1, 1, 0];

function flock(o: FlockLook): EffectDef {
  const spread = Math.hypot(...o.way) * 0.3;
  const update: EffectBlock[] = [
    { type: 'update.turbulence', data: o.turbulence },
    { type: 'update.flock', data: o.flock },
    { type: 'update.contain', data: { center: [...o.centre], size: [...o.area], margin: o.margin, strength: o.turnBack } },
    { type: 'update.flee', data: o.flee },
    { type: 'update.cruise', data: o.cruise },
    { type: 'update.size.curve', data: { curve: LEAVE } },
  ];
  return {
    effectId: o.effectId,
    name: o.name,
    duration: 10,
    loop: true,
    seed: o.seed,
    // The area and how far past its sides one gets before it has turned (at most two thirds of the margin, measured over two minutes).
    bounds: { center: [...o.centre], size: o.area.map((x) => x + o.margin * 1.5) as V3 },
    systems: [
      {
        systemId: 'flock',
        name: 'Flock',
        maxParticles: o.count,
        space: 'world',
        graph: effectGraphOfChains({
          // As many as the system holds, and they stay: the next cycle's burst finds no room.
          spawn: [{ type: 'spawn.burst', data: { count: o.count } }],
          initialize: [
            { type: 'init.position.box', data: { center: [...o.centre], size: [...o.start] } },
            { type: 'init.velocity', data: { min: o.way.map((v) => v - spread), max: o.way.map((v) => v + spread) } },
            { type: 'init.lifetime', data: { min: 1.5, max: 3, hold: true } },
            { type: 'init.size', data: { min: o.size[0], max: o.size[1] } },
            { type: 'init.color.gradient', data: { gradient: o.colours } },
          ],
          update,
          output: [{ type: 'output.mesh', data: { model: o.model, orient: 'velocity', blend: 'opaque', shading: 'lit', ...o.output } }],
        }),
      },
    ],
  };
}

const EFFECTS: readonly EffectDef[] = [
  flock({
    effectId: IDS.birds,
    name: 'Flock of birds',
    seed: 5101,
    count: 160,
    model: IDS.bird,
    size: [0.7, 0.9],
    colours: [0, 0.3, 0.26, 0.24, 1, 1, 0.46, 0.4, 0.36, 1],
    centre: [0, 14, 0],
    area: [70, 20, 70],
    margin: 20,
    turnBack: 10,
    start: [30, 8, 30],
    way: [6, 0, 7],
    turbulence: { frequency: 0.03, strength: 4, speed: 0.05 },
    flock: {},
    flee: { radius: 8, strength: 60 },
    cruise: {},
    output: { motion: 'flap', beats: 5, glide: 0.35 },
  }),
  flock({
    effectId: IDS.starlings,
    name: 'Cloud of starlings',
    seed: 5102,
    count: 3000,
    model: IDS.birdFar,
    size: [0.5, 0.6],
    colours: [0, 0.12, 0.11, 0.12, 1, 1, 0.24, 0.21, 0.2, 1],
    centre: [0, 36, 0],
    area: [110, 40, 110],
    margin: 22,
    turnBack: 10,
    start: [44, 16, 44],
    way: [7, 0, 6],
    turbulence: { frequency: 0.03, strength: 5, speed: 0.05 },
    flock: { separation: 1.4, cohere: 4 },
    flee: { radius: 10, strength: 60 },
    cruise: {},
    output: { motion: 'flap', beats: 6, glide: 0.2 },
  }),
  flock({
    effectId: IDS.gulls,
    name: 'Gulls',
    seed: 5103,
    count: 14,
    model: IDS.bird,
    size: [1.1, 1.3],
    colours: [0, 1, 1, 1, 1, 1, 0.92, 0.94, 0.97, 1],
    centre: [0, 14, 0],
    area: [60, 16, 60],
    margin: 20,
    turnBack: 5,
    start: [30, 6, 30],
    way: [4, 0, 5],
    turbulence: { frequency: 0.03, strength: 2.5, speed: 0.05 },
    flock: { radius: 14, separation: 4, align: 0.5, cohere: 1.2, separate: 6 },
    flee: { radius: 8, strength: 40 },
    cruise: { speedMin: 5, speedMax: 8, climb: 20 },
    output: { motion: 'flap', beats: 2.4, glide: 0.65 },
  }),
  flock({
    effectId: IDS.school,
    name: 'School of fish',
    seed: 5104,
    count: 150,
    model: IDS.fish,
    size: [0.22, 0.34],
    colours: [0, 1, 0.62, 0.3, 1, 0.5, 1, 0.85, 0.6, 1, 1, 0.62, 0.8, 1, 1],
    centre: [0, 0, 0],
    area: [16, 3, 16],
    margin: 4,
    turnBack: 1.5,
    start: [6, 2, 6],
    way: [0.7, 0, 0.6],
    turbulence: { frequency: 0.15, strength: 0.8, speed: 0.05 },
    flock: { radius: 3, separation: 0.5, align: 2, cohere: 0.8, separate: 3 },
    flee: { radius: 2, strength: 12 },
    cruise: { speedMin: 0.6, speedMax: 1.6, climb: 20, lean: 0 },
    output: { motion: 'swim', beats: 2.2, glide: 0.2 },
  }),
];

/* --------------------------------------------------------------- pack --- */

function main(): void {
  const models = [
    { assetId: IDS.bird, file: 'models/flocks-bird.glb', displayName: 'Bird (Flocks)', model: bird(), roughness: 0.85 },
    { assetId: IDS.birdFar, file: 'models/flocks-bird-far.glb', displayName: 'Bird seen from afar (Flocks)', model: birdFar(), roughness: 0.85 },
    { assetId: IDS.fish, file: 'models/flocks-fish.glb', displayName: 'Fish (Flocks)', model: fish(), roughness: 0.4 },
  ];
  mkdirSync(join(ASSETS, 'models'), { recursive: true });
  const assets = models.map(({ assetId, file, displayName, model, roughness }) => {
    const bytes = modelGlb(assetId, model, roughness);
    writeFileSync(join(ASSETS, file), bytes);
    console.log(`  ${file}: ${model.index.length / 3} triangles, ${bytes.length} B`);
    return { assetId, kind: 'model', displayName, file, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length };
  });
  const pack = {
    format: 1,
    packId: IDS.pack,
    name: 'Flocks',
    description: 'Birds and fish that move together: a flock of birds, a cloud of three thousand starlings, a few gulls and a school of fish, with their models. Each is an effect: put it on an object and it keeps to the area round it (birds overhead, fish about the object itself) and away from characters. Change the copies freely.',
    source: { note: 'Original content: the models and the effects are built by this script.' },
    folder: 'assets/flocks',
    assets,
    commands: [
      // The models are coloured by their vertices.
      ...models.map(({ assetId }) => ({ op: 'setAssetOptions', args: { assetId, vertexColors: 'tint' } })),
      ...EFFECTS.map((effect) => ({ op: 'setEffect', args: { effect: canonicalEffect(effect) } })),
    ],
  };
  writeFileSync(join(ROOT, 'pack.json'), `${JSON.stringify(pack, null, 2)}\n`);
  console.log(`flocks: ${assets.length} files, ${pack.commands.length} commands`);
}

main();
