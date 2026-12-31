/**
 * The material library's assignment rules (no WebGL needed): a
 * mesh material named `n` takes mapping[n], else mapping["*"]; one built
 * material per (material, source) is shared; undo restores the file's; a
 * changed definition rebuilds; textures load once.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { stampColourPicks, type ModelColourSource } from '@thirdlight/project-model';

import { createMaterialLibrary, type MaterialDefLike } from './material-library';
import { SAMPLED_TEXTURES_KEY } from './material-textures';

function model(): THREE.Group {
  const g = new THREE.Group();
  const bark = new THREE.MeshStandardMaterial({ name: 'bark', color: 0x553311 });
  const leaf = new THREE.MeshStandardMaterial({ name: 'leaf', color: 0x33aa33 });
  g.add(new THREE.Mesh(new THREE.BoxGeometry(), bark), new THREE.Mesh(new THREE.BoxGeometry(), leaf));
  return g;
}
const mats = (g: THREE.Object3D): THREE.Material[] => g.children.map((c) => (c as THREE.Mesh).material as THREE.Material);
const FOLIAGE: MaterialDefLike = { materialId: 'mat-foliage', name: 'Foliage', shader: 'foliage', params: { windBend: 2 }, textures: {} };
const RED: MaterialDefLike = { materialId: 'mat-red', name: 'Red', shader: 'standard', params: { color: '#ff0000' }, textures: {} };

const settle = async (): Promise<void> => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };

describe('material library', () => {
  it('applies by material name with "*" as the fallback, shares built materials, and undoes', () => {
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    lib.setMaterials([FOLIAGE, RED]);
    const a = model();
    const b = model();
    const [barkA, leafA] = mats(a);
    const undoA = lib.apply(a, { '*': 'mat-foliage', bark: 'mat-red' });
    lib.apply(b, { '*': 'mat-foliage', bark: 'mat-red' });
    expect(mats(a)[0]!.name).toBe('Red');
    expect((mats(a)[0] as THREE.MeshStandardMaterial).color.getHexString()).toBe('ff0000');
    expect(mats(a)[1]!.name).toBe('Foliage');
    // The leaf keeps the file's colour (the foliage material sets none) and is double-sided.
    expect((mats(a)[1] as THREE.MeshStandardMaterial).color.getHex()).toBe(0x33aa33);
    expect(mats(a)[1]!.side).toBe(THREE.DoubleSide);
    expect(lib.animated()).toBe(true);
    undoA();
    expect(mats(a)).toEqual([barkA, leafA]);
  });

  it('holds the wind still on request: foliage then keeps no view drawing, water still does', () => {
    let changes = 0;
    const lib = createMaterialLibrary({ loadTexture: async () => null, onChange: () => void (changes += 1) });
    const WATER: MaterialDefLike = { materialId: 'mat-water', name: 'Water', shader: 'water', params: {}, textures: {} };
    lib.setMaterials([FOLIAGE, WATER]);
    lib.apply(model(), { '*': 'mat-foliage' });
    expect(lib.animated()).toBe(true);
    const before = changes;
    lib.setWindHeld(true);
    expect(changes, 'the view is asked to draw the held pose').toBe(before + 1);
    lib.setWindHeld(true);
    expect(changes, 'no change, no request').toBe(before + 1);
    expect(lib.animated()).toBe(false);
    lib.tick(5);
    expect(lib.animated()).toBe(false);
    lib.apply(model(), { '*': 'mat-water' });
    expect(lib.animated()).toBe(true);
    lib.setWindHeld(false);
    expect(lib.animated()).toBe(true);
  });

  it('gives the fluids the running game\'s clock, and the shared one where no game runs', () => {
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    const seconds = (): number => lib.fluid.env.time.value as number;
    lib.tick(40, 2.5);
    expect(seconds()).toBe(2.5);
    // Paused: the page's clock runs on, the fluids stand still with the game.
    lib.tick(41, 2.5);
    expect(seconds()).toBe(2.5);
    lib.tick(42);
    expect(seconds()).toBe(42);
  });

  it('rebuilds when a definition changes and drops a vanished material', () => {
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    lib.setMaterials([RED]);
    const a = model();
    lib.apply(a, { '*': 'mat-red' });
    const before = mats(a)[0];
    lib.setMaterials([{ ...RED, params: { color: '#00ff00' } }]);
    expect(mats(a)[0]).not.toBe(before);
    expect((mats(a)[0] as THREE.MeshStandardMaterial).color.getHexString()).toBe('00ff00');
    lib.setMaterials([]);
    expect(mats(a)[0]!.name).toBe('bark');
  });

  it('sets a project material\'s alpha over the file\'s by the rule a prop stamp\'s colour reads by (the texels kept agree)', () => {
    // The file's material: a cut-out at 0.3 with an opacity of 0.9 (as three's glTF loader builds a MASK).
    const fileCut = { alphaMode: 'MASK' as const, factor: 0.9, cutoff: 0.3 };
    const cases: Array<[string, Record<string, unknown>]> = [
      ['cut', { alphaMode: 'cutout' }],
      ['cutAt', { alphaMode: 'cutout', alphaCutoff: 0.7 }],
      ['cutoffOnly', { alphaCutoff: 0.7 }],
      ['faded', { alphaMode: 'blend', opacity: 0.4 }],
      ['solid', { alphaMode: 'opaque' }],
      ['plain', {}],
    ];
    const defs: MaterialDefLike[] = cases.map(([id, params]) => ({ materialId: id, name: id, shader: 'standard', params: { color: '#ffffff', ...params }, textures: {} }));
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    lib.setMaterials(defs);
    const leaf: ModelColourSource = { factor: [1, 1, 1], alpha: fileCut, image: null, name: 'leaf', imageIndex: null };
    const drawn: string[] = [];
    const stamped: string[] = [];
    for (const [id] of cases) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ name: 'leaf', alphaTest: 0.3, opacity: 0.9 })));
      lib.apply(g, { '*': id });
      const m = mats(g)[0]!;
      drawn.push(`${id}: ${m.transparent ? 'BLEND' : m.alphaTest > 0 ? `MASK ${m.alphaTest}` : 'OPAQUE'} ${m.opacity}`);
      const a = stampColourPicks([leaf], { materials: { leaf: id } }, defs)[0]!.alpha;
      stamped.push(`${id}: ${a.alphaMode === 'MASK' ? `MASK ${a.cutoff}` : a.alphaMode} ${a.factor}`);
    }
    expect(stamped).toEqual(drawn);
    // A cut-out names its cutoff or takes 0.5, never the file's; a cutoff alone changes nothing drawn.
    expect(drawn).toEqual(['cut: MASK 0.5 0.9', 'cutAt: MASK 0.7 0.9', 'cutoffOnly: MASK 0.3 0.9', 'faded: BLEND 0.4', 'solid: OPAQUE 0.9', 'plain: MASK 0.3 0.9']);
  });

  it("draws a glowing file material's slot without glow under a material that sets none, and with the material's own where it sets it", async () => {
    const lib = createMaterialLibrary({ loadTexture: async () => new THREE.Texture() });
    const AGED: MaterialDefLike = { materialId: 'mat-aged', name: 'Aged', shader: 'standard', params: { color: '#887766' }, textures: { map: 'tex-aged' } };
    const SCREEN: MaterialDefLike = { materialId: 'mat-screen', name: 'Screen', shader: 'standard', params: { emissive: '#00ff00', emissiveIntensity: 3 }, textures: {} };
    const BRIGHTER: MaterialDefLike = { materialId: 'mat-brighter', name: 'Brighter', shader: 'standard', params: { emissiveIntensity: 4 }, textures: {} };
    const MASKED: MaterialDefLike = { materialId: 'mat-masked', name: 'Masked', shader: 'standard', params: {}, textures: { emissiveMap: 'tex-glow' } };
    lib.setMaterials([AGED, SCREEN, BRIGHTER, MASKED]);
    const glowing = (): THREE.Group => {
      const g = new THREE.Group();
      // As an imported prop arrives: a white glow at 2 masked by its emission map.
      const src = new THREE.MeshStandardMaterial({ name: 'bench_LOD0_baked', emissive: 0xffffff, emissiveIntensity: 2 });
      src.emissiveMap = new THREE.Texture();
      g.add(new THREE.Mesh(new THREE.BoxGeometry(), src));
      return g;
    };
    const look = (materialId: string): THREE.MeshStandardMaterial => {
      const g = glowing();
      lib.apply(g, { bench_LOD0_baked: materialId });
      return mats(g)[0] as THREE.MeshStandardMaterial;
    };
    const aged = look('mat-aged');
    expect([aged.emissive.getHex(), aged.emissiveMap], 'no emissive of its own: no glow, the file\'s colour and map both gone').toEqual([0x000000, null]);
    expect(aged.color.getHexString()).toBe('887766');
    const screen = look('mat-screen');
    expect([screen.emissive.getHex(), screen.emissiveIntensity]).toEqual([0x00ff00, 3]);
    const brighter = look('mat-brighter');
    expect([brighter.emissive.getHex(), brighter.emissiveIntensity, brighter.emissiveMap !== null], 'an intensity alone scales the file\'s glow').toEqual([0xffffff, 4, true]);
    const masked = look('mat-masked');
    await new Promise((r) => setTimeout(r, 0));
    expect([masked.emissive.getHex(), masked.emissiveMap !== null], 'its own map, under the file\'s colour').toEqual([0xffffff, true]);
  });

  it('keeps a model file\'s normal scale with its sign, the green turned around where the frame comes from the UVs', () => {
    const lib = createMaterialLibrary({ loadTexture: async () => null });
    lib.setMaterials([RED]);
    // As three's glTF loader leaves them on a mesh without tangents: scale on x, y turned around.
    for (const [x, y] of [
      [1.5, -1.5],
      [-2, 2],
    ] as const) {
      const g = new THREE.Group();
      const src = new THREE.MeshStandardMaterial({ name: 'bark' });
      src.normalScale.set(x, y);
      g.add(new THREE.Mesh(new THREE.BoxGeometry(), src));
      lib.apply(g, { '*': 'mat-red' });
      const m = mats(g)[0] as THREE.MeshStandardMaterial;
      // BoxGeometry has no tangents: the frame is derived and y is −x.
      expect([m.normalScale.x, m.normalScale.y]).toEqual([x, -x]);
    }
  });

  it('loads a texture once and puts it on the slot', async () => {
    let loads = 0;
    const tex = new THREE.Texture();
    const lib = createMaterialLibrary({
      loadTexture: async () => {
        loads += 1;
        return tex;
      },
    });
    lib.setMaterials([{ ...RED, textures: { map: 'tex-1' } }]);
    const a = model();
    lib.apply(a, { '*': 'mat-red' });
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const m = mats(a)[0] as THREE.MeshStandardMaterial;
    expect(m.map).not.toBeNull();
    expect(m.map!.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(loads).toBe(1);
  });
  it('has its program from the start while its textures come one by one: one texel of what is not there yet in each place', async () => {
    const come = new Map<string, (t: THREE.Texture) => void>();
    const lib = createMaterialLibrary({ loadTexture: (id) => new Promise((ok) => come.set(id, ok)) });
    lib.setMaterials([{ ...RED, textures: { map: 'c', normalMap: 'n', ormMap: 'orm' } }]);
    const a = model();
    lib.apply(a, { '*': 'mat-red' });
    const m = mats(a)[0] as THREE.MeshStandardMaterial;
    const maps = (): (THREE.Texture | null)[] => [m.map, m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap];
    const texel = (t: THREE.Texture | null): number[] => [...((t!.image as { data?: Uint8Array } | null)?.data ?? [])];
    const white = [255, 255, 255, 255];
    expect(maps().map(texel)).toEqual([white, [128, 128, 255, 255], white, white, white]);
    // What three makes a program anew for.
    const key = (): unknown[] => maps().map((t) => [t!.mapping, t!.channel, t!.magFilter, t!.minFilter, t!.wrapS, t!.wrapT, t!.colorSpace]);
    const first = key();
    await settle();
    for (const id of ['n', 'orm', 'c']) {
      come.get(id)!(new THREE.Texture());
      await settle();
      expect(key(), id).toEqual(first);
    }
    expect(maps().map(texel)).toEqual([[], [], [], [], []]);
  });

  it('shares one prepared texture per (texture, colour space, wrap, tiling) across model files, freed with its last material', async () => {
    const tex = new THREE.Texture();
    const lib = createMaterialLibrary({ loadTexture: async () => tex });
    lib.setMaterials([
      { ...RED, textures: { map: 'tex-1', normalMap: 'tex-1' } },
      { ...RED, materialId: 'mat-tiled', name: 'Tiled', params: { color: '#ff0000', tiling: [4, 4] }, textures: { map: 'tex-1' } },
    ]);
    const files = [model(), model(), model()];
    const undo = files.map((g) => lib.apply(g, { '*': 'mat-red' }));
    const tiled = model();
    lib.apply(tiled, { '*': 'mat-tiled' });
    for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
    const meshes = files.flatMap((g) => mats(g)) as THREE.MeshStandardMaterial[];
    // Six built materials (two per file), one colour copy and one data copy of the texture.
    expect(new Set(meshes).size).toBe(6);
    expect(new Set(meshes.map((m) => m.map)).size).toBe(1);
    expect(new Set(meshes.map((m) => m.normalMap)).size).toBe(1);
    const map = meshes[0]!.map!;
    expect(map).not.toBe(tex);
    expect(map.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(meshes[0]!.normalMap!.colorSpace).toBe(THREE.NoColorSpace);
    // Another tiling is another copy.
    const tiledMap = (mats(tiled)[0] as THREE.MeshStandardMaterial).map!;
    expect(tiledMap).not.toBe(map);
    expect(tiledMap.repeat.x).toBe(4);
    let disposed = 0;
    map.addEventListener('dispose', () => (disposed += 1));
    undo[0]!();
    undo[1]!();
    expect(disposed).toBe(0);
    undo[2]!();
    expect(disposed).toBe(1);
  });

  it('a graph material whose texture parameter changes draws the texture it replaces until the new one arrives, then lets it go', async () => {
    const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
    const texA = new THREE.Texture();
    const texB = new THREE.Texture();
    let arriveB: (t: THREE.Texture) => void = () => undefined;
    const lib = createMaterialLibrary({ loadTexture: (id) => (id === 'tex-a' ? Promise.resolve(texA) : new Promise((r) => (arriveB = r))) });
    const graph = {
      nodes: [
        { id: 'out', type: 'unlit', position: [400, 0] as [number, number] },
        { id: 'skin', type: 'parameter', position: [0, 0] as [number, number], data: { key: 'skin' } },
        { id: 'read', type: 'sampleTexture', position: [200, 0] as [number, number] },
      ],
      edges: [
        { id: 'e1', from: { node: 'skin', port: 'value' }, to: { node: 'read', port: 'tex' } },
        { id: 'e2', from: { node: 'read', port: 'rgb' }, to: { node: 'out', port: 'color' } },
      ],
    };
    const skinned = (tex: string): MaterialDefLike => ({ materialId: 'mat-skin', name: 'Skin', shader: 'standard', params: {}, textures: {}, graph, parameters: [{ key: 'skin', type: 'texture', default: tex }] });
    const sampled = (o: THREE.Object3D): unknown[] => (((mats(o)[0]!.userData[SAMPLED_TEXTURES_KEY] as THREE.Texture[] | undefined) ?? []).map((t) => t.source));
    lib.setMaterials([skinned('tex-a')]);
    const a = model();
    lib.apply(a, { '*': 'mat-skin' });
    await tick();
    await tick();
    expect(sampled(a)).toEqual([texA.source]);
    const copyA = (mats(a)[0]!.userData[SAMPLED_TEXTURES_KEY] as THREE.Texture[])[0]!;
    let copyADisposed = 0;
    copyA.addEventListener('dispose', () => void (copyADisposed += 1));
    // Another texture there, on its way: the material draws texture A meanwhile (not nothing, which reads white).
    lib.setMaterials([skinned('tex-b')]);
    await tick();
    expect(sampled(a)).toEqual([texA.source]);
    expect(copyADisposed).toBe(0);
    // It arrives: texture B is drawn, and texture A, drawn by nothing now, is let go.
    arriveB(texB);
    await tick();
    await tick();
    expect(sampled(a)).toEqual([texB.source]);
    expect(copyADisposed).toBe(1);
  });

  it("a texture still loading is drawn as the host's stand-ins, each better one in turn, then as itself; each stand-in is let go", async () => {
    const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
    const final = new THREE.Texture();
    const first = new THREE.Texture();
    const better = new THREE.Texture();
    const late = new THREE.Texture();
    let arrive: (t: THREE.Texture) => void = () => undefined;
    let show: (t: THREE.Texture) => void = () => undefined;
    const asked: string[] = [];
    const lib = createMaterialLibrary({
      loadTexture: () => new Promise((r) => (arrive = r)),
      // The stand-in is asked for before the texture itself, once.
      previewTexture: (id, s) => {
        asked.push(id);
        show = s;
        return first;
      },
    });
    const graph = {
      nodes: [
        { id: 'out', type: 'unlit', position: [400, 0] as [number, number] },
        { id: 'read', type: 'sampleTexture', position: [200, 0] as [number, number], data: { texture: 'tex-slow' } },
      ],
      edges: [{ id: 'e', from: { node: 'read', port: 'rgb' }, to: { node: 'out', port: 'color' } }],
    };
    lib.setMaterials([{ materialId: 'mat-slow', name: 'Slow', shader: 'standard', params: {}, textures: {}, graph }]);
    const o = model();
    lib.apply(o, { '*': 'mat-slow' });
    const sampled = (): unknown[] => (((mats(o)[0]!.userData[SAMPLED_TEXTURES_KEY] as THREE.Texture[] | undefined) ?? []).map((t) => t.source));
    const disposed = new Set<THREE.Texture>();
    for (const t of [first, better, late]) t.addEventListener('dispose', () => void disposed.add(t));
    // Drawn as the first stand-in at once (not the absent value's white).
    expect(sampled()).toEqual([first.source]);
    expect(asked).toEqual(['tex-slow']);
    show(better);
    await tick();
    expect(sampled()).toEqual([better.source]);
    expect(disposed.has(first)).toBe(true);
    arrive(final);
    await tick();
    await tick();
    expect(sampled()).toEqual([final.source]);
    expect(disposed.has(better)).toBe(true);
    // A stand-in shown after the texture arrived is let go at once.
    show(late);
    expect(disposed.has(late)).toBe(true);
    expect(sampled()).toEqual([final.source]);
    expect(asked).toEqual(['tex-slow']);
  });

  it('a texture that cannot be made is drawn as its last stand-in, freed with it', async () => {
    const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
    const stand = new THREE.Texture();
    let fail: (t: THREE.Texture | null) => void = () => undefined;
    const lib = createMaterialLibrary({ loadTexture: () => new Promise((r) => (fail = r)), previewTexture: () => stand });
    const graph = {
      nodes: [
        { id: 'out', type: 'unlit', position: [400, 0] as [number, number] },
        { id: 'read', type: 'sampleTexture', position: [200, 0] as [number, number], data: { texture: 'tex-over' } },
      ],
      edges: [{ id: 'e', from: { node: 'read', port: 'rgb' }, to: { node: 'out', port: 'color' } }],
    };
    lib.setMaterials([{ materialId: 'mat-over', name: 'Over', shader: 'standard', params: {}, textures: {}, graph }]);
    const o = model();
    const undo = lib.apply(o, { '*': 'mat-over' });
    const sampled = (): unknown[] => (((mats(o)[0]!.userData[SAMPLED_TEXTURES_KEY] as THREE.Texture[] | undefined) ?? []).map((t) => t.source));
    let disposed = 0;
    stand.addEventListener('dispose', () => void (disposed += 1));
    fail(null);
    await tick();
    await tick();
    expect(sampled()).toEqual([stand.source]);
    expect(disposed).toBe(0);
    undo();
    lib.dispose();
    expect(disposed).toBe(1);
  });
});
