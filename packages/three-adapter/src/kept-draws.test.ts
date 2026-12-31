/**
 * Kept draws: which draws are handed on as they were and which go through three, a frame at a time. three's own
 * renderer, programs and observers; only the graphics card is absent. Counts of draws, never time.
 */
import * as THREE from 'three';
import { attribute, attributeArray, float, instanceIndex, mrt, output, positionLocal, renderGroup, texture, uniform, vec3, vec4 } from 'three/tsl';
import { MeshStandardNodeMaterial, NodeMaterial, NodeUpdateType, TempNode, TextureNode } from 'three/webgpu';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { frameTurns, RESTLESS_FRAMES } from '@thirdlight/shared';

import { createAttributeInstancedMesh } from './attribute-instancing';
import { rendererWithoutCard } from './cardless-renderer-fixture';
import { choosesWhatIsDrawn } from './draw-hooks';
import { installKeptDraws, keptDrawsOf, takeKeptDrawCounts } from './kept-draws';
import { LAST_PLACES_KEY, LastPlaces } from './last-places';
import { installMotionVectors, MOTION_TARGET, motionFrameBegins, motionVectorOutput } from './motion-vectors';
import { setInputRefresh } from './node-inputs';
import { addRefreshRule, watched } from './observer-refresh';
import { objectNumber } from './place-nodes';
import { withPlainShadow, withShadowSources, type ShadowRenderObjectFn } from './shadow-source';
import { SKIN_DRAW_KEY, type SkinDraw } from './skin-draw';
import { SkinPalettes } from './skin-palettes';
import { staticDrawsFrame } from './material-looks';
import { FIXED_NODES_KEY, installInputRefresh } from './static-draws';

describe('kept draws', () => {
  let card: Awaited<ReturnType<typeof rendererWithoutCard>>;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  const inner = (): { _nodes: { nodeFrame: { renderId: number; frameId: number } }; _renderContexts: { get(t: null): object }; _currentRenderContext: object | null; lighting: { getNode(s: THREE.Scene): object }; info: { calls: number; render: { calls: number } } } => card.r as never;

  /** One frame that draws `meshes`: how many were handed on as they were. */
  const frame = (...meshes: THREE.Mesh[]): number => {
    staticDrawsFrame(card.r);
    const i = inner();
    i._nodes.nodeFrame.frameId += 1;
    return render(...meshes);
  };
  const render = (...meshes: THREE.Mesh[]): number => {
    const i = inner();
    i._nodes.nodeFrame.renderId += 1;
    i.info.calls += 1;
    i.info.render.calls += 1;
    i._currentRenderContext = i._renderContexts.get(null);
    Object.assign(i._currentRenderContext, { width: 64, height: 64, camera });
    card.drawn.length = 0;
    takeKeptDrawCounts(card.r);
    const three: ShadowRenderObjectFn = (...a) => (card.r as unknown as { renderObject(...a: unknown[]): void }).renderObject(...a);
    // (A shadow pass hands on what stands in for each caster's material.)
    const draw = scene.overrideMaterial === null ? three : withShadowSources(three, card.r);
    for (const m of meshes) draw(m, scene, camera, m.geometry, m.material, null, i.lighting.getNode(scene), null, undefined);
    return takeKeptDrawCounts(card.r)!.kept;
  };
  const still = (material: THREE.Material): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
    mesh.updateMatrixWorld(true);
    return mesh;
  };
  /** A mesh drawn until it is kept. */
  const settled = (material: THREE.Material): THREE.Mesh => {
    const mesh = still(material);
    for (let i = 0; i < 5; i += 1) frame(mesh);
    expect(frame(mesh)).toBe(1);
    return mesh;
  };
  /** A batch of two boxes, and the columns its copies are placed by. */
  const batchOfTwo = (): { mesh: THREE.Mesh; columns: THREE.InterleavedBuffer } => {
    const { mesh } = createAttributeInstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 2);
    (mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = 2;
    const columns = Object.values(mesh.geometry.attributes).flatMap((a) => ((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? [(a as THREE.InterleavedBufferAttribute).data] : []))[0]!;
    return { mesh, columns };
  };
  const pixel = (): THREE.DataTexture => {
    const t = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    t.needsUpdate = true;
    return t;
  };

  beforeAll(() => {
    installInputRefresh();
    installMotionVectors();
  });
  // The files run after this one build with three's own rules.
  afterAll(() => setInputRefresh(false));
  beforeEach(async () => {
    card = await rendererWithoutCard();
    installKeptDraws(card.r as never);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera();
  });

  it('are drawn every frame, and go through three once, and once more with each change', () => {
    const plain = still(new THREE.MeshStandardMaterial());
    const nodes = new MeshStandardNodeMaterial();
    nodes.colorNode = vec3(uniform(0.5), 0, 0);
    const withNodes = still(nodes);
    const kept = Array.from({ length: 8 }, () => {
      const n = frame(plain, withNodes);
      expect(card.drawn.map((d) => d.object)).toEqual([plain, withNodes]);
      return n;
    });
    expect(kept).toEqual([0, 2, 2, 2, 2, 2, 2, 2]);
    (plain.material as THREE.MeshStandardMaterial).roughness = 0.4;
    expect([frame(plain, withNodes), frame(plain, withNodes)]).toEqual([1, 2]);
  });

  it('go through three again when their material changes, their geometry does or they are mirrored, and are kept again after', () => {
    const material = new THREE.MeshStandardMaterial();
    const mesh = settled(material);
    const changes: (() => void)[] = [
      () => {
        mesh.scale.x = -1;
        mesh.updateMatrixWorld(true);
      },
      () => void (material.roughness = 0.2),
      () => void (material.map = pixel()),
      () => void (material.needsUpdate = true),
      () => void mesh.geometry.setAttribute('position', mesh.geometry.getAttribute('position').clone()),
      () => void (mesh.geometry = new THREE.SphereGeometry()),
      () => void (mesh.receiveShadow = true),
      () => void (scene.environmentIntensity = 0.5),
      () => void (mesh.material = material.clone()),
    ];
    for (const change of changes) {
      change();
      expect(frame(mesh)).toBe(0);
      for (let i = 0; i < 4; i += 1) frame(mesh);
      expect(frame(mesh)).toBe(1);
    }
  });

  it('go through three again when what their program binds changes, a texture or a buffer, and are given another value as they stand', () => {
    const shade = uniform(0.5);
    const lift = uniform(0).onObjectUpdate(({ object }) => (object as THREE.Object3D).userData['lift'] as number);
    const map = texture(pixel());
    const rows = attributeArray(4, 'vec4');
    const m = new MeshStandardNodeMaterial();
    m.colorNode = map.mul(shade);
    m.positionNode = positionLocal.add(vec3(0, lift, 0)).add(rows.element(instanceIndex).xyz);
    const [a, b] = [still(m), still(m)];
    a.userData['lift'] = 1;
    b.userData['lift'] = 2;
    for (let i = 0; i < 5; i += 1) frame(a, b);
    expect(frame(a, b)).toBe(2);
    const settle = (): void => {
      for (let i = 0; i < 4; i += 1) frame(a, b);
      expect(frame(a, b)).toBe(2);
    };
    // One object's own value is written, and both are kept.
    b.userData['lift'] = 3;
    expect(frame(a, b)).toBe(2);
    // So is one both are given alike: each has its own copy of it, written before its next draw.
    const givenShade = (): number => {
      const n = card.sent.filter((g) => {
        const { groupNode, buffer } = g as { groupNode?: { shared: boolean }; buffer?: Float32Array };
        return groupNode?.shared === false && buffer?.includes(0.75) === true;
      }).length;
      card.sent.length = 0;
      return n;
    };
    shade.value = 0.75;
    givenShade();
    expect(frame(a)).toBe(1);
    expect(givenShade()).toBe(1);
    expect(frame(a, b)).toBe(2);
    expect(givenShade()).toBe(1);
    expect(frame(a, b)).toBe(2);
    expect(givenShade()).toBe(0);
    map.value = pixel();
    expect(frame(a, b)).toBe(0);
    settle();
    // New contents are sent into the same texture, once, and the draws stand; read in another way it is bound anew.
    const bound = card.bound;
    let sends = 0;
    map.value.onUpdate = () => void (sends += 1);
    map.value.needsUpdate = true;
    expect(frame(a, b)).toBe(2);
    expect(sends).toBe(1);
    expect(card.bound).toBe(bound);
    map.value.wrapS = THREE.RepeatWrapping;
    map.value.needsUpdate = true;
    expect(frame(a, b)).toBe(0);
    settle();
    map.value.dispose();
    map.value.needsUpdate = true;
    expect(frame(a, b)).toBe(0);
    settle();
    rows.value = attributeArray(8, 'vec4').value;
    expect(frame(a, b)).toBe(0);
    settle();
    // New contents of the same buffer are sent, and the draws stand.
    card.written.length = 0;
    (rows.value as THREE.BufferAttribute).needsUpdate = true;
    expect(frame(a, b)).toBe(2);
    expect(card.written).toEqual([rows.value]);
  });

  it('are given a number of their program in the frame it is set, and another texture in the frame theirs went, though a material at rest has turns', () => {
    const shade = uniform(0.5);
    const nodes = new MeshStandardNodeMaterial();
    nodes.colorNode = vec3(shade, 0, 0);
    const plain = new THREE.MeshStandardMaterial({ map: pixel() });
    const [a, b] = [still(nodes), still(plain)];
    const turn = (): number => {
      frameTurns.begin(card, 0);
      return frame(a, b);
    };
    frameTurns.fixed = 3;
    try {
      for (let of = 0; of < 3; of += 1) {
        for (let i = 0; i <= RESTLESS_FRAMES + of; i += 1) turn();
        shade.value = of + 0.75;
        card.sent.length = 0;
        expect(turn()).toBe(2);
        expect(card.sent.some((g) => (g as { buffer?: Float32Array }).buffer?.includes(of + 0.75))).toBe(true);
        const was = plain.map!;
        plain.map = pixel();
        was.dispose();
        expect(turn()).toBe(1);
      }
    } finally {
      frameTurns.fixed = null;
    }
  });

  it('stand when two targets of one kind take turns, and go through three in one of another kind', () => {
    const [a, b, other] = [{}, {}, { type: THREE.HalfFloatType }].map((o) => new THREE.RenderTarget(64, 64, o)) as [THREE.RenderTarget, THREE.RenderTarget, THREE.RenderTarget];
    card.r.setRenderTarget(a);
    const mesh = settled(new THREE.MeshStandardMaterial());
    for (const target of [b, a, b]) {
      card.r.setRenderTarget(target);
      expect(frame(mesh)).toBe(1);
    }
    card.r.setRenderTarget(other);
    expect(frame(mesh)).toBe(0);
  });

  it('stand when something is written into their buffers or another part of them is drawn: that is sent before the draw', () => {
    const mesh = settled(new THREE.MeshStandardMaterial());
    card.written.length = 0;
    expect(frame(mesh)).toBe(1);
    expect(card.written).toEqual([]);
    const places = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    places.needsUpdate = true;
    expect(frame(mesh)).toBe(1);
    expect(card.written).toEqual([places]);
    expect(frame(mesh)).toBe(1);
    expect(card.written).toEqual([places]);
    mesh.geometry.setDrawRange(0, 3);
    expect(frame(mesh)).toBe(1);
    expect((card.drawn[0] as unknown as { drawRange: { count: number } }).drawRange.count).toBe(3);
  });

  it('have each of their buffers that was written sent, however many were and by whichever draw of them comes first', () => {
    const { mesh, columns } = batchOfTwo();
    for (let i = 0; i < 6; i += 1) frame(mesh);
    const [places, normals, triangles] = [mesh.geometry.getAttribute('position'), mesh.geometry.getAttribute('normal'), mesh.geometry.index!] as THREE.BufferAttribute[];
    const written = (...of: (THREE.BufferAttribute | THREE.InterleavedBuffer | undefined)[]): Set<unknown> => {
      for (const b of of) b!.needsUpdate = true;
      card.written.length = 0;
      expect(frame(mesh)).toBe(1);
      expect(card.written.length).toBe(new Set(card.written).size);
      return new Set(card.written);
    };
    expect(written(columns)).toEqual(new Set([columns]));
    expect(written(normals)).toEqual(new Set([normals]));
    expect(written(triangles, columns, places)).toEqual(new Set([columns, places, triangles]));
    expect(written()).toEqual(new Set());
    // Its copies are written once more between two passes of a frame: sent before each.
    columns.needsUpdate = true;
    card.written.length = 0;
    expect(frame(mesh)).toBe(1);
    columns.needsUpdate = true;
    expect(render(mesh)).toBe(1);
    expect(card.written).toEqual([columns, columns]);
  });

  it('have what is written into a buffer their program reads sent before they are drawn, whether three asks what it reads or not', () => {
    for (const fixed of [false, true]) {
      const rows = attributeArray(4, 'vec4');
      const m = new MeshStandardNodeMaterial();
      m.positionNode = positionLocal.add(rows.element(instanceIndex).xyz);
      if (fixed) m.userData[FIXED_NODES_KEY] = { changed: () => false };
      const [a, b] = [settled(m), settled(m)];
      for (let i = 0; i < 3; i += 1) frame(a, b);
      card.written.length = 0;
      const places = a.geometry.getAttribute('position') as THREE.BufferAttribute;
      const values = rows.value as unknown as THREE.BufferAttribute;
      const sent = (): number[] => [places, values].map((x) => card.written.filter((w) => w === x).length);
      // A new row, and the vertices that name it.
      values.needsUpdate = true;
      places.needsUpdate = true;
      expect(frame(a, b)).toBe(2);
      expect(sent()).toEqual([1, 1]);
      // A second time in one frame, between two passes.
      values.needsUpdate = true;
      expect(render(a, b)).toBe(2);
      expect(sent()).toEqual([1, 2]);
      expect(frame(a, b)).toBe(2);
      expect(sent()).toEqual([1, 2]);
      // Made anew, it is another one to be bound.
      (values as unknown as { dispose(): void }).dispose();
      const bound = card.bound;
      for (let i = 0; i < 5; i += 1) frame(a, b);
      expect(card.bound).toBeGreaterThan(bound);
      expect(frame(a, b)).toBe(2);
    }
  });

  it('go through three when how their texture lies or how the scene lights their material changes: that is asked once for all that wear it', () => {
    const map = pixel();
    const m = new THREE.MeshStandardMaterial({ map });
    scene.environment = pixel();
    const [a, b] = [still(m), still(m)];
    const settle = (): void => {
      for (let i = 0; i < 5; i += 1) frame(a, b);
      expect(frame(a, b)).toBe(2);
    };
    settle();
    const asked = vi.spyOn(map, 'updateMatrix');
    frame(a, b);
    const once = asked.mock.calls.length;
    frame(a, b, still(m), still(m));
    asked.mockClear();
    frame(a, b);
    expect(asked.mock.calls.length).toBe(once);
    map.offset.x = 0.25;
    expect(frame(a, b)).toBe(0);
    settle();
    scene.environmentIntensity = 0.5;
    expect(frame(a, b)).toBe(0);
    settle();
    scene.environmentRotation.y = 1;
    expect(frame(a, b)).toBe(0);
    settle();
  });

  it('are given another number of their own object as they stand, whoever finds it', () => {
    const lift = objectNumber(0, 'float', (o) => (o.userData['lift'] as number | undefined) ?? 0);
    const other = uniform(0).onObjectUpdate(({ object }) => ((object as THREE.Object3D).userData['other'] as number | undefined) ?? 0);
    const m = new MeshStandardNodeMaterial();
    m.positionNode = positionLocal.add(vec3(0, lift.add(other), 0));
    const [a, b] = [still(m), still(m)];
    b.userData['lift'] = 2;
    const settle = (): void => {
      for (let i = 0; i < 5; i += 1) frame(a, b);
      expect(frame(a, b)).toBe(2);
      expect(frame(b, a)).toBe(2);
    };
    /** The numbers sent for the draws' own groups of uniforms. */
    const ownSent = (): number[] => card.sent.flatMap((g) => {
      const { groupNode, buffer } = g as { groupNode?: { shared: boolean }; buffer?: Float32Array };
      return groupNode?.shared === false && buffer !== undefined ? [...buffer] : [];
    });
    settle();
    for (const by of ['lift', 'other']) {
      for (const value of [37.5, 38.5]) {
        b.userData[by] = value;
        card.sent.length = 0;
        expect(frame(a, b)).toBe(2);
        expect(ownSent()).toContain(value);
      }
    }
    settle();
    card.sent.length = 0;
    expect(frame(a, b)).toBe(2);
    expect(ownSent()).toEqual([]);
  });

  it('are told by the texture their own object chooses, whichever the last draw of their program was given', () => {
    /** Reads the texture of the object drawn. */
    class OfObject extends TextureNode {
      override update(at: Parameters<TextureNode['update']>[0]): ReturnType<TextureNode['update']> {
        this.value = (at as unknown as { object: THREE.Object3D }).object.userData['picture'] as THREE.Texture;
        return undefined;
      }
    }
    Object.defineProperty(OfObject.prototype, 'updateType', { get: () => NodeUpdateType.OBJECT, set: () => undefined, configurable: true });
    const m = new MeshStandardNodeMaterial();
    m.colorNode = new OfObject(pixel()) as never;
    const [a, b] = [still(m), still(m)];
    a.userData['picture'] = pixel();
    b.userData['picture'] = pixel();
    for (let i = 0; i < 6; i += 1) frame(a, b);
    expect(frame(a, b)).toBe(2);
    expect(frame(b, a)).toBe(2);
    b.userData['picture'] = pixel();
    expect(frame(a, b)).toBe(1);
    for (let i = 0; i < 4; i += 1) frame(a, b);
    expect(frame(a, b)).toBe(2);
  });

  it('are told by the buffer their own object binds, whichever the last draw of their program was given', () => {
    const pools = [attributeArray(4, 'vec4').value, attributeArray(4, 'vec4').value, attributeArray(4, 'vec4').value];
    const pool = attributeArray(4, 'vec4');
    const place = uniform(0, 'uint').onObjectUpdate(({ object }) => {
      const { pool: of } = (object as THREE.Object3D).userData as { pool: number };
      pool.value = pools[of]!;
      return 0;
    });
    const m = new MeshStandardNodeMaterial();
    m.positionNode = positionLocal.add(pool.element(place).xyz);
    const [a, b] = [still(m), still(m)];
    a.userData['pool'] = 0;
    b.userData['pool'] = 1;
    for (let i = 0; i < 6; i += 1) frame(a, b);
    expect(frame(a, b)).toBe(2);
    // The last one drawn is another one now: nothing of either changed.
    expect(frame(b, a)).toBe(2);
    expect(frame(a, b)).toBe(2);
    // What is written into either is sent.
    card.written.length = 0;
    (pools[0] as unknown as THREE.BufferAttribute).needsUpdate = true;
    expect(frame(a, b)).toBe(2);
    expect(card.written).toEqual([pools[0]]);
    // The first one's is another: only it goes through three, and is bound to that.
    a.userData['pool'] = 2;
    const { bound } = card;
    expect(frame(a, b)).toBe(1);
    expect(card.bound).toBe(bound + 1);
    for (let i = 0; i < 4; i += 1) frame(a, b);
    expect(frame(a, b)).toBe(2);
  });

  it('of characters\' parts drawn from their pool stand while the pool is written every frame, which is sent before them, until its buffer is another', () => {
    const pool = new SkinPalettes();
    const rig = (bones: number): THREE.Skeleton => {
      const chain = Array.from({ length: bones }, () => new THREE.Bone());
      const s = new THREE.Skeleton(chain);
      expect(pool.attach(s)).not.toBeNull();
      return s;
    };
    const walker = rig(4);
    const part = (material: THREE.Material): THREE.Mesh => {
      const box = new THREE.BoxGeometry();
      const n = box.getAttribute('position').count;
      box.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array(n * 4), 4));
      box.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(n * 4).fill(0.25), 4));
      const { mesh } = createAttributeInstancedMesh(box, material, 2, { paletteBases: true });
      mesh.userData[SKIN_DRAW_KEY] = { pool, bind: new THREE.Matrix4(), morphs: null } satisfies SkinDraw;
      return mesh;
    };
    const nodes = new MeshStandardNodeMaterial();
    nodes.colorNode = vec3(uniform(0.5), 0, 0);
    const parts = [part(new THREE.MeshStandardMaterial()), part(nodes)];
    /** A step of the walker, and the frame. */
    const step = (): number => {
      walker.bones[0]!.position.x += 0.1;
      walker.bones[0]!.updateMatrixWorld(true);
      pool.write();
      return frame(...parts);
    };
    for (let i = 0; i < 6; i += 1) step();
    for (let i = 0; i < 3; i += 1) {
      card.written.length = 0;
      card.sent.length = 0;
      expect(step()).toBe(2);
      expect(card.written).toEqual([pool.attribute]);
      // Which half of it is this frame's goes with what the program's draws share, and nothing of their own does.
      expect(new Set(card.sent.map((b) => (b as { name: string }).name))).toEqual(new Set(['render']));
    }
    // More characters than it has room for: a larger buffer is to be bound.
    const { attribute } = pool;
    rig(1000);
    expect(pool.attribute).not.toBe(attribute);
    const { bound } = card;
    expect(step()).toBe(0);
    expect(card.bound).toBe(bound + 2);
    for (let i = 0; i < 4; i += 1) step();
    expect(step()).toBe(2);
    pool.dispose();
  });

  it('are told by the picture their own caster is cut out by, though one material stands in for all of them in a shadow pass', () => {
    scene.overrideMaterial = withPlainShadow(Object.assign(new NodeMaterial(), { isShadowPassMaterial: true }));
    const cut = (map: THREE.Texture): THREE.Mesh => still(new THREE.MeshStandardMaterial({ map, alphaTest: 0.5 }));
    const [first, second] = [pixel(), pixel()];
    const [a, b] = [cut(first), cut(second)];
    for (let i = 0; i < 6; i += 1) frame(a, b);
    // Two lights' passes of a frame.
    expect([frame(a, b), render(a, b), render(b, a)]).toEqual([2, 2, 2]);
    // A larger picture takes the place of the second one's: what is bound for it is gone from the card.
    second.dispatchEvent({ type: 'dispose' });
    second.needsUpdate = true;
    const { bound } = card;
    expect(frame(a, b)).toBe(1);
    expect(card.bound).toBe(bound + 1);
    for (let i = 0; i < 4; i += 1) frame(a, b);
    expect(frame(a, b)).toBe(2);
    // The first one wears another's material: it is cut out by that one's picture.
    a.material = new THREE.MeshStandardMaterial({ map: second, alphaTest: 0.5 });
    expect(frame(a, b)).toBe(1);
    expect(card.bound).toBe(bound + 2);
  });

  it('have the copies a pass wrote for itself sent in that pass, though the frame has looked at their geometry before', () => {
    const box = new THREE.BoxGeometry();
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', box.getAttribute('position'));
    g.setAttribute('normal', box.getAttribute('normal'));
    g.setIndex(box.index);
    const columns = new THREE.InstancedInterleavedBuffer(new Float32Array(8), 4, 1);
    g.setAttribute('tint', new THREE.InterleavedBufferAttribute(columns, 4, 0));
    const m = new MeshStandardNodeMaterial();
    m.colorNode = attribute('tint', 'vec4');
    const mesh = still(m);
    mesh.geometry = g;
    for (let i = 0; i < 5; i += 1) frame(mesh);
    card.written.length = 0;
    // Two passes of one frame, each with its own list.
    columns.needsUpdate = true;
    expect(frame(mesh)).toBe(1);
    columns.needsUpdate = true;
    expect(render(mesh)).toBe(1);
    expect(card.written).toEqual([columns, columns]);
    expect(render(mesh)).toBe(1);
    expect(card.written).toHaveLength(2);
  });

  describe('of what moves', () => {
    /** The place the draws of a frame were given: the numbers of each group of uniforms sent for it that is not all draws'. */
    const placesSent = (): number[] => card.sent.flatMap((b) => {
      const { groupNode, buffer } = b as { groupNode?: { shared: boolean }; buffer?: Float32Array };
      return groupNode?.shared === false && buffer !== undefined ? [...buffer] : [];
    });
    const moved = (mesh: THREE.Mesh, x: number): void => {
      mesh.position.x = x;
      mesh.updateMatrixWorld(true);
    };

    it('stand, and are given the place before they are drawn', () => {
      const nodes = new MeshStandardNodeMaterial();
      nodes.colorNode = vec3(uniform(0.5), 0, 0);
      for (const material of [new THREE.MeshStandardMaterial(), nodes]) {
        const mesh = settled(material);
        for (let x = 11; x < 16; x += 1) {
          moved(mesh, x);
          card.sent.length = 0;
          expect(frame(mesh)).toBe(1);
          expect(card.drawn.map((d) => d.object)).toEqual([mesh]);
          expect(placesSent()).toContain(x);
        }
        // It stands again: nothing more is sent for it.
        card.sent.length = 0;
        expect(frame(mesh)).toBe(1);
        expect(placesSent()).toEqual([]);
      }
    });

    it('are kept though they never rest', () => {
      const mesh = still(new THREE.MeshStandardMaterial());
      const kept = Array.from({ length: 12 }, (_, i) => (moved(mesh, i), frame(mesh)));
      expect(kept.slice(-6)).toEqual([1, 1, 1, 1, 1, 1]);
    });

    it('are given their place once more in the frame after, where motion is drawn: the one they had last', () => {
      const target = new THREE.RenderTarget(64, 64, { count: 2 });
      target.textures.forEach((t, i) => void (t.name = ['output', MOTION_TARGET][i]!));
      card.r.setRenderTarget(target);
      card.r.setMRT(mrt({ output, [MOTION_TARGET]: motionVectorOutput() } as never));
      const next = (mesh: THREE.Mesh): number => {
        motionFrameBegins();
        card.sent.length = 0;
        return frame(mesh);
      };
      const mesh = still(new THREE.MeshStandardMaterial());
      for (let i = 0; i < 10; i += 1) next(mesh);
      expect(next(mesh)).toBe(1);
      expect(placesSent()).toEqual([]);
      moved(mesh, 21);
      expect(next(mesh)).toBe(1);
      // (Where it is now; its place of the frame before is still the old one.)
      expect(placesSent().filter((n) => n === 21)).toHaveLength(1);
      expect(next(mesh)).toBe(1);
      expect(placesSent().filter((n) => n === 21)).toHaveLength(2);
      expect(next(mesh)).toBe(1);
      expect(placesSent()).toEqual([]);
    });
  });

  it('of a batch stand though its copies are listed anew before each of its draws, where no motion is asked for', () => {
    scene.overrideMaterial = withPlainShadow(Object.assign(new NodeMaterial(), { isShadowPassMaterial: true }));
    const { mesh, columns } = batchOfTwo();
    const listed = (draw: (m: THREE.Mesh) => number): number => {
      columns.needsUpdate = true;
      card.written.length = 0;
      const n = draw(mesh);
      expect(card.drawn.map((d) => d.object)).toEqual([mesh]);
      expect(card.written).toEqual([columns]);
      return n;
    };
    frame(mesh);
    const kept = Array.from({ length: 4 }, () => [listed(render), listed(frame)]).flat();
    expect(kept).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
    // It goes somewhere else, and is the same draw there.
    mesh.matrixWorld.makeTranslation(1, 0, 0);
    expect(listed(frame)).toBe(1);
  });

  it('are tried more seldom while something about them changes every time, and as before once they lasted', () => {
    let tries = 0;
    addRefreshRule('light-volume', (needs) =>
      watched((draw, f) => needs(draw, f), {
        own: () => {
          tries += 1;
          return () => true;
        },
      }),
    );
    try {
      const { mesh, columns } = batchOfTwo();
      const moves = (times: number): number => {
        tries = 0;
        for (let i = 0; i < times; i += 1) {
          mesh.matrixWorld.elements[0]! *= -1;
          expect(frame(mesh)).toBe(0);
        }
        return tries;
      };
      // At once, then after two, then after every four.
      expect(moves(7)).toBe(3);
      expect(moves(96)).toBe(24);
      // At rest, it settles and lasts.
      for (let i = 0; i < 100; i += 1) frame(mesh);
      expect(moves(3)).toBe(2);
      for (let i = 0; i < 3; i += 1) {
        columns.needsUpdate = true;
        frame(mesh);
      }
      expect(frame(mesh)).toBe(1);
    } finally {
      addRefreshRule('light-volume', () => null);
    }
  });

  it('of a batch stand while its copies start and stop moving, with none of its values sent again, until the list of where they were outgrows its texture', () => {
    const target = new THREE.RenderTarget(1, 1, { count: 2 });
    ['output', 'velocity'].forEach((name, i) => void (target.textures[i]!.name = name));
    card.r.setRenderTarget(target);
    card.r.setMRT(mrt({ output, velocity: motionVectorOutput() } as never));
    const { mesh } = createAttributeInstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 4, { lastPlaces: true });
    const columns = Object.values(mesh.geometry.attributes).flatMap((a) => ((a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute ? [(a as THREE.InterleavedBufferAttribute).data] : []))[0]!;
    const places = new LastPlaces();
    mesh.userData[LAST_PLACES_KEY] = places;
    for (let i = 0; i < 6; i += 1) frame(mesh);
    /** A frame in which its copies are sent: whether it was handed on as it was, and how many groups of its own values were sent. */
    const sent = (): [number, number] => {
      columns.needsUpdate = true;
      card.sent.length = 0;
      const kept = frame(mesh);
      return [kept, card.sent.filter((g) => !(g as { groupNode: { shared: boolean } }).groupNode.shared).length];
    };
    expect(sent()).toEqual([1, 0]);
    for (let i = 0; i < 3; i += 1) places.add(new THREE.Matrix4().elements, 0);
    expect(sent()).toEqual([1, 0]);
    places.drawn();
    places.next();
    expect(sent()).toEqual([1, 0]);
    // Another texture: its draw is worked out anew, and the one before is there until then.
    const before = places.texture;
    let gone = 0;
    before.addEventListener('dispose', () => void (gone += 1));
    while (places.texture === before) places.add(new THREE.Matrix4().elements, 0);
    expect(gone).toBe(0);
    expect(sent()[0]).toBe(0);
    places.dispose();
    expect(gone).toBe(1);
  });

  it('let code that only chooses what is drawn run once a draw, before it, whichever way the draw goes', () => {
    const mesh = still(new THREE.MeshStandardMaterial());
    let part = 3;
    const seen: string[] = [];
    mesh.onBeforeRender = choosesWhatIsDrawn(() => {
      seen.push('before');
      mesh.geometry.setDrawRange(0, part);
    });
    mesh.onAfterRender = choosesWhatIsDrawn(() => void seen.push('after'));
    for (let i = 0; i < 8; i += 1) {
      seen.length = 0;
      // Kept by then, it draws another part of itself every frame.
      if (i > 5) part += 3;
      const kept = frame(mesh);
      if (i > 4) expect(kept).toBe(1);
      expect(seen).toEqual(['before', 'after']);
      expect((card.drawn[0] as unknown as { drawRange: { count: number } }).drawRange.count).toBe(part);
    }
    // One that is to go through three again: still once.
    (mesh.material as THREE.MeshStandardMaterial).roughness = 0.1;
    seen.length = 0;
    expect(frame(mesh)).toBe(0);
    expect(seen).toEqual(['before', 'after']);
  });

  it('stand when a buffer of something else is disposed, and are made anew when it was one of theirs', () => {
    const mesh = settled(new THREE.MeshStandardMaterial());
    const other = settled(new THREE.MeshStandardMaterial());
    other.geometry.dispose();
    expect(frame(mesh)).toBe(1);
    mesh.geometry.dispose();
    expect(frame(mesh)).toBe(0);
    expect(card.drawn).toHaveLength(1);
    for (let i = 0; i < 4; i += 1) frame(mesh);
    expect(frame(mesh)).toBe(1);
    (mesh.material as THREE.Material).dispose();
    expect(frame(mesh)).toBe(0);
    expect(card.drawn).toHaveLength(1);
  });

  it('are given what a render shares, of every kind, as three gives it', () => {
    const values = {
      number: uniform(1), whole: uniform(1, 'int'), two: uniform(new THREE.Vector2(1, 2)), three: uniform(new THREE.Vector3(1, 2, 3)), four: uniform(new THREE.Vector4(1, 2, 3, 4)),
      colour: uniform(new THREE.Color(0.1, 0.2, 0.3)), turn: uniform(new THREE.Matrix3()), place: uniform(new THREE.Matrix4()),
    };
    for (const v of Object.values(values)) v.setGroup(renderGroup);
    const { number, whole, two, three, four, colour, turn, place } = values;
    const material = new NodeMaterial();
    material.fragmentNode = place.mul(four).add(vec4(turn.mul(three).add(colour), number.add(two.x).add(two.y).add(float(whole))));
    settled(material);
    const group = keptDrawsOf(card.r)!.last!.parts[0]!.uniforms.shared.find((g) => (g.binding as unknown as { uniforms: { nodeUniform: { node: object } }[] }).uniforms.some((u) => u.nodeUniform.node === place))!;
    const theirs = group.binding as unknown as { buffer: Float32Array; clone(): { buffer: Float32Array; update(): boolean } };
    /** What three writes from nothing. */
    const anew = (): number[] => {
      const c = theirs.clone();
      c.update();
      return [...c.buffer];
    };
    group.update();
    expect([...theirs.buffer]).toEqual(anew());
    expect(group.update()).toBe(false);
    const changes: (() => void)[] = [
      () => void (number.value = 5), () => void (whole.value = 7), () => two.value.setY(9), () => three.value.setX(9), () => three.value.setZ(8), () => four.value.setW(6), () => four.value.setZ(5),
      () => colour.value.setRGB(0.1, 0.2, 0.9), () => colour.value.setRGB(0.5, 0.2, 0.9), ...Array.from({ length: 9 }, (_, k) => () => void (turn.value.elements[k]! += 3)), ...Array.from({ length: 16 }, (_, k) => () => void (place.value.elements[k]! += 3)),
      // (Another object in its place.)
      () => void (place.value = new THREE.Matrix4().makeTranslation(1, 2, 3)),
    ];
    for (const change of changes) {
      change();
      expect(group.update()).toBe(true);
      expect([...theirs.buffer]).toEqual(anew());
      expect(group.update()).toBe(false);
    }
    // Several in one picture.
    number.value = 8;
    two.value.setX(4);
    colour.value.setRGB(0, 0, 1);
    expect(group.update()).toBe(true);
    expect([...theirs.buffer]).toEqual(anew());
  });

  it('take up anew what they hold of the card only when a buffer of theirs went, though it is there again', () => {
    const mesh = settled(new THREE.MeshStandardMaterial());
    const other = settled(new THREE.MeshStandardMaterial());
    const kept = keptDrawsOf(card.r)!;
    const held = (): unknown => {
      expect(frame(mesh)).toBe(1);
      return kept.last!.parts[0]!.direct;
    };
    const first = held();
    expect(first).toBeTruthy();
    other.geometry.dispose();
    expect(held()).toBe(first);
    const { attributes } = kept.last!.parts[0]!.record._geometries as unknown as { attributes: { delete(b: object): void; update(b: object, type: number): void } };
    const { normal } = mesh.geometry.attributes;
    attributes.delete(normal!);
    // (Another mesh that draws from it has it made again.)
    attributes.update(normal!, 1);
    const second = held();
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);
    expect(held()).toBe(second);
  });

  it('of what has bones stand while it moves: its bones and its place are sent with every draw, its material is asked as every other', () => {
    const material = new THREE.MeshStandardMaterial({ map: pixel() });
    const boned = (): THREE.SkinnedMesh => {
      const geometry = new THREE.BoxGeometry();
      const n = geometry.getAttribute('position').count;
      geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(n * 4), 4));
      geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array.from({ length: n * 4 }, (_, i) => (i % 4 === 0 ? 1 : 0)), 4));
      const mesh = new THREE.SkinnedMesh(geometry, material);
      const bone = new THREE.Bone();
      mesh.add(bone);
      mesh.updateMatrixWorld(true);
      mesh.bind(new THREE.Skeleton([bone]));
      return mesh;
    };
    const [a, b] = [boned(), boned()];
    // (Draws of one program hold their bones in one node: they are read as they are sent.)
    let sent: { bones: boolean; floats: number[] }[] = [];
    (card.r.backend as unknown as { updateBinding(x: { isNodeUniformBuffer?: boolean; buffer: Float32Array; groupNode: { shared: boolean } }): void }).updateBinding = (x) => {
      if (!x.groupNode.shared) sent.push({ bones: x.isNodeUniformBuffer === true, floats: [...x.buffer] });
    };
    const step = (): number => {
      for (const [i, m] of [a, b].entries()) {
        m.skeleton.bones[0]!.position.x += 1 + i;
        m.position.y += 1;
        m.updateMatrixWorld(true);
      }
      sent = [];
      return frame(a, b);
    };
    for (let i = 0; i < 6; i += 1) step();
    for (let i = 0; i < 3; i += 1) {
      expect(step()).toBe(2);
      const [boneA, boneB] = [a, b].map((m) => m.skeleton.bones[0]!.matrixWorld.elements);
      expect(sent.filter((x) => x.bones).map((x) => x.floats[12])).toEqual([boneA![12], boneB![12]]);
      const own = sent.filter((x) => !x.bones);
      expect(own).toHaveLength(2);
      expect(own.every((x) => x.floats.includes(a.matrixWorld.elements[13]!))).toBe(true);
    }
    material.map = pixel();
    expect(step()).toBe(0);
    for (let i = 0; i < 4; i += 1) step();
    expect(step()).toBe(2);
    material.roughness = 0.25;
    expect(step()).toBe(0);
    // In a shadow pass, cut out by their picture, which three refreshes every time.
    material.alphaTest = 0.5;
    material.needsUpdate = true;
    scene.overrideMaterial = withPlainShadow(Object.assign(new NodeMaterial(), { isShadowPassMaterial: true }));
    for (let i = 0; i < 6; i += 1) step();
    expect(step()).toBe(2);
    expect(sent.filter((x) => x.bones).map((x) => x.floats[12])).toEqual([a, b].map((m) => m.skeleton.bones[0]!.matrixWorld.elements[12]));
    material.map = pixel();
    expect(step()).toBe(0);
  });

  it('have what all draws of a program share sent once a render, kept or not', () => {
    const m = new MeshStandardNodeMaterial();
    const [a, b] = [still(m), still(m)];
    for (let i = 0; i < 5; i += 1) frame(a, b);
    card.sent.length = 0;
    camera.position.x += 1;
    camera.updateMatrixWorld(true);
    expect(frame(a, b)).toBe(2);
    const shared = card.sent.length;
    expect(shared).toBeGreaterThan(0);
    card.sent.length = 0;
    camera.position.x += 1;
    camera.updateMatrixWorld(true);
    frame(a);
    expect(card.sent.length).toBe(shared);
  });

  it('are made of their own draws alone, though a picture is drawn within one of them with a mesh drawn part by part', () => {
    const inner = still(new THREE.MeshStandardMaterial());
    const r = card.r as unknown as { renderObject(...a: unknown[]): void; _currentRenderContext: object | null; _renderContexts: { get(t: object): object }; lighting: { getNode(s: THREE.Scene): object } };
    const target = new THREE.RenderTarget(8, 8);
    class Within extends TempNode {
      constructor() {
        super('float');
        this.updateBeforeType = NodeUpdateType.FRAME;
      }
      override setup(): never {
        return float(1) as never;
      }
      override updateBefore(): undefined {
        const outer = r._currentRenderContext;
        r._currentRenderContext = Object.assign(r._renderContexts.get(target), { width: 8, height: 8, camera });
        r.renderObject(inner, scene, camera, inner.geometry, inner.material, { start: 0, count: 6, materialIndex: 0 }, r.lighting.getNode(scene), null, undefined);
        r._currentRenderContext = outer;
      }
    }
    const material = new MeshStandardNodeMaterial();
    material.roughnessNode = new Within() as never;
    const mesh = settled(material);
    expect(card.drawn.map((d) => (d.object === inner ? 'within' : 'itself'))).toEqual(['within', 'itself']);
  });

  it('are not made of what runs other code round its draw', () => {
    const hooked = still(new THREE.MeshStandardMaterial());
    let calls = 0;
    hooked.onBeforeRender = () => void (calls += 1);
    for (let i = 0; i < 6; i += 1) expect(frame(hooked)).toBe(0);
    expect(calls).toBe(6);
    // One that comes to do so later goes through three from then on.
    const mesh = settled(new THREE.MeshStandardMaterial());
    mesh.onAfterRender = () => void (calls += 1);
    expect(frame(mesh)).toBe(0);
    expect(calls).toBe(7);
  });

  it('are told apart by the material they are drawn with in the same frame', () => {
    const mesh = still(new THREE.MeshStandardMaterial());
    const second = new THREE.MeshBasicMaterial();
    const both = (): number => {
      const n = frame(mesh);
      const own = mesh.material;
      mesh.material = second;
      const m = render(mesh);
      mesh.material = own;
      return n + m;
    };
    for (let i = 0; i < 5; i += 1) both();
    expect(both()).toBe(2);
  });

  it('do not include the draws of a program with a rule that does not say what it hangs on', () => {
    const odd = new MeshStandardNodeMaterial();
    addRefreshRule('skin-palettes', (needs, _builder, material) => (material === odd ? (ro, f) => needs(ro, f) : null));
    const mesh = still(odd);
    for (let i = 0; i < 6; i += 1) expect(frame(mesh)).toBe(0);
    addRefreshRule('skin-palettes', () => null);
  });
});
