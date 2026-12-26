/**
 * The pictures on the level's surfaces and in its effects, all drawn from
 * noise and simple shapes. Every one that repeats joins at its edges. The
 * same input gives the same bytes.
 */
import { deflateSync } from 'node:zlib';

import * as ktx2 from 'ktx2-encoder';

import { pngBytes } from '@thirdlight/shared';

export interface Picture {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
}
type Rgb = readonly [number, number, number];

const clamp = (v: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, v));
const soft = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
const blend = (a: Rgb, b: Rgb, t: number): Rgb => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const rgb = (hex: string): Rgb => [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];

/** A steady run of numbers from 0 to 1. */
export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Field = (u: number, v: number) => number;

/** Smooth noise that repeats after 1 in both ways, `across` by `along` lumps, and finer layers of itself on top. */
function noise(seed: number, across: number, along = across, layers = 1, fade = 0.5): Field {
  const parts = Array.from({ length: layers }, (_, l) => {
    const [nx, ny] = [across * 2 ** l, along * 2 ** l];
    const next = random(seed * 131 + l * 7919);
    return { nx, ny, weight: fade ** l, at: Float32Array.from({ length: nx * ny }, next) };
  });
  const whole = parts.reduce((sum, p) => sum + p.weight, 0);
  return (u, v) => {
    let out = 0;
    for (const { nx, ny, weight, at } of parts) {
      const x = (((u % 1) + 1) % 1) * nx;
      const y = (((v % 1) + 1) % 1) * ny;
      const [x0, y0] = [Math.floor(x), Math.floor(y)];
      const [fx, fy] = [soft(0, 1, x - x0), soft(0, 1, y - y0)];
      const [x1, y1] = [(x0 + 1) % nx, (y0 + 1) % ny];
      out += weight * mix(mix(at[(y0 % ny) * nx + (x0 % nx)]!, at[(y0 % ny) * nx + x1]!, fx), mix(at[y1 * nx + (x0 % nx)]!, at[y1 * nx + x1]!, fx), fy);
    }
    return out / whole;
  };
}

/** Stones: how far a point is from the nearest and the second nearest of `cells` × `cells` scattered middles (in cells), and which one it is. */
function stones(seed: number, cells: number): (u: number, v: number) => readonly [near: number, next: number, which: number] {
  const next = random(seed);
  const at = Float32Array.from({ length: cells * cells * 3 }, next);
  return (u, v) => {
    const x = (((u % 1) + 1) % 1) * cells;
    const y = (((v % 1) + 1) % 1) * cells;
    let [a, b, which] = [9, 9, 0];
    for (let dy = -1; dy <= 1; dy += 1) {
      for (let dx = -1; dx <= 1; dx += 1) {
        const [cx, cy] = [Math.floor(x) + dx, Math.floor(y) + dy];
        const i = (((cy % cells) + cells) % cells) * cells + (((cx % cells) + cells) % cells);
        const d = Math.hypot(cx + at[i * 3]! - x, cy + at[i * 3 + 1]! - y);
        if (d < a) [a, b, which] = [d, a, at[i * 3 + 2]!];
        else if (d < b) b = d;
      }
    }
    return [a, b, which];
  };
}

/** A picture point by point: `u` to the right, `v` down, both 0 to 1. */
function drawn(width: number, height: number, at: (u: number, v: number) => readonly [number, number, number, number?]): Picture {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const c = at((x + 0.5) / width, (y + 0.5) / height);
      const i = (y * width + x) * 4;
      for (let k = 0; k < 3; k += 1) data[i + k] = clamp(Math.round(c[k]!), 0, 255);
      data[i + 3] = clamp(Math.round(c[3] ?? 255), 0, 255);
    }
  }
  return { width, height, data };
}

/** The way a bumpy surface faces, point by point: `height` in metres over a picture `metres` wide. */
function bumps(side: number, metres: number, height: Field): Picture {
  const h = new Float32Array(side * side);
  for (let y = 0; y < side; y += 1) for (let x = 0; x < side; x += 1) h[y * side + x] = height((x + 0.5) / side, (y + 0.5) / side);
  const at = (x: number, y: number): number => h[((y + side) % side) * side + ((x + side) % side)]!;
  const run = (2 * metres) / side;
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y += 1) {
    for (let x = 0; x < side; x += 1) {
      const nx = -(at(x + 1, y) - at(x - 1, y)) / run;
      const ny = (at(x, y + 1) - at(x, y - 1)) / run;
      const l = Math.hypot(nx, ny, 1);
      data.set([Math.round((nx / l) * 127.5 + 127.5), Math.round((ny / l) * 127.5 + 127.5), Math.round((1 / l) * 127.5 + 127.5), 255], (y * side + x) * 4);
    }
  }
  return { width: side, height: side, data };
}

/** How far a point is from the lines at 0 and 1 (and `n` − 1 more between them), in the picture's own measure. */
const toLine = (u: number, n = 1): number => {
  const t = (((u * n) % 1) + 1) % 1;
  return Math.min(t, 1 - t) / n;
};

// ---- the surfaces ----------------------------------------------------------------------------

/** Two by two cast slabs on 4 m, joints between them, stains and small pits. */
function concrete(): { color: Picture; normal: Picture } {
  const large = noise(3, 4, 4, 4);
  const fine = noise(5, 96, 96, 3, 0.7);
  const stain = noise(9, 7, 7, 5, 0.6);
  const pit = stones(11, 60);
  const slab = random(17);
  const shade = [slab(), slab(), slab(), slab()];
  const joint = (u: number, v: number): number => Math.min(toLine(u, 2), toLine(v, 2)) * 4;
  const pits = (u: number, v: number): number => {
    const [near, , which] = pit(u, v);
    return which > 0.86 ? 1 - soft(0.02, 0.1 + 0.1 * (which - 0.86) * 7, near) : 0;
  };
  return {
    color: drawn(1024, 1024, (u, v) => {
      const own = shade[(u < 0.5 ? 0 : 1) + (v < 0.5 ? 0 : 2)]!;
      const l = 150 + own * 12 + (large(u, v) - 0.5) * 34 + (fine(u, v) - 0.5) * 26 - soft(0.56, 0.78, stain(u, v)) * 24;
      const j = joint(u, v);
      const dirt = 1 - 0.55 * (1 - soft(0.004, 0.012, j)) - 0.12 * (1 - soft(0.012, 0.09, j)) - 0.35 * pits(u, v);
      return [l * dirt, l * 0.995 * dirt, l * 0.975 * dirt];
    }),
    normal: bumps(1024, 4, (u, v) => (large(u, v) - 0.5) * 0.004 + (fine(u, v) - 0.5) * 0.0016 - pits(u, v) * 0.003 - (1 - soft(0.003, 0.011, joint(u, v))) * 0.006),
  };
}

/** Crushed stone on 3 m: three sizes of it. */
function gravel(): { color: Picture; normal: Picture } {
  const big = stones(23, 46);
  const small = stones(29, 104);
  const large = noise(31, 5, 5, 4);
  const lie = noise(37, 30, 30, 2);
  const tones: Rgb[] = [rgb('#8d8a84'), rgb('#77746e'), rgb('#a09a90'), rgb('#6b6a68'), rgb('#928678')];
  const round = (near: number, next: number): number => soft(0, 0.5, next - near);
  const height = (u: number, v: number): number => {
    const [a, b, which] = big(u, v);
    const [c, d] = small(u, v);
    const isBig = which > 0.35 ? 1 : 0;
    return Math.max(isBig * round(a, b) * (0.6 + 0.4 * which), round(c, d) * 0.45) * 0.016 + large(u, v) * 0.01;
  };
  return {
    color: drawn(1024, 1024, (u, v) => {
      const [a, b, which] = big(u, v);
      const [c, d, other] = small(u, v);
      const top = which > 0.35 && round(a, b) * (0.6 + 0.4 * which) > round(c, d) * 0.45;
      const tone = tones[Math.floor((top ? which : other) * 97) % tones.length]!;
      const deep = top ? round(a, b) : round(c, d) * 0.85;
      const l = (0.42 + 0.58 * deep) * (0.86 + 0.28 * large(u, v)) * (0.93 + 0.14 * lie(u, v));
      return [tone[0] * l, tone[1] * l, tone[2] * l];
    }),
    normal: bumps(1024, 3, height),
  };
}

/** Sawn wood, its grain running down the picture: 1.2 m across, 2.4 m along. */
function wood(): { color: Picture; normal: Picture } {
  const wave = noise(41, 4, 2, 3);
  const thread = noise(43, 170, 3, 2, 0.6);
  const broad = noise(47, 9, 1, 2);
  const speck = noise(53, 220, 24, 1);
  const next = random(59);
  const knots = Array.from({ length: 5 }, () => ({ u: next(), v: next(), r: 0.008 + next() * 0.012 }));
  const knot = (u: number, v: number): { k: number; bend: number } => {
    let [k, bend] = [0, 0];
    for (const n of knots) {
      const du = ((u - n.u + 1.5) % 1) - 0.5;
      const dv = (((v - n.v + 1.5) % 1) - 0.5) * 0.9;
      const d = Math.hypot(du, dv);
      k = Math.max(k, 1 - soft(n.r * 0.55, n.r, d));
      bend += Math.exp(-((d / (n.r * 3)) ** 2)) * Math.sign(du) * 0.02;
    }
    return { k, bend };
  };
  const grain = (u: number, v: number): number => {
    const { bend } = knot(u, v);
    const x = u + (wave(u, v) - 0.5) * 0.05 + bend;
    return 0.5 + 0.5 * Math.sin((x * 26 + broad(u, v) * 3) * Math.PI * 2);
  };
  const [light, mid, dark] = [rgb('#dcc094'), rgb('#cda874'), rgb('#6e4a2a')];
  return {
    color: drawn(1024, 1024, (u, v) => {
      const g = grain(u, v);
      const base = blend(light, mid, clamp(0.25 + g ** 3 * 0.55 + (broad(u, v) - 0.5) * 0.9));
      const line = clamp((thread(u, v) - 0.5) * 1.5);
      const c = blend(blend(base, dark, line * 0.28 + soft(0.8, 0.95, speck(u, v)) * 0.12), dark, knot(u, v).k * 0.75);
      return c;
    }),
    normal: bumps(512, 1.2, (u, v) => (thread(u, v) - 0.5) * 0.0012 + grain(u, v) * 0.0003 - knot(u, v).k * 0.0006),
  };
}

/** Painted steel that has seen some use, near white: what wears it gives it its colour. 2 m. */
function paintwork(): Picture {
  const cloud = noise(61, 4, 4, 4);
  const run = noise(67, 40, 2, 3, 0.6);
  const grime = noise(71, 14, 14, 4, 0.6);
  const next = random(73);
  const chips = Array.from({ length: 90 }, () => ({ u: next(), v: next(), r: 0.0012 + next() ** 3 * 0.006, l: 1 + next() * 4, a: next() * Math.PI }));
  const chip = (u: number, v: number): number => {
    let k = 0;
    for (const c of chips) {
      const du = ((u - c.u + 1.5) % 1) - 0.5;
      const dv = ((v - c.v + 1.5) % 1) - 0.5;
      if (Math.abs(du) > 0.04 || Math.abs(dv) > 0.04) continue;
      const x = (du * Math.cos(c.a) + dv * Math.sin(c.a)) / c.l;
      const y = -du * Math.sin(c.a) + dv * Math.cos(c.a);
      k = Math.max(k, 1 - soft(c.r * 0.6, c.r, Math.hypot(x, y)));
    }
    return k;
  };
  return drawn(512, 512, (u, v) => {
    const l = 226 + (cloud(u, v) - 0.5) * 26 - soft(0.6, 0.95, run(u, v)) * 34 - soft(0.6, 0.85, grime(u, v)) * 26;
    return blend([l, l * 0.995, l * 0.98], [92, 86, 82], chip(u, v) * 0.8);
  });
}

/** Coarse woven cloth, 0.25 m. */
function canvas(): { color: Picture; normal: Picture } {
  const patch = noise(79, 5, 5, 4);
  const thread = (u: number, v: number): number => {
    const [x, y] = [u * 32, v * 32];
    const over = (Math.floor(x) + Math.floor(y)) % 2 === 0;
    return over ? Math.sin((x % 1) * Math.PI) : Math.sin((y % 1) * Math.PI);
  };
  return {
    color: drawn(256, 256, (u, v) => {
      const l = 0.62 + 0.3 * thread(u, v) + (patch(u, v) - 0.5) * 0.24;
      return [186 * l, 168 * l, 130 * l];
    }),
    normal: bumps(256, 0.25, (u, v) => thread(u, v) * 0.0016),
  };
}

// ---- marks and effects -----------------------------------------------------------------------

/** What a bullet leaves: a dark hole, a chipped rim round it, a few cracks. */
function hole(): { color: Picture; normal: Picture } {
  const rough = noise(83, 9, 9, 3);
  const parts = (u: number, v: number): { hole: number; rim: number; crack: number } => {
    const [x, y] = [u * 2 - 1, v * 2 - 1];
    const a = Math.atan2(y, x);
    const d = Math.hypot(x, y) * (1 + (rough(u, v) - 0.5) * 0.7);
    const spoke = Math.max(0, Math.cos(a * 5 + rough(u, v) * 2.2)) ** 24;
    return { hole: 1 - soft(0.13, 0.19, d), rim: soft(0.13, 0.2, d) * (1 - soft(0.3, 0.55, d)), crack: spoke * (1 - soft(0.45, 0.85, d)) * soft(0.18, 0.3, d) };
  };
  return {
    color: drawn(128, 128, (u, v) => {
      const p = parts(u, v);
      const c = blend(blend([196, 190, 180], [40, 38, 36], p.crack), [12, 12, 12], p.hole);
      return [...c, 255 * clamp(p.hole + p.rim * 0.8 + p.crack * 0.75)];
    }),
    normal: bumps(128, 0.09, (u, v) => {
      const p = parts(u, v);
      return -p.hole * 0.006 + p.rim * 0.002 - p.crack * 0.0015;
    }),
  };
}

/** The light at a muzzle: left the star seen from ahead, right the flame from the side, its root at the bottom. */
function flash(): Picture {
  const rough = noise(89, 10, 10, 3);
  return drawn(512, 256, (u, v) => {
    let k: number;
    if (u < 0.5) {
      const [x, y] = [u * 4 - 1, v * 2 - 1];
      const a = Math.atan2(y, x);
      const d = Math.hypot(x, y);
      const spikes = 0.36 + 0.62 * Math.abs(Math.cos(a * 2.5 + 0.4)) ** 5;
      k = clamp(1 - d / (spikes * (0.86 + rough(u, v) * 0.28))) ** 1.3 + clamp(1 - d * 2.6) ** 0.8;
    } else {
      const across = Math.abs(v * 2 - 1);
      const along = u * 2 - 1;
      const width = 0.75 * Math.sin(clamp(along * 1.02 + 0.03) ** 0.55 * Math.PI) ** 0.9 * (1 - 0.3 * along);
      k = clamp(1 - across / Math.max(0.02, width * (0.8 + rough(u, v) * 0.45))) ** 0.8 * clamp(1.15 - along);
    }
    k = clamp(k);
    // White hot inside, orange outside.
    return [255, mix(120, 250, k), mix(40, 225, k ** 1.6), 255 * soft(0, 0.55, k)];
  });
}

/** A ball of dust: soft, and lumpy. */
function puff(): Picture {
  const lumps = noise(97, 5, 5, 4, 0.6);
  return drawn(256, 256, (u, v) => {
    const d = Math.hypot(u * 2 - 1, v * 2 - 1);
    const a = clamp(1 - d) ** 0.9 * soft(0.2, 0.75, lumps(u, v) + 0.35 * (1 - d));
    const l = 205 + lumps(u + 0.1, v - 0.1) * 50;
    return [l, l, l, 255 * clamp(a)];
  });
}

/** A round soft light. */
const glow = (): Picture => drawn(64, 64, (u, v) => {
  const d = Math.hypot(u * 2 - 1, v * 2 - 1);
  const k = clamp(1 - d) ** 1.6;
  return [255, 255, 255, 255 * k];
});

/** A picture as a texture file with its smaller sizes: a colour, or (`plain`) numbers such as the way a surface faces. */
export function textureFile(p: Picture, kind: 'color' | 'normal' = 'color'): Promise<Uint8Array> {
  const color = kind === 'color';
  return ktx2.encodeToKTX2(new Uint8Array(0), { imageDecoder: async () => ({ width: p.width, height: p.height, data: p.data }), isUASTC: false, generateMipmap: true, isKTX2File: true, isNormalMap: !color, isPerceptual: color, isSetKTX2SRGBTransferFunc: color, qualityLevel: 255, enableDebug: false });
}

/** Red coming in from the edges of the screen, for when the player is hurt; the page draws it, so it is a PNG. */
export function edges(): Uint8Array {
  const [width, height] = [320, 180];
  const lines = new Uint8Array(height * (1 + width * 4));
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [u, v] = [Math.abs((x + 0.5) / width - 0.5) * 2, Math.abs((y + 0.5) / height - 0.5) * 2];
      const far = Math.hypot(u ** 2.2, v ** 2.2);
      lines.set([150, 16, 10, Math.round(235 * soft(0.42, 1.25, far))], y * (1 + width * 4) + 1 + x * 4);
    }
  }
  return pngBytes({ width, height, bitDepth: 8, colorType: 6, idat: deflateSync(lines, { level: 9 }) });
}

/** Every picture by the name of its file. */
export function pictures(): Record<string, { readonly picture: Picture; readonly kind: 'color' | 'normal'; readonly name: string }> {
  const out: Record<string, { picture: Picture; kind: 'color' | 'normal'; name: string }> = {};
  const both = (file: string, name: string, p: { color: Picture; normal: Picture }): void => {
    out[file] = { picture: p.color, kind: 'color', name };
    out[`${file}-normal`] = { picture: p.normal, kind: 'normal', name: `${name} (normal map)` };
  };
  both('concrete', 'Concrete', concrete());
  both('gravel', 'Gravel', gravel());
  both('wood', 'Wood', wood());
  both('canvas', 'Canvas', canvas());
  both('bullet-hole', 'Bullet hole', hole());
  out['paintwork'] = { picture: paintwork(), kind: 'color', name: 'Paintwork' };
  out['muzzle-flash'] = { picture: flash(), kind: 'color', name: 'Muzzle flash' };
  out['dust'] = { picture: puff(), kind: 'color', name: 'Dust' };
  out['glow'] = { picture: glow(), kind: 'color', name: 'Glow' };
  return out;
}
