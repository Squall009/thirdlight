/**
 * The key light's maps over a few boxes, for the tests of what is drawn into which of them and when: the real cached
 * shadow node, a frame at a time in the adapter's order, seen from above through the recording renderer, on a clock
 * the test sets.
 */
import * as THREE from 'three/webgpu';

import { CachedShadowNode, type ShadowParams } from './cached-shadow';
import { snapToLightGrid } from './cached-shadow-schedule';
import { STATIC_CASTER_KEY, StaticShadowRevision, type StandingCasters } from './shadow-casters';
import { recordingRenderer, shadowInside } from './shadow-renderer-fixture';

/** The way the light shines. */
export const SUN = new THREE.Vector3(0.3, -1, 0.2).normalize();

const PARAMS: ShadowParams = { mapSize: 256, halfExtent: 16, near: 1, far: 100, distance: 40, bias: 0, normalBias: 0, turnDegrees: 0.25 };
const TEXEL = (2 * PARAMS.halfExtent) / PARAMS.mapSize;

function box(name: string, x: number, z: number, y: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  m.name = name;
  m.position.set(x, y, z);
  m.castShadow = true;
  m.updateMatrixWorld();
  return m;
}

/** A static box of a metre at (x, z). */
export function staticBox(name: string, x: number, z: number, y = 0.5): THREE.Mesh {
  const m = box(name, x, z, y);
  m.userData[STATIC_CASTER_KEY] = true;
  return m;
}

/** The same of an object that may move, as the render graph keeps what it places: nothing else composes its matrices ({@link moveBox}). */
export function looseBox(name: string, x: number, z: number, y = 0.5): THREE.Mesh {
  const m = box(name, x, z, y);
  m.matrixAutoUpdate = m.matrixWorldAutoUpdate = false;
  return m;
}

export function moveBox(m: THREE.Mesh, x: number, z = 0): void {
  m.position.set(x, m.position.y, z);
  m.updateMatrix();
  m.matrixWorld.copy(m.matrix);
}

interface Inside {
  readonly dynamicNode: { readonly shadowMap: THREE.RenderTarget; ensureTarget(builder: unknown): void };
  readonly staticNode: { readonly shadowMap: THREE.RenderTarget; readonly drawn: number; readonly drawnWith: { has(o: THREE.Object3D): boolean } };
}

/** The maps over `casters`, after their first frame; `standing`: who knows what of them stands for a while. */
export function keyLightStage(casters: readonly THREE.Mesh[], standing: (revision: StaticShadowRevision) => StandingCasters | null = () => null) {
  const { renderer, renders } = recordingRenderer();
  const scene = new THREE.Scene();
  scene.add(...casters);
  let now = 0;
  const revision = new StaticShadowRevision(() => now);
  revision.standing = standing(revision);
  const node = new CachedShadowNode(new THREE.DirectionalLight(), revision, PARAMS);
  const builder = { renderer, camera: { coordinateSystem: THREE.WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new THREE.RenderTarget(w, h) };
  const inside = shadowInside<Inside>(node);
  node.setup(builder);
  inside.dynamicNode.ensureTarget(builder);
  const camera = new THREE.PerspectiveCamera(90, 1, 0.1, 200);
  let frameId = 0;
  /** A frame with the view over (x, z): what is drawn into the static map (a place of it, or all: null) and into the moving one. */
  const frame = (x = 0, z = 0) => {
    renders.length = 0;
    camera.position.set(x, 30, z);
    camera.rotation.set(-Math.PI / 2, 0, 0);
    camera.updateMatrixWorld();
    const at = new THREE.Vector3(x, 0, z);
    node.roll();
    node.follow(at, snapToLightGrid(at, SUN, TEXEL, new THREE.Vector3()), SUN);
    node.updateBefore({ renderer, scene, camera, frameId: (frameId += 1) });
    const names = (r: (typeof renders)[number]): string[] => r.drawn.map((o) => o.name);
    const moving = inside.dynamicNode.shadowMap;
    return {
      still: renders.filter((r) => r.target !== moving && (r.target?.width ?? 0) > 1).map((r) => ({ place: r.scissor, drawn: names(r) })),
      moving: renders.filter((r) => r.target === moving).flatMap(names).filter((n) => n !== 'static shadow underlay'),
      by: node.diagnostics().staticBy,
    };
  };
  frame();
  return { scene, revision, inside, frame, wait: (ms: number): void => void (now += ms) };
}
