/**
 * How light falls on a sprite, and the shadow it throws.
 *
 * A picture is flat and turned to the view. A light to its side would find a line, one above it a thin strip, and the
 * figure's shadow would change its shape as the view goes round it. So for each light a picture stands as if it were
 * on a card of its own, turned to that light ({@link turnedTo}):
 *
 * - **The shadow it throws** is that card's, the whole width of the figure from every side. The card turns by where the
 *   light is, not by how a shadow view looks: a lamp's shadow is drawn in up to six views, and all of them must draw
 *   the same card.
 * - **The shadow it lies in** is looked up where the texel of the pixel is on that card, and a little toward the light
 *   ({@link offTheCard}). At the place the view shows it, on a picture the card cuts through, a figure would lie half
 *   behind its own card, and in bands where the two are close.
 * - **Which way its picture runs** on the card follows the view, so that an arm raised on the left throws its shadow on
 *   the left. No view is known where a shadow is drawn, and its map may be kept while the view turns: the way is the
 *   sprite's own, in its row (`SpriteRows.cast`), and follows the view in steps (`adapter-sprites.ts`).
 *
 * A picture that stands still in the world (`fixed`) is its own card.
 *
 * Its light wrap is how far light from the side comes round to the front, which on a flat picture nothing else does.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';

const TSL: N = TSLTyped;
const { Fn, abs, clamp, cross, dot, float, length, max, min, normalize, renderGroup, select, sqrt, uniform, vec4 } = TSL;

/** The most a light's slant over a card counts for ({@link offTheCard}): about 76 degrees off its face. */
const SLANT_MOST = 4;

/** A card's axes, each of length 1. */
export interface CardAxes {
  readonly right: N;
  readonly up: N;
}

/** Whether a projection is one of parallel lines (its last column says so): the sun's shadow view, which stands nowhere. */
const isParallel = (projection: N): N => projection.element(3).w.greaterThan(0.5);

/** The way from `place` to the light a shadow view draws for: a lamp's view stands at the lamp, the sun's looks along its light. */
export const towardLight = (projection: N, camera: N, position: N, place: N): N => select(isParallel(projection), camera.element(2).xyz, position.sub(place));

/**
 * The card of a picture for a light `toLight` of its pivot (any length): turned about the way up, or, for a picture that
 * looks at the view (`whole`), altogether. `runs`: the way its picture runs, which it keeps as well as it can turned so;
 * a light straight above turns it no further.
 */
export function turnedTo(toLight: N, worldUp: N, runs: N, whole: N): CardAxes {
  const across = cross(worldUp, toLight).toVar();
  const long = length(across).toVar();
  const side = select(long.greaterThan(length(toLight).mul(1e-3)), across.div(max(long, 1e-9)), runs).toVar();
  const right = side.mul(select(dot(side, runs).lessThan(0), float(-1), float(1))).toVar();
  const over = cross(normalize(toLight), right).toVar();
  return { right, up: select(whole, over.mul(select(dot(over, worldUp).lessThan(0), float(-1), float(1))), worldUp).toVar() };
}

/**
 * How far toward the light a point of a card is looked up, metres: a texel of the shadow map for one the light meets
 * straight on, and more the more it slants (`facing`: the cosine between the card's face and the way to the light). A
 * texel holds one depth for all it covers of the card, and a lookup reads the texels round its own too.
 */
export function offTheCard(facing: N, texel: N): N {
  const f = min(abs(facing), 1).toVar();
  return texel.mul(clamp(sqrt(float(1).sub(f.mul(f))).div(max(f, 1e-3)), 0, SLANT_MOST).mul(2).add(1));
}

/** A picture as a pixel of it knows it, in view space. */
export interface CardPoint {
  readonly pivot: N;
  /** The way it runs for a light. */
  readonly runs: N;
  /** Where the pixel's texel lies from the pivot, metres: to the right and up. */
  readonly across: N;
  readonly along: N;
  /** Whether it looks at the view, and whether it stands still in the world. */
  readonly whole: N;
  readonly fixed: N;
  /** The pixel's own place and the way the picture faces there (one that stands still). */
  readonly place: N;
  readonly face: N;
}

/**
 * Where a pixel of a picture is looked up in the shadow of a light, in view space. `toLight` answers the way to it from
 * a place; `texel`: how wide a texel of its map is there, metres.
 */
export function placeOnCard(p: CardPoint, worldUp: N, toLight: (from: N) => N, texel: N): N {
  const card = turnedTo(toLight(p.pivot), worldUp, p.runs, p.whole);
  const on = select(p.fixed, p.place, p.pivot.add(card.right.mul(p.across)).add(card.up.mul(p.along))).toVar();
  const way = normalize(toLight(on)).toVar();
  return on.add(way.mul(offTheCard(dot(select(p.fixed, p.face, cross(card.right, card.up)), way), texel)));
}

/** How wide a texel of a sun's shadow map is, metres. */
const texels = new WeakMap<THREE.DirectionalLightShadow, N>();

function texelOf(shadow: THREE.DirectionalLightShadow): N {
  let t = texels.get(shadow);
  if (t === undefined) texels.set(shadow, (t = uniform(0).setGroup(renderGroup).onRenderUpdate(() => (2 * shadow.camera.right) / shadow.mapSize.width)));
  return t;
}

/** The light among a build's whose shadow is drawn along parallel lines (null: none casts one). */
function sunOf(builder: { readonly lightsNode?: { getLights?(): THREE.Light[] } }): THREE.DirectionalLight | null {
  const casts = (l: THREE.Light): l is THREE.DirectionalLight => (l as THREE.DirectionalLight).isDirectionalLight === true && l.castShadow;
  return builder.lightsNode?.getLights?.().find(casts) ?? null;
}

/** Where a pixel is looked up in the sun's shadow, in the world (`receivedShadowPositionNode`); `onCard`: {@link placeOnCard} of that pixel. */
export function placeForSun(onCard: (toLight: (from: N) => N, texel: N) => N): N {
  return Fn((builder: Parameters<typeof sunOf>[0]) => {
    const sun = sunOf(builder);
    if (sun === null) return TSL.positionWorld;
    const place = TSL.cameraWorldMatrix.mul(vec4(onCard(() => TSL.lightTargetDirection(sun), texelOf(sun.shadow)), 1)).xyz;
    // Three moves the place on along the surface's normal by this much, which on a picture leads to the view.
    return place.sub(TSL.normalWorld.mul(TSL.reference('normalBias', 'float', sun.shadow).setGroup(renderGroup)));
  })();
}

/** What light of cosine `n` gives a surface it wraps round by `wrap` (0: none; 1: the whole way), beside what it gives without. */
export const wrappedLight = (n: N, wrap: N): N => clamp(n.add(wrap).div(wrap.add(1)), 0, 1).sub(clamp(n, 0, 1));

type Direct = Parameters<THREE.PhysicalLightingModel['direct']>;

/** Three's own lighting, with the light that comes round to a flat picture's front. */
class SpriteLighting extends THREE.PhysicalLightingModel {
  constructor(private readonly wrap: N) {
    super();
  }

  override direct(...[input, builder]: Direct): void {
    super.direct(input, builder);
    const { lightDirection, lightColor, reflectedLight } = input as unknown as { lightDirection: N; lightColor: N; reflectedLight: { directDiffuse: N } };
    const more = wrappedLight(TSL.normalView.dot(lightDirection), this.wrap);
    reflectedLight.directDiffuse.addAssign(more.mul(lightColor).mul(TSL.BRDF_Lambert({ diffuseColor: TSL.diffuseContribution })));
  }
}

/** The material of sprites: a standard one whose light comes round to the front. */
export class SpriteNodeMaterial extends THREE.MeshStandardNodeMaterial {
  static override get type(): string {
    return 'SpriteNodeMaterial';
  }
  /** How far the light comes round, 0-1 (a node; null: not at all). */
  wrapNode: N = null;

  override setupLightingModel(): THREE.PhysicalLightingModel {
    return this.wrapNode === null ? new THREE.PhysicalLightingModel() : new SpriteLighting(this.wrapNode);
  }
}
