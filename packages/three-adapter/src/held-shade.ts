/**
 * The shadows on what is held in the view.
 *
 * It is drawn before the world (`held-draws.ts`), so its front may stand
 * inside a wall the player walks up to, or in the corner they lean round:
 * there the sun and the lamps are shut out, and it would turn as black as the
 * inside of the wall. But nothing solid comes nearer to a character's eyes
 * than its own breadth. So each shadow is asked for twice, where a surface
 * stands and where the line of sight to it is still that near
 * ({@link HELD_CLEAR_M}), and what is lit at either place is lit. The near
 * place alone would not do: in the open it may lie in the shadow of the
 * character's own head.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';
import { isHeldDraw } from './held-sight';

const TSL: N = TSLTyped;
const { Fn, cameraPosition, float, lightShadowMatrix, max, min, mix, positionView, positionWorld, reference, renderGroup, select, texture, vec2, vec4 } = TSL;

/** How far from the eyes nothing solid stands (m): a little less than the half breadth of a person. */
export const HELD_CLEAR_M = 0.25;

const share: N = min(float(HELD_CLEAR_M).div(max(positionView.length(), 1e-6)), 1);
/** Where the line of sight to the surface drawn is at most {@link HELD_CLEAR_M} long: in view space, and in the world. */
export const clearView: N = positionView.mul(share);
const clearWorld: N = positionWorld.sub(cameraPosition).mul(share).add(cameraPosition);

/** What a node has that draws a light's map and reads it (three's own; null before its first program). */
export interface ShadowMapNode {
  readonly light: THREE.Object3D;
  readonly shadow: THREE.LightShadow;
  readonly shadowMap: THREE.RenderTarget | null;
}

/** The share of the sun that reaches a point in the world, by the map a shadow node has made for the same program: 0 where there is none to ask. */
class SunAtNode extends (THREE.Node as unknown as new (type: string) => { [k: string]: unknown }) {
  static get type(): string {
    return 'SunAtNode';
  }

  constructor(
    private readonly map: () => ShadowMapNode | null,
    private readonly place: N,
  ) {
    super('float');
  }

  setup(builder: N): N {
    const map = this.map();
    const depth = map?.shadowMap?.depthTexture ?? null;
    if (map === null || depth === null || depth.compareFunction === null) return float(0);
    const { shadow } = map;
    const reversed = builder.renderer.reversedDepthBuffer === true;
    const of = (name: string, type: string): N => reference(name, type, shadow).setGroup(renderGroup);
    // As three's own read of a sun's map (its light's lines are parallel: nothing to divide by).
    const c = lightShadowMatrix(map.light).mul(vec4(this.place, 1)).xyz.toVar();
    const at = vec2(c.x, c.y.oneMinus());
    const ref = reversed ? c.z.sub(of('bias', 'float')) : c.z.add(of('bias', 'float'));
    const texel = float(1).div(of('mapSize', 'vec2'));
    const tap = (x: number, y: number): N => texture(depth, at.add(texel.mul(vec2(x, y)))).compare(ref);
    const lit = tap(-0.5, -0.5).add(tap(0.5, -0.5)).add(tap(-0.5, 0.5)).add(tap(0.5, 0.5)).div(4);
    const inside = c.x.greaterThanEqual(0).and(c.x.lessThanEqual(1)).and(c.y.greaterThanEqual(0)).and(c.y.lessThanEqual(1)).and(reversed ? c.z.greaterThanEqual(0) : c.z.lessThanEqual(1));
    return select(inside, mix(1, lit, of('intensity', 'float')), 1);
  }
}

/** The key light's shadow, and for a held object the more lit of its two places'. */
class HeldShadowedNode extends (THREE.Node as unknown as new (type?: string | null) => { [k: string]: unknown }) {
  static get type(): string {
    return 'HeldShadowedNode';
  }

  constructor(
    readonly inner: N,
    private readonly map: () => ShadowMapNode | null,
  ) {
    super();
  }

  getNodeType(builder: N): string {
    return this.inner.getNodeType(builder);
  }

  setup(builder: N): N {
    if (!isHeldDraw(builder.material)) return this.inner;
    return Fn(() => {
      // First, for it makes the map.
      const here = this.inner.toVar();
      return max(here, TSL.nodeObject(new SunAtNode(this.map, clearWorld)));
    })();
  }

  dispose(): void {
    this.inner.dispose?.();
  }
}

/** The key light's shadow node `inner`, whose map `map` has, asked for at both places of what is held in the view (`light.shadow.shadowNode`). */
export function heldShadowed(inner: N, map: () => ShadowMapNode | null): N {
  return TSL.nodeObject(new HeldShadowedNode(TSL.nodeObject(inner), map));
}
