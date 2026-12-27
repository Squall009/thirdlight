import { type SpriteComponent, type SpriteSheet } from '@thirdlight/project-model';
import { createResourceManager, type SpritePicture } from '@thirdlight/runtime';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { AdapterSprites } from './adapter-sprites';
import { BATCHED_LAYER, createAutoBatcher } from './batching';
import { RenderGraph } from './render-graph';
import type { CpuRenderer } from './region-renderer-fixture';
import { SUBJECT_DRAW_KEY } from './see-through';
import { isStaticCaster } from './shadow-casters';
import { drawForView, SPRITE_ROW_KEY, type SpriteRows } from './sprite-rows';
import { rowOf, rowsRenderer } from './sprite-rows-fixture';
import { SHEET_KEEP_MS, type SpritesOption } from './sprite-sheets';
import { settle } from './test-wgsl';
import { seesAsView } from './view-hidden';

/** Four frames of a square metre each: three on the first page, one on the second. The walk has a side and its mirror. */
const HERO: SpriteSheet = {
  spriteSheetFormat: 1,
  sheetId: 'hero',
  name: 'Hero',
  pixelsPerMetre: 16,
  pages: [{ color: 'hero-a', size: [64, 16] }, { color: 'hero-b', size: [16, 16] }],
  frames: [['stand', 0, 0, 0, 16, 16], ['walk-1', 0, 16, 0, 16, 16], ['walk-2', 0, 32, 0, 16, 16], ['fall', 1, 0, 0, 16, 16]],
  animations: [
    { name: 'fall', steps: [[100]], directions: { front: ['fall'] } },
    { name: 'idle', steps: [[100]], directions: { front: ['stand'] } },
    { name: 'walk', steps: [[100], [100]], directions: { right: ['walk-1', 'walk-2'], left: { mirror: 'right' } } },
  ],
};

const picture = (animation: string, step = 0, direction: SpritePicture['direction'] = 'object'): SpritePicture => ({ sheet: 'hero', animation, step, frame: null, direction });

/** A scene with sprites as the adapter draws it: the render graph, the batches, and frames prepared and drawn. */
function stage(o: { load?: SpritesOption['loadTexture']; textureKey?: SpritesOption['textureKey'] } = {}) {
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => false);
  const batcher = createAutoBatcher(scene, { park: (x, on) => graph.park(x, on) });
  graph.setMembership(batcher);
  const sheets = new Map([['hero', HERO]]);
  const problems: string[] = [];
  const loads: string[] = [];
  /** Whose shadow the maps were told of since they were last read, `kept` where the one of what never moves holds it. */
  const told: string[] = [];
  const ids: string[] = [];
  const time = { ms: 0 };
  const sprites = new AdapterSprites({
    option: {
      sheet: (id) => sheets.get(id),
      loadTexture: async (id) => {
        loads.push(id);
        return o.load !== undefined ? o.load(id) : new THREE.Texture({ width: 4, height: 4 } as never);
      },
      ...(o.textureKey !== undefined ? { textureKey: o.textureKey } : {}),
      onProblem: (code) => problems.push(code),
    },
    resources: createResourceManager({ schedule: (run) => queueMicrotask(run) }),
    nodeFor: (id) => graph.nodeFor(id),
    regroup: (x) => batcher.touch(x),
    changed: () => undefined,
    shadowChanged: (mesh) => told.push(`${ids.find((id) => sprites.meshOf(id) === mesh)}${isStaticCaster(mesh) ? ' kept' : ''}`),
    now: () => time.ms,
  });
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1, 20);
  /** The further pictures' cameras. */
  const further: THREE.PerspectiveCamera[] = [];
  /** One more picture, number `n`, of a camera at the end of `z`. */
  const picture = (n: number, z: number): THREE.PerspectiveCamera => {
    const c = new THREE.PerspectiveCamera();
    c.position.set(0, 1, z);
    c.lookAt(0, 1, 0);
    seesAsView(c, n);
    further.push(c);
    return c;
  };
  const renderer: CpuRenderer = rowsRenderer(false);
  const written = { pictures: new Map<string, SpritePicture>(), sprites: new Map<string, Record<string, unknown>>() };
  const hidden = new Set<string>();
  const place = (id: string, x: number, z = 0, turn = 0): void => {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, turn, 0));
    graph.world.setLocal(id, [x, 0, z], q.toArray(), [1, 1, 1]);
  };
  const add = (id: string, component: Partial<SpriteComponent> = {}, x = 0, still = false): void => {
    ids.push(id);
    graph.addEntity(id, null);
    place(id, x);
    sprites.realize(id, { sheet: 'hero', ...component }, { sprite: component }, still);
  };
  /** See-through is for it, or no longer (see-through.ts marks what it draws). */
  const subject = (id: string, on: boolean): void => {
    const mesh = sprites.meshOf(id)!;
    if (on) mesh.userData[SUBJECT_DRAW_KEY] = true;
    else delete mesh.userData[SUBJECT_DRAW_KEY];
    batcher.touch(mesh);
  };
  const remove = (id: string): void => {
    graph.removeEntity(id);
    sprites.release(id);
  };
  /** A frame prepared (`draw: false`: held back after that); the bytes of rows it sent. */
  const frame = (draw = true): number => {
    graph.update();
    graph.setHidden(hidden);
    const views = [camera, ...further].map((c) => {
      c.updateMatrixWorld();
      return { camera: c, frustum: new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse)) };
    });
    sprites.frame(renderer, views, hidden, written);
    batcher.update(camera);
    if (draw) sprites.drawn();
    return sprites.diagnostics().rowBytes;
  };
  const rows = (sprites as unknown as { rows: SpriteRows }).rows;
  const batches = (): THREE.Mesh[] => scene.children.filter((x): x is THREE.Mesh => x.userData['tlBatch'] === true);
  /** The copies each batch draws: a sprite's row, and where it stands. */
  const copies = (): { row: number; at: number[] }[][] => batches().filter((b) => b.visible).map((b) => {
    const g = b.geometry as THREE.InstancedBufferGeometry;
    const { array, stride } = (Object.values(g.attributes).find((a) => (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute) as THREE.InterleavedBufferAttribute).data;
    return Array.from({ length: g.instanceCount }, (_, i) => ({ row: array[i * stride + 7]!, at: [12, 13, 14].map((k) => array[i * stride + k]!) }));
  });
  /** The sprites each batch draws, by the row its copies carry. */
  const drawn = (): number[][] => copies().map((b) => b.map((c) => c.row).sort((x, y) => x - y));
  /** Whose shadow the maps were told of since the last time. */
  const heard = (): string[] => told.splice(0).sort();
  /** Row `id` holds, in picture `view`. */
  const row = (id: string, view = 0): number[][] => rowOf(rows, renderer, sprites.meshOf(id)!.userData[SPRITE_ROW_KEY] as number, view);
  return { scene, sprites, graph, camera, further, picture, written, hidden, sheets, problems, loads, time, add, subject, remove, place, frame, batches, copies, drawn, heard, row, rows };
}

/** The frame a row shows (its place on the page), mirrored or not, and the drawn frames its picture changed and it moved in. */
const shown = (r: number[][]): { x: number; mirrored: boolean; changed: number; moved: number } => ({ x: r[0]![2]! < 0 ? r[0]![0]! + r[0]![2]! : r[0]![0]!, mirrored: r[0]![2]! < 0, changed: r[3]![3]!, moved: r[4]![3]! });

describe('sprites as they are drawn', () => {
  it('come in once their images are here, all of a page in one draw, and write nothing while they stand still', async () => {
    const s = stage();
    for (let i = 0; i < 5; i += 1) s.add(`e${i}`, { animation: 'idle' }, i);
    s.frame();
    expect([s.sprites.holdsStart, s.sprites.diagnostics().waiting, s.batches().length]).toEqual([true, 5, 0]);
    await settle();
    expect(s.sprites.holdsStart).toBe(false);
    s.frame();
    expect(s.drawn()).toEqual([[0, 1, 2, 3, 4]]);
    expect(s.loads.sort()).toEqual(['hero-a', 'hero-b']);
    expect([s.frame(), s.frame()]).toEqual([0, 0]);
    s.remove('e1');
    s.frame();
    expect(s.drawn()).toEqual([[0, 2, 3, 4]]);
    // One alone is drawn the same way.
    for (const i of [2, 3, 4]) s.remove(`e${i}`);
    s.frame();
    expect(s.drawn()).toEqual([[0]]);
  });

  it('show what the simulation says: a new picture writes one row, and no draw is made for it', async () => {
    const s = stage();
    s.add('a');
    s.add('b', {}, 2);
    s.written.pictures.set('a', picture('idle')).set('b', picture('idle'));
    s.frame();
    await settle();
    s.frame();
    const [batch] = s.batches();
    s.frame();
    s.written.pictures.set('b', picture('walk', 1, 'right'));
    expect(s.frame()).toBe(4 * 16);
    expect(shown(s.row('b'))).toMatchObject({ x: 0.5, mirrored: false, changed: 4 });
    expect(shown(s.row('a'))).toMatchObject({ x: 0, changed: 2 });
    expect(s.batches()).toEqual([batch]);
    expect(s.frame()).toBe(0);
  });

  it('turn another side to a camera that goes round them, and only those write that show one', async () => {
    const s = stage();
    s.add('walks');
    s.add('stands', {}, 2);
    s.written.pictures.set('walks', picture('walk')).set('stands', picture('idle'));
    s.place('walks', 0, 0, Math.PI / 2);
    s.frame();
    await settle();
    s.frame();
    // It walks along +X: to the right for a camera at +Z.
    expect(shown(s.row('walks'))).toMatchObject({ x: 0.25, mirrored: false });
    s.camera.position.set(2, 1, 20);
    s.camera.lookAt(0, 0, 0);
    expect(s.frame()).toBe(0);
    // On its other side, both throw their shadows the way this view runs; the one that stands shows what it did.
    s.camera.position.set(0, 1, -20);
    s.camera.lookAt(0, 0, 0);
    expect(s.frame()).toBe(2 * 6 * 16);
    expect(shown(s.row('walks'))).toMatchObject({ x: 0.25, mirrored: true });
    expect(shown(s.row('stands'))).toMatchObject({ x: 0, changed: 2 });
    expect(s.frame()).toBe(0);
  });

  it('throw their shadows the way the view runs, in steps, and tell the maps when they take one', async () => {
    const s = stage();
    s.add('a', { animation: 'idle' });
    s.add('no shadow', { animation: 'idle', castShadow: false }, 1);
    s.add('board', { animation: 'idle', facing: 'fixed' }, 2);
    s.frame();
    await settle();
    s.frame();
    /** The view goes round by `degrees`; the angle the picture of `a` runs at. */
    const turn = (degrees: number): number => {
      s.camera.position.set(20 * Math.sin((degrees * Math.PI) / 180), 1, 20 * Math.cos((degrees * Math.PI) / 180));
      s.camera.lookAt(0, 1, 0);
      s.frame();
      return Math.round((s.row('a')[5]![3]! * 180) / Math.PI);
    };
    expect([turn(0), s.heard()]).toEqual([0, []]);
    // It follows once the view is past three sixteenths of a turn from it, and goes back as late.
    expect([turn(30), turn(60), s.heard()]).toEqual([0, 0, []]);
    expect([turn(70), s.heard()]).toEqual([270, ['a']]);
    expect([turn(40), turn(25), s.heard()]).toEqual([270, 270, []]);
    expect([turn(15), s.heard()]).toEqual([0, ['a']]);
  });

  it('say how far aside of its place a pixel of theirs looks up its shadow: as far as their largest picture turns', () => {
    const s = stage();
    expect(s.sprites.shadowLookupM).toBe(0);
    s.add('a');
    s.frame();
    // A metre wide and high on its foot's middle.
    const one = 2 * Math.hypot(0.5, 1);
    expect(s.sprites.shadowLookupM).toBeCloseTo(one, 6);
    s.graph.world.setLocal('a', [0, 0, 0], [0, 0, 0, 1], [1, 3, 1]);
    s.frame();
    expect(s.sprites.shadowLookupM).toBeCloseTo(3 * one, 6);
    s.remove('a');
    expect(s.sprites.shadowLookupM).toBe(0);
  });

  it('are told of when another picture throws another shadow, and not for another colour', async () => {
    const s = stage();
    s.add('a');
    s.add('b', {}, 2);
    s.written.pictures.set('a', picture('idle')).set('b', picture('idle'));
    s.frame();
    await settle();
    s.frame();
    expect([s.heard(), s.frame(), s.heard()]).toEqual([[], 0, []]);
    s.written.pictures.set('b', picture('walk', 1, 'right'));
    s.frame();
    expect(s.heard()).toEqual(['b']);
    s.written.sprites.set('a', { tint: '#ff0000', flashAmount: 1 });
    s.frame();
    expect(s.heard()).toEqual([]);
    s.written.sprites.set('a', { cutoff: 0.9 });
    s.frame();
    expect(s.heard()).toEqual(['a']);
  });

  it('of an object that never moves keep their shadow while they show one picture, and cast as what moves does until it has lasted', async () => {
    const s = stage();
    s.add('tree', {}, 0, true);
    s.add('walks', {}, 2);
    s.written.pictures.set('tree', picture('idle')).set('walks', picture('idle'));
    s.frame();
    await settle();
    s.frame();
    s.frame();
    /** The rows drawn together, those whose shadow is kept first. */
    const groups = (): number[][] => {
      const kept = s.batches().map((b) => isStaticCaster(b));
      return s.batches().map((b, i) => ({ b, i })).filter(({ b }) => b.visible).sort((x, y) => Number(kept[y.i]) - Number(kept[x.i])).map(({ b }) => s.drawn()[s.batches().filter((x) => x.visible).indexOf(b)]!);
    };
    expect([groups(), s.heard()]).toEqual([[[0], [1]], []]);
    s.written.pictures.set('tree', picture('fall'));
    s.written.pictures.set('tree', picture('walk', 0, 'right'));
    s.frame();
    // It goes out of the kept map, and is drawn with the others.
    expect([s.heard(), groups()]).toEqual([['tree kept'], [[0, 1]]]);
    s.written.pictures.set('tree', picture('walk', 1, 'right'));
    s.time.ms = 1000;
    s.frame();
    expect(s.heard()).toEqual(['tree']);
    s.time.ms = 2900;
    s.frame();
    expect([s.heard(), groups()]).toEqual([[], [[0, 1]]]);
    s.time.ms = 3000;
    s.frame();
    expect([s.heard(), groups()]).toEqual([['tree kept'], [[0], [1]]]);
    // It did not last: twice as long before it is kept again.
    s.written.pictures.set('tree', picture('idle'));
    s.frame();
    expect(s.heard()).toEqual(['tree kept']);
    s.time.ms = 6900;
    s.frame();
    expect(s.heard()).toEqual([]);
    s.time.ms = 7000;
    s.frame();
    expect(s.heard()).toEqual(['tree kept']);
    // An editor that moves it: the scene tells of that itself.
    s.place('tree', 5);
    s.frame();
    expect([s.heard(), groups()]).toEqual([[], [[0, 1]]]);
  });

  it('show the side the view has of them in the frame they come in, their images here already', async () => {
    const s = stage();
    s.add('a', { animation: 'walk' });
    s.frame();
    await settle();
    s.frame();
    s.add('b', { animation: 'walk' }, 2);
    // Turned to -X, away from where it faces when nobody turned it: its left for a camera at +Z.
    s.place('b', 2, 0, -Math.PI / 2);
    s.frame();
    expect(shown(s.row('b'))).toMatchObject({ x: 0.25, mirrored: true });
  });

  it('keep the picture they show until the one of another sheet is here', async () => {
    const waits: (() => void)[] = [];
    const s = stage({ load: (id) => new Promise((r) => (id.startsWith('armed') ? waits.push(() => r(new THREE.Texture({ width: 4, height: 4 } as never))) : r(new THREE.Texture({ width: 4, height: 4 } as never)))) });
    s.sheets.set('armed', { ...HERO, sheetId: 'armed', name: 'Armed', pages: [{ color: 'armed-a', size: [32, 16] }, HERO.pages[1]!], frames: [['stand', 0, 16, 0, 16, 16], ['fall', 1, 0, 0, 16, 16]], animations: HERO.animations.slice(0, 2) });
    s.add('a');
    s.written.pictures.set('a', picture('idle'));
    s.frame();
    await settle();
    s.frame();
    const [first] = s.batches();
    const before = s.row('a');
    s.written.pictures.set('a', { ...picture('idle'), sheet: 'armed' });
    s.frame();
    await settle();
    s.frame();
    expect([s.sprites.diagnostics().waiting, s.drawn(), first!.visible, s.row('a')[0]]).toEqual([1, [[0]], true, before[0]]);
    for (const w of waits) w();
    await settle();
    s.frame();
    expect([s.sprites.diagnostics().waiting, s.drawn(), first!.visible, shown(s.row('a')).x]).toEqual([0, [[0]], false, 0.5]);
    // Nobody shows the first sheet any more.
    s.time.ms = SHEET_KEEP_MS;
    s.frame();
    expect(s.sprites.diagnostics().sheets).toBe(1);
  });

  it('say where they were drawn last, also when a frame was prepared and never shown', async () => {
    const s = stage();
    s.add('a', { animation: 'idle' });
    s.frame();
    await settle();
    s.frame();
    s.frame();
    const now = s.rows.now;
    s.place('a', 1);
    s.frame(false);
    s.place('a', 2);
    s.frame(false);
    // Two frames held back: the last one on the screen had it at 0.
    expect([shown(s.row('a')).moved, s.row('a')[5]!.slice(0, 3)]).toEqual([now, [0, 0, 0]]);
    s.frame();
    s.place('a', 3);
    s.frame();
    expect([shown(s.row('a')).moved, s.row('a')[5]!.slice(0, 3)]).toEqual([now + 1, [2, 0, 0]]);
    expect(s.copies()).toEqual([[{ row: 0, at: [3, 0, 0] }]]);
    // It stands: the frame it moved in is another one, and nothing is written.
    expect(s.frame()).toBe(0);
  });

  it('are new again after they were hidden, wherever they stood before', async () => {
    const s = stage();
    s.add('a', { animation: 'idle' });
    s.frame();
    await settle();
    s.frame();
    s.hidden.add('a');
    s.frame();
    s.place('a', 9);
    s.frame();
    s.hidden.clear();
    const now = s.rows.now;
    s.frame();
    expect(shown(s.row('a'))).toMatchObject({ changed: now });
    expect(shown(s.row('a')).moved).toBeLessThan(0);
  });

  it('go to another draw with a picture on another page, and find the first one there when they come back', async () => {
    const s = stage();
    s.add('a');
    s.written.pictures.set('a', picture('idle'));
    s.frame();
    await settle();
    s.frame();
    const [first] = s.batches();
    s.written.pictures.set('a', picture('fall'));
    s.frame();
    const [, second] = s.batches();
    expect([first!.visible, second!.visible, s.drawn()]).toEqual([false, true, [[0]]]);
    s.written.pictures.set('a', picture('idle'));
    s.frame();
    expect([s.batches(), first!.visible, second!.visible]).toEqual([[first, second], true, false]);
  });

  it('are drawn by the same program while see-through is for one of them: through a batch it has to itself, one a page', async () => {
    const s = stage();
    s.add('a', { animation: 'idle' });
    s.add('b', { animation: 'idle' }, 2);
    s.frame();
    await settle();
    s.frame();
    const [shared] = s.batches();
    s.subject('a', true);
    s.frame();
    expect(s.drawn()).toEqual([[1], [0]]);
    const own = s.batches()[1]!;
    expect([own.material, own.geometry.index]).toEqual([shared!.material, shared!.geometry.index]);
    // A picture on another page has its own as well, and the first is there when it comes back.
    s.written.pictures.set('a', picture('fall'));
    s.frame();
    await settle();
    s.frame();
    expect(s.drawn()).toEqual([[1], [0]]);
    s.written.pictures.set('a', picture('idle'));
    s.frame();
    expect(s.drawn()).toEqual([[1], [0]]);
    expect(s.batches()).toHaveLength(3);
    expect(own.visible).toBe(true);
    // Neither is left once it shares again, nor once it is gone.
    s.subject('a', false);
    s.frame();
    expect(s.batches()).toEqual([shared]);
    expect(s.drawn()).toEqual([[0, 1]]);
    s.subject('a', true);
    s.frame();
    s.remove('a');
    s.frame();
    expect(s.batches()).toEqual([shared]);
    expect(s.drawn()).toEqual([[1]]);
  });

  it('look as their component says, then as a script does; a blink is new at once, a fade is not', async () => {
    const s = stage();
    s.add('a', { animation: 'idle', tint: '#ff8000', facing: 'camera' });
    s.frame();
    await settle();
    s.frame();
    expect(s.row('a')[2]).toEqual([0xff8000, 0xffffff, 128 * 256 + 128, 1]);
    const at = shown(s.row('a')).changed;
    s.written.sprites.set('a', { flashAmount: 0.1, tint: '#0000ff' });
    s.frame();
    expect(s.row('a')[2]!.slice(0, 3)).toEqual([0x0000ff, 0xffffff, 26 * 65536 + 128 * 256 + 128]);
    expect(shown(s.row('a')).changed).toBe(at);
    s.written.sprites.set('a', { flashAmount: 1 });
    const now = s.rows.now;
    s.frame();
    expect(shown(s.row('a')).changed).toBe(now);
  });

  it('take an edited sheet from the next sprite on, and an image imported again with it', async () => {
    const version = { of: 1 };
    const s = stage({ textureKey: (id) => `${id}@${version.of}` });
    s.add('a', { animation: 'idle' });
    s.frame();
    await settle();
    s.frame();
    const before = s.sprites.meshOf('a')!.geometry;
    expect(before.boundingSphere!.radius).toBeCloseTo(Math.hypot(0.5, 1), 5);
    s.sheets.set('hero', { ...HERO, pixelsPerMetre: 8 });
    version.of = 2;
    s.remove('a');
    s.add('a', { animation: 'idle' });
    await settle();
    s.frame();
    const after = s.sprites.meshOf('a')!.geometry;
    expect(after.boundingSphere!.radius).toBeCloseTo(2 * Math.hypot(0.5, 1), 5);
    expect([s.loads.length, s.sprites.diagnostics().sheets, s.drawn()]).toEqual([4, 1, [[0]]]);
  });

  it('keep a sheet a while after its last sprite, then let it go', async () => {
    const s = stage();
    s.add('a', { animation: 'idle' });
    s.frame();
    await settle();
    s.frame();
    s.remove('a');
    s.time.ms = SHEET_KEEP_MS - 1;
    s.frame();
    s.add('b', { animation: 'idle' });
    // Its images are still here: it is drawn in the frame it comes in.
    s.frame();
    expect([s.drawn(), s.loads.length]).toEqual([[[0]], 2]);
    s.remove('b');
    s.time.ms += SHEET_KEEP_MS;
    s.frame();
    expect([s.sprites.diagnostics().sheets, s.batches()]).toEqual([0, []]);
  });

  it('are plain rectangles where an image is missing, and nothing for a sheet the project lacks; the author is told once', async () => {
    const s = stage({ load: async () => null });
    s.add('a', { animation: 'idle' });
    s.add('b', { animation: 'idle' });
    s.add('c', { sheet: 'gone' });
    s.add('d', { frame: 'nobody' });
    s.frame();
    await settle();
    s.frame();
    expect(s.drawn().flat()).toHaveLength(3);
    expect(s.sprites.meshOf('c')).toBeNull();
    expect(s.problems.sort()).toEqual(['sprite_frame_missing', 'sprite_image_missing', 'sprite_image_missing', 'sprite_sheet_missing']);
  });

  it('are picked where their picture stands, turned to the view', async () => {
    const s = stage();
    s.add('a', { animation: 'walk', direction: 'right' });
    s.camera.position.set(20, 1, 0);
    s.camera.lookAt(0, 1, 0);
    s.frame();
    await settle();
    s.frame();
    const ray = (y: number, z: number): THREE.Intersection[] => {
      const r = new THREE.Raycaster(new THREE.Vector3(20, y, z), new THREE.Vector3(-1, 0, 0));
      r.layers.enable(BATCHED_LAYER);
      return r.intersectObjects(s.graph.pickables(), false);
    };
    const [hit] = ray(0.9, 0.4);
    expect([hit!.distance, hit!.point.toArray(), hit!.object]).toEqual([20, [0, 0.9, 0.4], s.sprites.meshOf('a')]);
    expect(hit!.face!.normal.toArray().map((v) => Math.round(v * 1000) / 1000 + 0)).toEqual([1, 0, 0]);
    expect([ray(1.1, 0), ray(-0.1, 0), ray(0.5, 0.6)]).toEqual([[], [], []]);
  });

  it('keep the view from counting as still while a picture in it is new', async () => {
    const s = stage();
    s.add('a');
    s.written.pictures.set('a', picture('idle'));
    s.frame();
    await settle();
    for (let i = 0; i < 45; i += 1) s.frame();
    expect(s.sprites.animating()).toBe(false);
    s.written.pictures.set('a', picture('walk', 0, 'right'));
    s.frame();
    expect(s.sprites.animating()).toBe(true);
    for (let i = 0; i < 40; i += 1) s.frame();
    expect(s.sprites.animating()).toBe(false);
    // Behind the camera nothing of it is seen.
    s.place('a', 0, 60);
    s.written.pictures.set('a', picture('idle'));
    s.frame();
    expect(s.sprites.animating()).toBe(false);
  });
});

describe('sprites in several pictures of one frame', () => {
  /** A figure whose front lies on the first page and whose back on the second. */
  const TURNER: SpriteSheet = {
    ...HERO,
    animations: [{ name: 'stand', steps: [[100]], directions: { front: ['stand'], back: ['fall'] } }, ...HERO.animations],
  };
  const both = (s: ReturnType<typeof stage>, id: string): ReturnType<typeof shown>[] => [0, 1].map((v) => shown(s.row(id, v)));

  it('are each picture\'s own side of the same draws; a picture that turns writes what it alone sees of them', async () => {
    const s = stage();
    s.add('walks');
    s.add('stands', {}, 2);
    s.written.pictures.set('walks', picture('walk')).set('stands', picture('idle'));
    s.place('walks', 0, 0, Math.PI / 2);
    const across = s.picture(1, -20);
    s.frame();
    await settle();
    s.frame();
    // It walks along +X: to the right for the first picture, to the left for the one from the other side.
    expect(both(s, 'walks')).toMatchObject([{ x: 0.25, mirrored: false }, { x: 0.25, mirrored: true }]);
    expect(both(s, 'stands')).toMatchObject([{ x: 0 }, { x: 0 }]);
    expect(s.drawn()).toEqual([[0, 1]]);
    expect([s.frame(), s.frame()]).toEqual([0, 0]);
    // The further one comes round: only the figure whose side is another for it, and in no shadow.
    s.heard();
    across.position.set(0, 1, 20);
    across.lookAt(0, 1, 0);
    expect(s.frame()).toBe(4 * 16);
    expect(both(s, 'walks')).toMatchObject([{ mirrored: false, changed: 2 }, { mirrored: false, changed: 5 }]);
    expect([s.heard(), s.drawn()]).toEqual([[], [[0, 1]]]);
    // Another picture is another one for both.
    s.written.pictures.set('walks', picture('walk', 1));
    s.frame();
    expect(both(s, 'walks')).toMatchObject([{ x: 0.5, changed: 6 }, { x: 0.5, changed: 6 }]);
  });

  it('are drawn once more for a picture that sees a side on another page, and by that draw nowhere else', async () => {
    const s = stage();
    s.sheets.set('hero', TURNER);
    s.add('a');
    s.add('b', {}, 1);
    const across = s.picture(1, -20);
    s.frame();
    await settle();
    s.frame();
    const beside = [0, 1].map((row) => drawForView(row, 1));
    expect(s.drawn()).toEqual([[0, 1], beside]);
    /** Whether picture 1 has `id` from the draw there for it alone. */
    const apart = (id: string): boolean => s.row(id, 1)[1]![3]! < 0;
    expect([apart('a'), apart('b'), s.row('a')[1]![3]]).toEqual([true, true, 1]);
    // No shadow is thrown by it, and no ray meets it.
    const [, second] = s.batches();
    expect(second!.castShadow).toBe(false);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 0.5, 9), new THREE.Vector3(0, 0, -1));
    ray.layers.enable(BATCHED_LAYER);
    expect(ray.intersectObject(s.graph.nodeFor('a')!, true).map((h) => h.object)).toEqual([s.sprites.meshOf('a')]);
    // It comes round to the front: the figures' own draws have that, and the others stay where they are, unseen.
    across.position.set(0, 1, 20);
    across.lookAt(0, 1, 0);
    s.frame();
    expect([apart('a'), apart('b'), s.drawn()]).toEqual([false, false, [[0, 1], beside]]);
    // The first picture goes to the back, and has them from the second page: the further one from the first.
    s.camera.position.set(0, 1, -20);
    s.camera.lookAt(0, 1, 0);
    s.frame();
    expect([apart('a'), shown(s.row('a')).x, s.drawn().flat().sort((x, y) => x - y)]).toEqual([true, 0, [0, 1, ...beside]]);
    expect(s.drawn().map((d) => d.length)).toEqual([2, 2]);
    // The picture goes, and what was there for it with it; it comes again and sees what it saw.
    s.further.length = 0;
    s.frame();
    expect([s.drawn(), s.graph.nodeFor('a')!.children.length]).toEqual([[[0, 1]], 1]);
    s.further.push(across);
    s.frame();
    expect([apart('a'), s.drawn().flat().length]).toEqual([true, 4]);
    s.remove('a');
    s.frame();
    expect(s.drawn().flat().sort((x, y) => x - y)).toEqual([1, beside[1]]);
  });

  it('show a further picture what the first one sees until the images of its side are here, then its own', async () => {
    let arrive: () => void = () => undefined;
    const image = (): THREE.Texture => new THREE.Texture({ width: 4, height: 4 } as never);
    const s = stage({ load: (id) => new Promise((r) => (id === 'hero-b' ? (arrive = () => r(image())) : r(image()))) });
    s.sheets.set('hero', TURNER);
    s.add('a');
    s.picture(1, -20);
    s.frame();
    await settle();
    s.frame();
    expect([both(s, 'a').map((v) => v.x), s.drawn()]).toEqual([[0, 0], [[0]]]);
    arrive();
    await settle();
    s.frame();
    expect([s.row('a', 1)[1]![3], s.drawn()]).toEqual([-1, [[0], [drawForView(0, 1)]]]);
    // It shows a picture of another sheet: what it wore goes, the further picture's draw of it too.
    s.sheets.set('plain', { ...HERO, sheetId: 'plain', name: 'Plain' });
    s.written.pictures.set('a', { ...picture('idle'), sheet: 'plain' });
    s.frame();
    arrive();
    await settle();
    s.frame();
    expect([both(s, 'a').map((v) => v.x), s.drawn(), s.graph.nodeFor('a')!.children.length]).toEqual([[0, 0], [[0]], 1]);
  });
});
