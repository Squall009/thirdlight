/**
 * A quad over all a pass draws into that writes a depth whatever was there: what a kept shadow map held in one of its
 * places goes before the casters of that place are drawn again (a tile of the lamps' atlas, a patch of the sun's
 * static map). A clear would take the whole texture's depth: it asks no scissor.
 */
import * as THREE from 'three/webgpu';
import * as TSLTyped from 'three/tsl';

import type { N } from './effects-tsl';

const TSL: N = TSLTyped;
const { float, positionGeometry, vec4 } = TSL;

export class DepthQuad {
  readonly mesh: THREE.Mesh;
  /** It alone, for a place with nothing to draw over it. */
  readonly scene = new THREE.Scene();

  constructor(name: string, depth: N) {
    const m = new THREE.MeshBasicNodeMaterial();
    m.name = name;
    // Drawn with this material in the shadow pass, not the pass's override.
    (m as unknown as { allowOverride: boolean }).allowOverride = false;
    m.colorWrite = false;
    m.depthFunc = THREE.AlwaysDepth;
    m.side = THREE.DoubleSide;
    m.fog = false;
    m.lights = false;
    m.vertexNode = vec4(positionGeometry.xy, 0, 1);
    (m as unknown as { depthNode: N }).depthNode = depth;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), m);
    this.mesh.name = name;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.scene.add(this.mesh);
    this.scene.matrixWorldAutoUpdate = false;
    this.mesh.updateMatrixWorld();
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}

/** A quad that leaves a place empty: it writes the depth of what is farthest. */
export const wipeQuad = (name: string, reversed: boolean): DepthQuad => new DepthQuad(name, float(reversed ? 0 : 1));
