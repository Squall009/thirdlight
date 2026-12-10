/**
 * The shadow passes do not read the view camera's far plane: a voxel world raises it to hold the near field's reach
 * (far-depth.ts `ViewFarPlane`), and the shadows must cost what they did at the lens's own. From the same eye at a far
 * plane of 100 m and of 542 m: the key light's square and camera, the casters drawn into its dynamic and static maps,
 * and the local-light atlas's requests and tiles are the same. The renderer here culls each draw against the camera it
 * is handed, as three's does, and records what its render-object function draws into which target.
 */
import * as THREE from 'three/webgpu';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIGHT_LAYERS_ALL } from '@thirdlight/project-model';

import { ClusterLights } from './cluster-build';
import { createSceneLights } from './lights-shadows';
import { AdapterShadowAtlas, type AtlasLight } from './shadow-atlas-draw';
import { StaticShadowRevision } from './shadow-casters';
import { STATIC_KEY } from './static-merge';

type RenderObjectFn = (object: THREE.Object3D, scene: THREE.Scene, camera: THREE.Camera, geometry: THREE.BufferGeometry, material: THREE.Material, group: unknown) => void;

/** A renderer that frustum-culls each render against the camera it is given and records the objects drawn per target. */
function recordingRenderer() {
  let target: THREE.RenderTarget | null = null;
  let fn: RenderObjectFn | null = null;
  let mrt: unknown = null;
  const clear = new THREE.Color();
  let clearAlpha = 1;
  let scissor = false;
  const drawn = new Map<THREE.RenderTarget | null, THREE.Object3D[]>();
  const frustum = new THREE.Frustum();
  const pv = new THREE.Matrix4();
  const renderer = {
    coordinateSystem: THREE.WebGPUCoordinateSystem,
    reversedDepthBuffer: false,
    shadowMap: { enabled: true, type: THREE.PCFShadowMap },
    toneMapping: THREE.NoToneMapping,
    toneMappingExposure: 1,
    outputColorSpace: THREE.SRGBColorSpace,
    autoClear: true,
    autoClearColor: true,
    autoClearDepth: true,
    autoClearStencil: true,
    opaque: true,
    transparent: true,
    getRenderTarget: () => target,
    setRenderTarget: (t: THREE.RenderTarget | null) => void (target = t),
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getRenderObjectFunction: () => fn,
    setRenderObjectFunction: (f: RenderObjectFn | null) => void (fn = f),
    getPixelRatio: () => 1,
    setPixelRatio: () => undefined,
    getMRT: () => mrt,
    setMRT: (m: unknown) => void (mrt = m),
    getClearColor: (c: THREE.Color) => c.copy(clear),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c: THREE.ColorRepresentation, a = 1) => {
      clear.set(c);
      clearAlpha = a;
    },
    getScissorTest: () => scissor,
    setScissorTest: (s: boolean) => void (scissor = s),
    render(scene: THREE.Scene, camera: THREE.Camera): void {
      pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      frustum.setFromProjectionMatrix(pv, camera.coordinateSystem);
      scene.traverseVisible((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh !== true || !camera.layers.test(o.layers)) return;
        if (o.frustumCulled && !frustum.intersectsObject(o)) return;
        if (fn !== null) fn(o, scene, camera, mesh.geometry, mesh.material as THREE.Material, null);
        else renderer.renderObject(o);
      });
    },
    renderObject(object: THREE.Object3D): void {
      let list = drawn.get(target);
      if (list === undefined) drawn.set(target, (list = []));
      list.push(object);
    },
  };
  return { renderer, drawn };
}

const EYE = new THREE.Vector3(0, 2, 0);
const SUN = { id: 'sun', components: { light: { type: 'directional', color: '#ffffff', intensity: 1, direction: [0.5, -1, 0.4], castShadow: true } } };

/** Boxes every 12 m over 600 m by 700 m round and ahead of the eye, every other one static. */
function casters(scene: THREE.Scene): number {
  const geometry = new THREE.BoxGeometry(2, 4, 2);
  const material = new THREE.MeshStandardNodeMaterial();
  let n = 0;
  for (let x = -300; x <= 300; x += 12) {
    for (let z = -600; z <= 100; z += 12) {
      const m = new THREE.Mesh(geometry, material);
      m.position.set(x, 2, z);
      m.castShadow = true;
      m.name = `box ${x} ${z}`;
      if (n % 2 === 0) m.userData[STATIC_KEY] = 'scene-main';
      scene.add(m);
      n += 1;
    }
  }
  scene.updateMatrixWorld(true);
  return n;
}

function viewCamera(far: number): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, far);
  camera.position.copy(EYE);
  camera.lookAt(0, 0, -100);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
  return camera;
}

interface KeyNode {
  staticDirty: boolean;
  setup(builder: unknown): unknown;
  roll(): void;
  updateBefore(frame: unknown): void;
  staticNode: { shadowMap: THREE.RenderTarget | null; ensureTarget(builder: unknown): THREE.RenderTarget };
  dynamicNode: { shadowMap: THREE.RenderTarget | null; ensureTarget(builder: unknown): THREE.RenderTarget };
}

/** The cached shadow node under the key light's wrappers (the sun field's, the contact shadows'). */
function keyNode(light: THREE.DirectionalLight): KeyNode {
  let n = light.shadow.shadowNode as unknown as { inner?: unknown; staticDirty?: boolean };
  while (n.staticDirty === undefined && n.inner !== undefined) n = n.inner as typeof n;
  return n as unknown as KeyNode;
}

/** One frame of the key light's shadow at a view far plane: its square and camera, and the casters each map drew. */
function keyLightFrame(far: number) {
  const scene = new THREE.Scene();
  casters(scene);
  const lights = createSceneLights({ scene, startView: [0, 2, 0], resources: {} as never, loadCookie: null, bakedLight: () => false, place: () => undefined, shadingChanged: () => undefined, tagBits: new Map(), staticShadows: new StaticShadowRevision() });
  lights.realize(SUN);
  lights.select(() => 1, new Set());
  const light = scene.children.find((c): c is THREE.DirectionalLight => (c as THREE.DirectionalLight).isDirectionalLight === true)!;
  const camera = viewCamera(far);
  const { renderer, drawn } = recordingRenderer();
  const node = keyNode(light);
  const builder = { renderer, camera, createRenderTarget: (w: number, h: number) => new THREE.RenderTarget(w, h) };
  node.setup(builder);
  node.dynamicNode.ensureTarget(builder);
  lights.followCamera(camera);
  node.roll();
  node.updateBefore({ renderer, scene, camera, frameId: 1 });
  const names = (t: THREE.RenderTarget | null): string[] => (drawn.get(t) ?? []).filter((o) => o.name.startsWith('box')).map((o) => o.name).sort();
  const s = light.shadow.camera;
  const plan = { halfExtent: s.right, near: s.near, far: s.far, position: light.position.toArray(), target: light.target.position.toArray() };
  const result = { plan, dynamic: names(node.dynamicNode.shadowMap), static: names(node.staticNode.shadowMap) };
  lights.dispose();
  return result;
}

/** The atlas over a few frames at a view far plane: what it asked for, the tiles it drew, its records. */
function atlasFrames(far: number) {
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 1000 / 30));
  const atlas = new AdapterShadowAtlas({ movers: () => [], staticRevision: () => 0 }, 2048);
  const input = new ClusterLights();
  const camera = viewCamera(far);
  const lamp = (distance: number): AtlasLight => {
    const position = new THREE.Vector3(0, 2, -distance);
    const slot = input.add({ kind: 'point', position: position.toArray(), color: [1, 1, 1], reach: 10 });
    return { slot, key: { distance }, kind: 'point', spot: null, position, turn: null, reach: 10, range: 0, seen: true, casterMask: LIGHT_LAYERS_ALL, shadowed: true, cookie: false, twoSided: false };
  };
  const lamps = [lamp(30), lamp(150)];
  const { renderer } = recordingRenderer();
  const gpu = { setAtlas: () => undefined };
  const frames: unknown[] = [];
  for (let f = 0; f < 12; f += 1) {
    atlas.prepare(renderer as never, gpu as never, camera, lamps, input);
    const a = atlas as unknown as { requests: { key: { distance: number }; rank: number; fade: number; dirty: boolean; faces: number }[]; draws: { tile: { x: number; y: number; size: number } }[]; drawCount: number };
    frames.push({
      requests: a.requests.map((r) => ({ light: r.key.distance, rank: r.rank, fade: r.fade, dirty: r.dirty, faces: r.faces })),
      tiles: a.draws.slice(0, a.drawCount).map((d) => ({ ...d.tile })),
      records: atlas.shadows.count,
      shadow: [...input.shadow.subarray(0, input.count)],
    });
  }
  const diagnostics = atlas.diagnostics();
  atlas.dispose();
  vi.restoreAllMocks();
  return { frames, diagnostics };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the shadow passes and the view far plane', () => {
  it('the view far plane changes what the view draws (the recording renderer culls by it)', () => {
    const scene = new THREE.Scene();
    casters(scene);
    const count = (far: number): number => {
      const { renderer, drawn } = recordingRenderer();
      renderer.render(scene, viewCamera(far));
      return drawn.get(null)?.length ?? 0;
    };
    expect(count(542)).toBeGreaterThan(count(100));
  });

  it("the key light's square, its camera and the casters drawn into its dynamic and static maps are the same at 100 m and 542 m", () => {
    const short = keyLightFrame(100);
    const long = keyLightFrame(542);
    expect(short.dynamic.length).toBeGreaterThan(0);
    expect(short.static.length).toBeGreaterThan(0);
    expect(long.plan).toEqual(short.plan);
    expect(long.dynamic).toEqual(short.dynamic);
    expect(long.static).toEqual(short.static);
  });

  it("the atlas's requests, tiles and records for lights at 30 m and 150 m are the same at 100 m and 542 m", () => {
    const short = atlasFrames(100);
    const long = atlasFrames(542);
    // The near light is shadowed and given tiles; the far one ranks 0 (past the local shadow distance) either way.
    const last = short.frames.at(-1) as { requests: { light: number; rank: number }[]; records: number };
    expect(last.requests.find((r) => r.light === 30)!.rank).toBeGreaterThan(0);
    expect(last.requests.find((r) => r.light === 150)!.rank).toBe(0);
    expect(last.records).toBe(1);
    expect((short.frames as { tiles: unknown[] }[]).some((f) => f.tiles.length > 0)).toBe(true);
    expect(long.frames).toEqual(short.frames);
    expect(long.diagnostics).toEqual(short.diagnostics);
  });
});
