/**
 * What tells a sprite's pixels from the 3D world's once the scene is drawn: the alpha of the scene pass's colour.
 *
 * Everything opaque writes 1 there and nothing shows it: the pass draws into half floats, and every way to the screen
 * takes an alpha above 1 as 1. A sprite writes {@link SPRITE_MARK}, one that is always in focus {@link SHARP_MARK}.
 * What is drawn see-through over it blends the mark toward 1 by its own share, so a pixel counts as a sprite's (or as
 * one in focus) while that makes up more than half of it. What adds light over it leaves the mark ({@link addLight}).
 *
 * A stage must read the mark from the scene pass's own colour. The stages after it write alphas of their own.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';

const TSL: N = TSLTyped;
const { max, output, select, textureSize, uv, vec2, vec4 } = TSL;

/** What a sprite writes, and one that is always in focus (one more). */
export const SPRITE_MARK = 2;
export const SHARP_MARK = SPRITE_MARK + 1;

/** A sprite's output: what it is lit to, marked. `inFocus`: 1 where it is always in focus, else 0. */
export const markedOutput = (inFocus: N): N => vec4(output.rgb, inFocus.add(SPRITE_MARK));

/** Whether an alpha of the scene pass's colour is a sprite's. */
export const isSprite = (alpha: N): N => alpha.greaterThan(SPRITE_MARK - 0.5);

/** Whether an alpha of the scene pass's colour is that of a sprite that is always in focus. */
export const staysSharp = (alpha: N): N => alpha.greaterThan(SPRITE_MARK + 1 / 64);

/** Whether an alpha read between pixels has any of a sprite in it. */
export const holdsSprite = (alpha: N): N => alpha.greaterThan(1 + (SPRITE_MARK - 1) / 64);

/**
 * Whether a pixel is a sprite's or touches one, by the alphas of the scene pass's colour round it (`alpha`: that of the
 * pixel so far to the right and down). A stage that smooths edges takes a pixel's neighbour into it: it would round
 * the corners of a sprite's texels, and lay a soft rim round the figure from the world's side.
 */
export const touchesSprite = (alpha: (right: number, down: number) => N): N => isSprite(max(max(alpha(0, 0), max(alpha(1, 0), alpha(-1, 0))), max(alpha(0, 1), alpha(0, -1))));

/** `smoothed`, a stage's picture made from `picture`, with what touches a sprite of `scene` as it was before the stage. */
export function keepSprites(scene: N, picture: N, smoothed: N): N {
  const at = uv();
  const pixel = vec2(1).div(vec2(textureSize(scene)));
  return select(touchesSprite((right, down) => scene.sample(at.add(pixel.mul(vec2(right, down)))).a), picture.sample(at), smoothed);
}

/**
 * Make `m` add its colour, by its alpha, to what stands behind it, and leave the alpha there as it was. Three's own
 * additive blending adds the alphas too: a few glows in front of a wall would add up to a sprite's mark.
 */
export function addLight(m: THREE.Material): void {
  m.blending = THREE.CustomBlending;
  m.blendEquation = THREE.AddEquation;
  m.blendSrc = THREE.SrcAlphaFactor;
  m.blendDst = THREE.OneFactor;
  m.blendEquationAlpha = THREE.AddEquation;
  m.blendSrcAlpha = THREE.ZeroFactor;
  m.blendDstAlpha = THREE.OneFactor;
}
