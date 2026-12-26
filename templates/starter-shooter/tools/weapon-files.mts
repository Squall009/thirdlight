/**
 * The weapons as they are held in the view: each a file with the gloved
 * hands on it and the clips that work it. Where the whole of it is in the
 * view (at the hip, at the eye, swaying) is the game's script.
 *
 * Nodes: `Held` carries everything; what moves on its own hangs under it.
 */
import type { Vec3 } from '../../starter-motion/tools/math.mts';
import { ON_GRIP, ON_HANDLE, ROUND_HAND, handSkins, underFore, type HandShape } from './hands.mts';
import { modelFile, moved, skinned, type Clip, type ModelNode, type Skin } from './model.mts';
import { clip, HIDDEN, type Poses } from './moves.mts';
import { BOLT_TRAVEL, MUZZLES, PAINTS, SLIDE_TRAVEL, knife, pistolFrame, pistolMagazine, pistolSlide, rifle, rifleBolt, rifleMagazine } from './weapons.mts';

/** A burst of light at the muzzle: two blades along the barrel, a star across it. Its picture is the project's material `flash`. */
function flash(at: Vec3, size: number): Skin {
  const position: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const quad = (a: Vec3, b: Vec3, c: Vec3, d: Vec3, [u0, u1]: readonly [number, number]): void => {
    const n = position.length / 3;
    for (const p of [a, b, c, d]) position.push(at[0] + p[0] * size, at[1] + p[1] * size, at[2] + p[2] * size);
    uv.push(u0, 1, u1, 1, u1, 0, u0, 0);
    index.push(n, n + 1, n + 2, n, n + 2, n + 3, n, n + 2, n + 1, n, n + 3, n + 2);
  };
  // The picture's left half is the star from ahead, its right half a flame from the side.
  quad([-0.5, -0.5, 0.1], [0.5, -0.5, 0.1], [0.5, 0.5, 0.1], [-0.5, 0.5, 0.1], [0, 0.5]);
  quad([0, -0.32, -0.05], [0, -0.32, 1.35], [0, 0.32, 1.35], [0, 0.32, -0.05], [0.5, 1]);
  quad([-0.32, 0, -0.05], [-0.32, 0, 1.35], [0.32, 0, 1.35], [0.32, 0, -0.05], [0.5, 1]);
  return { paint: 'flash', position, normal: position.map((_, i) => (i % 3 === 2 ? -1 : 0)), uv, index };
}

const flashes = (at: Vec3, size: number): ModelNode => ({ name: 'Flash', parent: 'Held', at, size: HIDDEN, skins: [flash([0, 0, 0], size)] });

/** Seen for two steps of the game, turned another way in each of the fire clips. */
const flashOn = (roll: number): Poses => ({ 0: { show: true, turn: [0, 0, roll] }, 0.045: { show: false, turn: [0, 0, roll] } });

const held = (name: string, skins: readonly Skin[], more: Partial<ModelNode> = {}): ModelNode => ({ name, parent: 'Held', skins, ...more });
const STILL = clip('Idle', 1, { Held: { 0: { at: [0, 0, 0] }, 1: { at: [0, 0.0004, 0] } } });
const at = (skins: readonly Skin[], by: Vec3): Skin[] => skins.map((s) => moved(s, by));

const DRAW = clip('Draw', 0.45, { Held: { 0: { at: [0.02, -0.26, -0.05], turn: [48, -14, 10], go: 'land' }, 0.45: {} } });
const STOW = clip('Stow', 0.28, { Held: { 0: { go: 'dash' }, 0.28: { at: [0.02, -0.28, -0.05], turn: [52, -10, 8] } } });

// ---- the rifle -------------------------------------------------------------------------------

/** Where the left hand holds the fore-end, and by how much the hand made for a pistol's front is moved to hold the magazine. */
const FORE = 0.262;
const ON_MAGAZINE: Vec3 = [0.001, -0.022, 0.082];

/** The left hand's way to the magazine and back; the hand round the magazine shows only while it is there. */
function rifleReload(empty: boolean): Clip {
  // Lifted and rolled so that the magazine shows, then back; a push up as the new one goes in.
  const tilt = { at: [-0.035, 0.072, -0.02] as Vec3, turn: [-17, 9, 36] as Vec3 };
  const end = empty ? 2.35 : 1.9;
  return clip(empty ? 'ReloadEmpty' : 'Reload', end, {
    Held: {
      0: {}, 0.3: tilt, 0.52: { at: [-0.036, 0.062, -0.022], turn: [-14, 10, 39] }, 0.66: tilt, 1.12: { at: [-0.034, 0.068, -0.02], turn: [-16, 9, 37] }, 1.2: { at: [-0.03, 0.088, -0.016], turn: [-20, 8, 33] }, 1.36: tilt,
      ...(empty ? { 1.62: { at: [-0.02, 0.05, -0.012], turn: [-9, 9, 22] }, 1.76: { at: [-0.018, 0.045, -0.03], turn: [-8, 9, 24] }, 1.84: { at: [-0.018, 0.05, -0.002], turn: [-10, 8, 20] }, 2.35: {} } : { 1.9: {} }),
    },
    HandL: {
      0: { show: true }, 0.14: { at: [0.012, -0.03, -0.03] }, 0.26: { at: [0.02, -0.075, -0.13], show: false },
      ...(empty
        ? { 1.44: { at: [0.03, -0.04, -0.19], show: true }, 1.58: { at: [0.021, 0.036, -0.146], turn: [6, 0, -14] }, 1.62: { at: [0.019, 0.038, -0.146], turn: [6, 0, -14] }, 1.76: { at: [0.019, 0.038, -0.146 - BOLT_TRAVEL], turn: [6, 0, -14] }, 1.86: { at: [0.045, 0.02, -0.2], turn: [4, 0, -8] }, 2.2: {} }
        : { 1.36: { at: [0.02, -0.06, -0.12], show: true }, 1.66: {} }),
    },
    HandM: {
      0: { show: false }, 0.26: { at: [0.012, -0.006, 0.01], show: true }, 0.36: {}, 0.42: { go: 'dash' }, 0.64: { at: [0.045, -0.3, -0.09], turn: [18, 0, 12] }, 0.8: { at: [0.05, -0.32, -0.1], turn: [18, 0, 12] }, 1.06: { at: [0.004, -0.05, 0.004], turn: [3, 0, 1], go: 'dash' }, 1.18: {}, 1.24: {}, 1.36: { at: [0.02, -0.03, 0.02], show: false },
    },
    Magazine: { 0: {}, 0.42: { go: 'dash' }, 0.64: { at: [0.045, -0.3, -0.09], turn: [18, 0, 12] }, 0.8: { at: [0.05, -0.32, -0.1], turn: [18, 0, 12] }, 1.06: { at: [0.004, -0.05, 0.004], turn: [3, 0, 1], go: 'dash' }, 1.18: {}, 1.24: {} },
    ...(empty ? { Bolt: { 0: { at: [0, 0, -BOLT_TRAVEL] }, 1.64: { at: [0, 0, -BOLT_TRAVEL * 0.94] }, 1.76: { at: [0, 0, -BOLT_TRAVEL] }, 1.8: {} } } : {}),
  }, { Magazine: [0, 0, 0] });
}

const rifleFire = (n: number, roll: number, last = false): Clip => clip(last ? 'FireLast' : `Fire${n}`, 0.12, {
  Bolt: last ? { 0: {}, 0.035: { at: [0, 0, -BOLT_TRAVEL] }, 0.12: { at: [0, 0, -BOLT_TRAVEL] } } : { 0: {}, 0.035: { at: [0, 0, -BOLT_TRAVEL] }, 0.085: {} },
  Flash: flashOn(roll),
});

/** The butt swung round from the right. */
const RIFLE_STRIKE = clip('Strike', 0.6, {
  Held: { 0: {}, 0.1: { at: [0.035, -0.01, -0.07], turn: [6, -16, -22], go: 'dash' }, 0.2: { at: [-0.1, 0.055, 0.12], turn: [-8, 72, 34], go: 'land' }, 0.29: { at: [-0.115, 0.05, 0.13], turn: [-6, 80, 38] }, 0.6: {} },
});

export async function rifleFile(): Promise<Uint8Array> {
  const nodes: ModelNode[] = [
    { name: 'Held' },
    held('Body', skinned(rifle())),
    held('Bolt', skinned(rifleBolt())),
    held('Magazine', skinned(rifleMagazine())),
    held('HandR', await handSkins(ON_GRIP)),
    held('HandL', await handSkins(underFore(FORE))),
    held('HandM', at(await handSkins(ROUND_HAND), ON_MAGAZINE), { size: HIDDEN }),
    flashes(MUZZLES.rifle, 0.17),
  ];
  const EMPTY = clip('Empty', 1, { Bolt: { 0: { at: [0, 0, -BOLT_TRAVEL] }, 1: { at: [0, 0, -BOLT_TRAVEL] } } });
  return modelFile('Rifle', nodes, PAINTS, [STILL, EMPTY, rifleFire(1, 0), rifleFire(2, 38), rifleFire(3, -27), rifleFire(4, 12, true), rifleReload(false), rifleReload(true), DRAW, STOW, RIFLE_STRIKE]);
}

// ---- the pistol ------------------------------------------------------------------------------

const slideBack = [0, 0, -SLIDE_TRAVEL] as Vec3;
const pistolFire = (n: number, roll: number, last = false): Clip => clip(last ? 'FireLast' : `Fire${n}`, 0.14, {
  Slide: last ? { 0: {}, 0.035: { at: slideBack }, 0.14: { at: slideBack } } : { 0: {}, 0.035: { at: slideBack }, 0.1: {} },
  Flash: flashOn(roll),
});

function pistolReload(empty: boolean): Clip {
  const tilt = { at: [-0.045, 0.075, 0.0] as Vec3, turn: [-20, 14, 42] as Vec3 };
  const end = empty ? 1.75 : 1.55;
  const slam: Poses = empty ? { 1.26: { at: [-0.038, 0.07, -0.008], turn: [-18, 13, 34] } } : {};
  // The old magazine drops by itself; the left hand brings the new one.
  return clip(empty ? 'ReloadEmpty' : 'Reload', end, {
    Held: { 0: {}, 0.24: tilt, 0.88: tilt, 0.98: { at: [-0.04, 0.096, 0.002], turn: [-23, 13, 38] }, 1.12: tilt, ...slam, [end]: {} },
    HandL: { 0: { show: true }, 0.26: { at: [0.06, -0.16, -0.08], turn: [10, 0, 14] }, 0.5: { at: [0.06, -0.3, -0.12], turn: [14, 0, 14] }, 0.82: { at: [0.012, -0.12, -0.018], turn: [0, 0, 6], go: 'dash' }, 0.96: { at: [0.004, -0.045, -0.006] }, 1.04: { at: [0.004, -0.045, -0.006] }, 1.32: {} },
    Magazine: { 0: { go: 'dash' }, 0.12: { at: [0, -0.02, -0.004], go: 'dash' }, 0.34: { at: [0, -0.4, -0.08], turn: [16, 0, 0] }, 0.5: { at: [0.056, -0.34, -0.12], turn: [14, 0, 14] }, 0.82: { at: [0.008, -0.078, -0.0156], go: 'dash' }, 0.96: {} },
    ...(empty ? { Slide: { 0: { at: slideBack }, 1.2: { at: slideBack }, 1.245: {} } } : {}),
  });
}

export async function pistolFile(): Promise<Uint8Array> {
  const nodes: ModelNode[] = [
    { name: 'Held' },
    held('Frame', skinned(pistolFrame())),
    held('Slide', skinned(pistolSlide())),
    held('Magazine', skinned(pistolMagazine())),
    held('HandR', await handSkins(ON_GRIP)),
    held('HandL', await handSkins(ROUND_HAND)),
    flashes(MUZZLES.pistol, 0.12),
  ];
  const EMPTY = clip('Empty', 1, { Slide: { 0: { at: slideBack }, 1: { at: slideBack } } });
  const strike = clip('Strike', 0.5, { Held: { 0: {}, 0.1: { at: [0.05, 0.05, -0.08], turn: [-34, -12, 8], go: 'dash' }, 0.2: { at: [-0.06, -0.02, 0.13], turn: [18, 26, -18], go: 'land' }, 0.27: { at: [-0.07, -0.03, 0.13], turn: [22, 30, -20] }, 0.5: {} } });
  return modelFile('Pistol', nodes, PAINTS, [STILL, EMPTY, pistolFire(1, 0), pistolFire(2, 40), pistolFire(3, -25), pistolFire(4, 15, true), pistolReload(false), pistolReload(true), DRAW, STOW, strike]);
}

// ---- the knife -------------------------------------------------------------------------------

/** Turned so that the blade points ahead and up out of a loose fist. */
const LOOSE: HandShape = ON_HANDLE;

export async function knifeFile(): Promise<Uint8Array> {
  const nodes: ModelNode[] = [{ name: 'Held' }, held('Knife', skinned(knife())), held('HandR', await handSkins(LOOSE))];
  // Across from the right, and back from the left.
  const slash = clip('Strike', 0.42, { Held: { 0: {}, 0.09: { at: [0.07, 0.05, -0.05], turn: [-10, -38, -30], go: 'dash' }, 0.2: { at: [-0.2, -0.01, 0.13], turn: [6, 52, 40], go: 'land' }, 0.27: { at: [-0.23, -0.03, 0.12], turn: [8, 62, 44] }, 0.42: {} } });
  const back = clip('StrikeBack', 0.42, { Held: { 0: {}, 0.09: { at: [-0.22, 0.02, 0.0], turn: [0, 58, 62], go: 'dash' }, 0.2: { at: [0.09, 0.03, 0.15], turn: [-4, -34, 78], go: 'land' }, 0.27: { at: [0.11, 0.02, 0.13], turn: [-4, -44, 80] }, 0.42: {} } });
  return modelFile('Knife', nodes, PAINTS, [STILL, DRAW, STOW, slash, back]);
}

// ---- on the player's body ----------------------------------------------------------------------

/** The fist is round a grip under the weapon's middle; a knife has its handle there. */
const HANDLE: Vec3 = [0, -0.05, -0.035];
/** The weapons without hands, in one piece: what the body holds, which the player sees the shadow of. */
export const carriedFiles = (): (readonly [file: string, bytes: Uint8Array])[] => ([
  ['rifle', skinned([...rifle(), ...rifleBolt(), ...rifleMagazine()])],
  ['pistol', skinned([...pistolFrame(), ...pistolSlide(), ...pistolMagazine()])],
  ['knife', at(skinned(knife()), HANDLE)],
] as const).map(([name, skins]) => [`${name}-carried.glb`, modelFile(`${name}_carried`, [{ name: 'Weapon', skins }], PAINTS)] as const);
