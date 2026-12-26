/**
 * The weapons, made from numbers: no maker's, no real one's. Each faces +Z,
 * its origin where the finger lies on the trigger, metres throughout.
 */
import type { Vec3 } from '../../starter-motion/tools/math.mts';
import { block, mirrored, placed, plate, rod, rounded, row, type Side, type Solid } from './solids.mts';
import type { Paint } from './model.mts';

export const PAINTS: Readonly<Record<string, Paint>> = {
  shell: { color: '#c9ccc9', rough: 0.55 },
  shade: { color: '#8d9392', rough: 0.6 },
  frame: { color: '#3a3f45', metal: 0.55, rough: 0.48 },
  steel: { color: '#54595f', metal: 0.9, rough: 0.34 },
  dark: { color: '#1f2225', rough: 0.72 },
  mark: { color: '#e8762c', rough: 0.5 },
  blade: { color: '#aeb4b8', metal: 0.95, rough: 0.24 },
  lens: { color: '#0e1a20', metal: 0.2, rough: 0.08 },
  dot: { color: '#000000', glow: '#ff1c08', strength: 3.2 },
  glove: { color: '#2f3438', rough: 0.85 },
  pad: { color: '#5d656c', rough: 0.55 },
  strap: { color: '#1f2326', rough: 0.7 },
  trim: { color: '#e8762c', rough: 0.6 },
  sleeve: { color: '#d3d5d3', rough: 0.9 },
  // Drawn with the project's material of that name; this is what a viewer without it shows.
  flash: { color: '#000000', glow: '#ffb060', strength: 8, alpha: 0.9 },
};

const flat = (...solids: Solid[]): Solid => solids.flat();
const both = (s: Solid): Solid => [...s, ...mirrored(s)];

/** A grip's side view, from its top front corner down and round. */
const grip = (top: number, low: number, z: number, slope: number, deep: number): Side[] =>
  rounded([[z, top], [z - (top - low) * slope + 0.004, low + 0.004], [z - (top - low) * slope - deep, low - 0.002], [z - deep - 0.004, top]], [0.004, 0.008, 0.007, 0.004], 3);

// ---- the rifle ----------------------------------------------------------------------

/** How high over the origin the eye looks along each weapon's sights, and how far behind it. */
export const SIGHTS = { rifle: 0.0945, pistol: 0.0515 } as const;
export const MUZZLES: Readonly<Record<'rifle' | 'pistol', Vec3>> = { rifle: [0, 0.03, 0.585], pistol: [0, 0.029, 0.162] };

const rail = (from: number, to: number, y: number): Solid => {
  const n = Math.round((to - from) / 0.0102);
  return flat(placed(block([0.016, 0.005, to - from], 'frame', 0.001), [0, y + 0.0025, (from + to) / 2]), row(placed(block([0.0212, 0.0044, 0.0054], 'frame', 0.0008), [0, y + 0.0062, from + 0.0051]), n, 0.0102));
};

function rifleBody(): Solid {
  const upper = plate(rounded([[-0.108, 0.018], [-0.108, 0.053], [0.17, 0.053], [0.17, 0.012], [0.06, 0.012], [0.0, 0.016]], [0.004, 0.006, 0.004, 0.003, 0.004, 0.003]), 0.039, 'frame', { bevel: 0.003 });
  const lower = plate(rounded([[-0.104, -0.004], [-0.108, 0.02], [0.13, 0.02], [0.13, -0.006], [0.112, -0.036], [0.05, -0.036], [0.044, -0.008], [-0.03, -0.012]], [0.005, 0.002, 0.002, 0.004, 0.006, 0.006, 0.006, 0.006]), 0.034, 'shell', { bevel: 0.0026 });
  const guard = plate(rounded([[0.052, -0.03], [0.047, -0.038], [-0.012, -0.045], [-0.03, -0.03], [-0.03, -0.012], [-0.0255, -0.012], [-0.0255, -0.027], [-0.011, -0.0405], [0.044, -0.034], [0.048, -0.026]], 0.002, 1), 0.011, 'dark', { bevel: 0.0012 });
  const trigger = plate(rounded([[0.012, -0.008], [0.02, -0.008], [0.0175, -0.02], [0.0205, -0.031], [0.0155, -0.0315], [0.0115, -0.02]], 0.0018, 2), 0.006, 'steel', { bevel: 0.0012 });
  const handle = plate(grip(-0.004, -0.1, -0.028, 0.24, 0.038), 0.029, 'dark', { bevel: 0.005 });
  const stock = flat(
    placed(rod([[-0.235, 0.0145], [-0.108, 0.0145]], 14, 'frame'), [0, 0.034, 0]),
    plate(rounded([[-0.262, 0.056], [-0.16, 0.056], [-0.148, 0.04], [-0.152, 0.014], [-0.2, 0.004], [-0.248, -0.062], [-0.266, -0.062]], [0.004, 0.008, 0.008, 0.008, 0.014, 0.008, 0.003]), 0.034, 'shell', { bevel: 0.004 }),
    plate(rounded([[-0.278, 0.055], [-0.263, 0.056], [-0.267, -0.063], [-0.282, -0.06]], 0.004), 0.031, 'dark', { bevel: 0.004 }),
    both(plate(rounded([[-0.245, 0.0], [-0.2, 0.012], [-0.17, 0.02], [-0.17, 0.03], [-0.245, 0.03]], 0.004), 0.003, 'shade', { bevel: 0.0008, at: 0.0175 })),
  );
  return flat(
    upper, lower, guard, trigger, handle, stock,
    // What a hand works on its left side: a lever, a release, two pins; on the right the port the cases leave by.
    placed(rod([[-0.0022, 0.0072], [0.0022, 0.0066]], 14, 'steel'), [0.0185, 0.006, -0.038], [0, 90, 0]),
    placed(plate(rounded([[-0.005, -0.004], [-0.005, 0.004], [0.018, 0.0026], [0.018, -0.0026]], 0.0015), 0.0036, 'mark', { bevel: 0.0008 }), [0.0208, 0.006, -0.038], [24, 0, 0]),
    placed(block([0.004, 0.014, 0.011], 'dark', 0.001), [0.0185, 0.006, 0.056]),
    ...[[-0.082, 0.004], [0.118, 0.006], [0.03, 0.01]].map(([z, y]) => both(placed(rod([[-0.001, 0.0034], [0.0008, 0.0034]], 10, 'steel'), [0.0172, y!, z!], [0, 90, 0]))),
    placed(block([0.0022, 0.0155, 0.062], 'dark', 0.0006), [-0.0194, 0.036, 0.034]),
    placed(plate([[-0.03, -0.0035], [-0.03, 0.0035], [0.03, 0.0035], [0.03, -0.0035]], 0.006, 'frame', { bevel: 0.001 }), [-0.0205, 0.0255, 0.034]),
    // A shell deflector behind the port, and stripes that say it is a training weapon.
    placed(plate(rounded([[-0.012, -0.01], [-0.014, 0.012], [0.004, 0.012]], 0.002), 0.011, 'frame', { bevel: 0.002 }), [-0.0225, 0.034, -0.006]),
    ...[0, 1].map((i) => both(placed(block([0.0012, 0.0045, 0.03], 'mark', 0.0003), [0.0202, 0.045 - i * 0.008, 0.138]))),
  );
}

function rifleFront(): Solid {
  const tube = rod([[0.168, 0.0268], [0.172, 0.0282], [0.398, 0.0268], [0.403, 0.025]], 8, 'shell', { at: [0, 0.03], flat: true });
  const slots = [90, -90, 135, -135].flatMap((turn) => [0, 1, 2, 3].map((i) => {
    const slot = placed(block([0.008, 0.003, 0.034], 'dark', 0.0008), [0, 0.0252, 0.2 + i * 0.048]);
    return placed(placed(slot, [0, 0, 0], [0, 0, turn]), [0, 0.03, 0]);
  }));
  return flat(
    tube, ...slots,
    rail(-0.1, 0.4, 0.053),
    placed(rod([[0.4, 0.0092], [0.505, 0.0086]], 14, 'steel'), [0, 0.03, 0]),
    placed(rod([[0.404, 0.0142], [0.424, 0.0142], [0.426, 0.0128]], 14, 'frame'), [0, 0.03, 0]),
    // The brake at its end: a thicker sleeve with a slot on each side.
    placed(rod([[0.503, 0.0102], [0.507, 0.0126], [0.58, 0.0126], [0.584, 0.0112], [0.584, 0.0062], [0.56, 0.0056]], 16, 'frame'), [0, 0.03, 0]),
    ...[0.522, 0.54, 0.558].map((z) => both(placed(block([0.0016, 0.0085, 0.0085], 'dark', 0.0004), [0.0123, 0.03, z]))),
    // The front sight, folded away under the line of the other.
    placed(block([0.02, 0.009, 0.026], 'dark', 0.002), [0, 0.0655, 0.378]),
  );
}

/** A window with a dot of light in it: the eye behind it puts the dot on the mark. */
function rifleSight(): Solid {
  const y = SIGHTS.rifle;
  const post = both(plate(rounded([[-0.0075, y - 0.02], [-0.0055, y + 0.0165], [0.0045, y + 0.0165], [0.0085, y - 0.02]], [0.001, 0.004, 0.004, 0.001]), 0.0034, 'frame', { bevel: 0.001, at: 0.0195 }));
  return flat(
    placed(block([0.031, 0.013, 0.074], 'frame', 0.0028), [0, y - 0.0258, 0.046]),
    placed(block([0.036, 0.007, 0.03], 'dark', 0.002), [0, y - 0.0285, 0.046]),
    placed(post, [0, 0, 0.064]),
    placed(block([0.0424, 0.0036, 0.0105], 'frame', 0.0012), [0, y + 0.0172, 0.0635]),
    placed(block([0.0424, 0.0034, 0.0165], 'frame', 0.001), [0, y - 0.0195, 0.064]),
    placed(rod([[-0.003, 0.0052], [0.003, 0.0048]], 12, 'mark'), [0.018, y - 0.0258, 0.028], [0, 90, 0]),
    placed(rod([[-0.0002, 0.0018], [0.0002, 0.0018]], 14, 'dot'), [0, y, 0.0645]),
  );
}

export const rifle = (): Solid => flat(rifleBody(), rifleFront(), rifleSight());

/** The bolt's handle, on its left side: a hand pulls it back over `TRAVEL`. */
export const BOLT_TRAVEL = 0.056;
export const rifleBolt = (): Solid => flat(placed(block([0.012, 0.0085, 0.016], 'steel', 0.0018), [0.0245, 0.0385, 0.118]), placed(block([0.0075, 0.012, 0.0095], 'steel', 0.0022), [0.0315, 0.0385, 0.12]));

/** A curved magazine, its top at the origin's height in the well. */
export function rifleMagazine(): Solid {
  const bend = (d: number): Side => {
    const a = d * 2.1;
    return [0.081 + (1 - Math.cos(a)) / 2.1, -0.03 - Math.sin(a) / 2.1];
  };
  const steps = [0, 0.03, 0.06, 0.09, 0.12];
  const side = (off: number): Side[] => steps.map((d) => {
    const [z, y] = bend(d);
    const a = d * 2.1;
    return [z + off * Math.cos(a), y + off * Math.sin(a)];
  });
  const outline: Side[] = [[0.081 - 0.024, 0.0], ...side(-0.024), ...side(0.024).reverse(), [0.081 + 0.024, 0.0]];
  const [z, y] = bend(0.122);
  return flat(
    plate(outline, 0.0225, 'shade', { bevel: 0.0022 }),
    ...[0.034, 0.056, 0.078, 0.1].map((d) => {
      const [rz, ry] = bend(d);
      return placed(block([0.0246, 0.0052, 0.041], 'shell', 0.0012), [0, ry, rz], [d * 2.1 * (180 / Math.PI) * -1, 0, 0]);
    }),
    placed(block([0.0275, 0.009, 0.056], 'dark', 0.0025), [0, y, z], [0.122 * 2.1 * (180 / Math.PI) * -1, 0, 0]),
  );
}

// ---- the pistol -----------------------------------------------------------------------

export function pistolFrame(): Solid {
  return flat(
    plate(rounded([[-0.052, 0.002], [-0.05, 0.014], [0.142, 0.014], [0.142, -0.002], [0.048, -0.004], [0.03, -0.006]], [0.003, 0.002, 0.002, 0.004, 0.003, 0.003]), 0.0255, 'shell', { bevel: 0.0022 }),
    plate(grip(0.006, -0.096, -0.014, 0.2, 0.044), 0.029, 'dark', { bevel: 0.0055 }),
    plate(rounded([[-0.012, -0.004], [0.046, -0.004], [0.046, -0.012], [0.036, -0.036], [-0.004, -0.037], [-0.017, -0.024], [-0.013, -0.024], [-0.002, -0.0325], [0.033, -0.032], [0.041, -0.0085], [-0.008, -0.0085]], 0.002, 1), 0.0105, 'shell', { bevel: 0.0014 }),
    plate(rounded([[0.01, -0.006], [0.0175, -0.006], [0.0155, -0.016], [0.0185, -0.026], [0.014, -0.0265], [0.0098, -0.016]], 0.0016, 2), 0.0058, 'mark', { bevel: 0.0012 }),
    placed(block([0.0265, 0.004, 0.05], 'dark', 0.001), [0, -0.003, 0.106]),
    both(placed(block([0.0016, 0.0045, 0.022], 'dark', 0.0005), [0.0131, 0.008, -0.004])),
    ...[0, 1, 2, 3].map((i) => both(placed(block([0.0012, 0.0026, 0.026], 'frame', 0.0004), [0.0144, -0.03 - i * 0.0125, -0.0435 - i * 0.0026], [-11, 0, 0]))),
  );
}

/** How far back the slide goes. */
export const SLIDE_TRAVEL = 0.042;
export function pistolSlide(): Solid {
  const y = SIGHTS.pistol;
  return flat(
    plate(rounded([[-0.056, 0.0145], [-0.054, 0.0415], [0.15, 0.0415], [0.154, 0.032], [0.154, 0.0145]], [0.001, 0.005, 0.006, 0.003, 0.001]), 0.0268, 'frame', { bevel: 0.0042 }),
    ...[0, 1, 2, 3, 4].map((i) => both(placed(block([0.0012, 0.017, 0.0024], 'dark', 0.0004), [0.0133, 0.0285, -0.044 + i * 0.0056], [14, 0, 0]))),
    placed(block([0.0016, 0.012, 0.036], 'dark', 0.0005), [-0.0128, 0.0335, 0.03]),
    placed(rod([[0.1535, 0.0078], [0.1585, 0.0072], [0.1585, 0.0046], [0.148, 0.0042]], 14, 'steel'), [0, 0.029, 0]),
    // A notch behind and a post in front, a mark on each.
    both(placed(block([0.0058, 0.0078, 0.008], 'dark', 0.0008), [0.0052, y - 0.0037, -0.042])),
    placed(block([0.0165, 0.003, 0.009], 'dark', 0.0008), [0, y - 0.009, -0.042]),
    placed(block([0.0034, 0.0082, 0.0085], 'dark', 0.0006), [0, y - 0.004, 0.14]),
    placed(block([0.0018, 0.0018, 0.0006], 'mark', 0), [0, y - 0.0018, 0.1355]),
    both(placed(block([0.0016, 0.0016, 0.0006], 'mark', 0), [0.0052, y - 0.0022, -0.0462])),
  );
}

export const pistolMagazine = (): Solid => flat(
  placed(plate(rounded([[0.0165, 0.0], [0.0165, 0.094], [-0.0165, 0.094], [-0.0165, 0.0]], 0.002), 0.0205, 'steel', { bevel: 0.0016 }), [0, -0.1, -0.054], [-11.3, 0, 0]),
  placed(block([0.0295, 0.0085, 0.05], 'dark', 0.0026), [0, -0.103, -0.0565], [-11.3, 0, 0]),
);

// ---- the knife ------------------------------------------------------------------------

export function knife(): Solid {
  const blade = plate(rounded([[0.012, -0.013], [0.012, 0.014], [0.12, 0.014], [0.165, 0.0], [0.15, -0.0095], [0.1, -0.014]], [0, 0, 0.02, 0.003, 0.02, 0.02]), 0.0034, 'blade', { bevel: 0.0015 });
  return flat(
    blade,
    plate(rounded([[0.03, 0.004], [0.03, 0.0075], [0.108, 0.0075], [0.114, 0.004]], 0.001), 0.0042, 'dark', { bevel: 0.0004 }),
    placed(block([0.0125, 0.046, 0.008], 'steel', 0.0028), [0, -0.001, 0.009]),
    plate(rounded([[0.006, -0.0135], [0.006, 0.0135], [-0.05, 0.0155], [-0.106, 0.013], [-0.112, -0.0125], [-0.08, -0.0165], [-0.05, -0.0125], [-0.02, -0.0165]], [0.002, 0.002, 0.02, 0.006, 0.006, 0.014, 0.02, 0.012]), 0.023, 'dark', { bevel: 0.0058 }),
    ...[0, 1, 2].map((i) => both(placed(block([0.0012, 0.018, 0.0034], 'shade', 0.0004), [0.0113, -0.001, -0.022 - i * 0.026]))),
    placed(block([0.0165, 0.0225, 0.0075], 'mark', 0.0028), [0, 0.0, -0.112]),
  );
}
