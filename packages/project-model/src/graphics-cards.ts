/**
 * How much memory a graphics card has, by its name: a web page is told no figure, but most browsers name the card
 * (WebGL's renderer line, "ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 …)"). Makers sell some names
 * with more than one size, and the name does not tell which: an entry holds the least and the most.
 *
 * Only cards with memory of their own. A name that is not here (a newer card, a workstation's, an integrated GPU) reads
 * as null, never as its nearest relative. Firefox names a stand-in for a whole family ("GeForce GTX 980, or similar"
 * for every newer GeForce), which says nothing of the memory: null too.
 *
 * Pure: no I/O.
 */

/** A card's memory (GiB), as sold under its name. `most`: infinite where the line names several cards. */
export interface GraphicsCardMemory {
  readonly least: number;
  readonly most: number;
}

/** GiB → the models with it, separated by commas; `4-8`: sold with 4 and with 8. */
type Sizes = Readonly<Record<string, string>>;

/** GeForce, desktop (and the older laptop parts, which carry the desktop names). */
const GEFORCE: Sizes = {
  '2-4': '1050',
  '3-6': '1060',
  '4': '1050 ti, 1630, 1650, 1650 ti, 1650 super, 2050',
  '4-8': '3050',
  '6': '1660, 1660 ti, 1660 super',
  '6-12': '2060',
  '8': '1070, 1070 ti, 1080, 2060 super, 2070, 2070 super, 2080, 2080 super, 3060 ti, 3070, 3070 ti, 4060, 5050, 5060',
  '8-12': '3060',
  '8-16': '4060 ti, 5060 ti',
  '10-12': '3080',
  '11': '1080 ti, 2080 ti',
  '12': '3080 ti, 4070, 4070 super, 4070 ti, 5070',
  '16': '4070 ti super, 4080, 4080 super, 5070 ti, 5080',
  '24': '3090, 3090 ti, 4090, 4090 d',
  '24-32': '5090 d',
  '32': '5090',
};
/** GeForce "Laptop GPU": often less than the desktop card of the same number. */
const GEFORCE_LAPTOP: Sizes = {
  '4': '3050 ti',
  '4-6': '3050',
  '6': '3060, 4050',
  '8': '3070, 3070 ti, 4060, 4070, 5050, 5060',
  '8-12': '5070',
  '8-16': '3080',
  '12': '4080, 5070 ti',
  '16': '3080 ti, 4090, 5080',
  '24': '5090',
};
/** Radeon RX, desktop and laptop (an `m` or `s` after the number). */
const RADEON_RX: Sizes = {
  '2': '6300, 6300m',
  '4': '6400, 6450m, 6500m, 6550m, 6550s, 6600s',
  '4-8': '470, 480, 570, 580, 5500 xt, 6500 xt',
  '6': '5600 xt',
  '8': '590, 5700, 5700 xt, 6600, 6600 xt, 6600m, 6650 xt, 6650m, 6650m xt, 6700s, 6800s, 7600, 7600m, 7600m xt, 7600s, 7650 gre, 7700s, 9060',
  '8-16': '9060 xt',
  '10': '6700, 6700m',
  '10-12': '6750 gre',
  '12': '6700 xt, 6750 xt, 6800m, 6850m xt, 7700 xt',
  '12-16': '7700, 9070 gre',
  '16': '6800, 6800 xt, 6900 xt, 6950 xt, 7600 xt, 7800 xt, 7900 gre, 7900m, 9070, 9070 xt',
  '20': '7900 xt',
  '24': '7900 xtx',
};
/** Intel Arc cards. */
const ARC: Sizes = {
  '4': 'a310, a350m, a370m',
  '4-8': 'a530m',
  '6': 'a380',
  '8': 'a550m, a570m, a580, a750',
  '8-16': 'a770',
  '10': 'b570',
  '12': 'a730m, b580',
  '16': 'a770m',
};

const byModel = (sizes: Sizes): ReadonlyMap<string, GraphicsCardMemory> =>
  new Map(
    Object.entries(sizes).flatMap(([gib, models]) => {
      const [least, most] = gib.split('-').map(Number);
      return models.split(', ').map((m) => [m, { least: least!, most: most ?? least! }] as const);
    }),
  );

interface Family {
  /** The model in a name: its number and what follows it, each in a group. */
  readonly re: RegExp;
  readonly models: ReadonlyMap<string, GraphicsCardMemory>;
}
/** The laptop parts first: their names begin as the desktop cards' do. */
const FAMILIES: readonly Family[] = [
  { re: /geforce [rg]tx (\d{4})( ti)?( super)? laptop/i, models: byModel(GEFORCE_LAPTOP) },
  { re: /geforce [rg]tx (\d{4})( ti)?( super)?( d\b)?/i, models: byModel(GEFORCE) },
  { re: /radeon(?:\(tm\))? rx (\d{3,4}[ms]?\b)( xtx\b| xt\b| gre\b)?/i, models: byModel(RADEON_RX) },
  { re: /arc(?:\(tm\))? ([ab]\d{3}m?\b)/i, models: byModel(ARC) },
];
/** A stand-in's mark (Firefox). */
const STAND_IN_RE = /or similar/i;

/** The memory of the card a browser's or a driver's line names (null: none known by it). */
export function graphicsCardMemory(name: string): GraphicsCardMemory | null {
  if (STAND_IN_RE.test(name)) return null;
  for (const f of FAMILIES) {
    const m = f.re.exec(name);
    if (m === null) continue;
    const found = f.models.get(m.slice(1).join('').toLowerCase()) ?? null;
    // Linux's open drivers name every card of a chip ("AMD Radeon RX 6700/6700 XT/6750 XT"): it may be a larger one.
    const several = /^\s*\/\s*\d/.test(name.slice(m.index + m[0].length));
    return found !== null && several ? { least: found.least, most: Infinity } : found;
  }
  return null;
}

/** Who made the card a line names, in the words of WebGPU's `vendor` (null: not one of the three). */
export function graphicsCardVendor(name: string): 'nvidia' | 'amd' | 'intel' | null {
  if (/nvidia|geforce/i.test(name)) return 'nvidia';
  if (/\bamd\b|radeon/i.test(name)) return 'amd';
  return /intel/i.test(name) ? 'intel' : null;
}
