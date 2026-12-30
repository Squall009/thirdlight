/**
 * The key light's maps for several pictures: those that read the same square share both maps' drawing, one seen from
 * far off has a static map of its own that is drawn beside the frames before the picture reads it, and what changes is
 * drawn again in the maps it lies in. No GPU: a renderer that culls as three does and records what is drawn.
 */
import { frameArbiter } from '@thirdlight/shared';
import * as THREE from 'three/webgpu';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CachedShadowNode, type ShadowParams } from './cached-shadow';
import { ShadowStandIn, ShadowUnderlay } from './cached-shadow-pass';
import { wgslOf, wgslRenderer } from './test-wgsl';
import { snapToLightGrid } from './cached-shadow-schedule';
import { STATIC_CASTER_KEY, StaticShadowRevision } from './shadow-casters';
import { recordingRenderer, shadowInside } from './shadow-renderer-fixture';
import { ViewFootprint } from './shadow-view-footprint';

const PARAMS: ShadowParams = { mapSize: 256, halfExtent: 16, near: 1, far: 100, distance: 40, bias: 0, normalBias: 0, turnDegrees: 0.25 };
const TEXEL = (2 * PARAMS.halfExtent) / PARAMS.mapSize;
const SUN = new THREE.Vector3(0.3, -1, 0.2).normalize();
/** Where somebody far off is: no map of the first square reaches there. */
const OFF = 200;
/** Frames a further square's static map takes: its slices, one a frame. */
const SLICES = 4;

const FRAME_MS = 1000 / 60;

/** The quads the maps are drawn with beside their casters. */
const QUADS = new Set(['static shadow underlay', 'static shadow wipe']);

function box(name: string, x: number, z: number, fixed: boolean): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial());
  m.name = name;
  m.position.set(x, 0.5, z);
  m.castShadow = true;
  if (fixed) m.userData[STATIC_CASTER_KEY] = true;
  m.updateMatrixWorld();
  return m;
}

/** A picture's camera on the ground at x, looking along x (`way` 1 or −1). */
function eyeAt(x: number, way: number): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  const at = {
    move(to: number) {
      c.position.set(to, 1.7, 0);
      c.rotation.set(0, way > 0 ? -Math.PI / 2 : Math.PI / 2, 0);
      c.updateMatrixWorld();
      c.matrixWorldInverse.copy(c.matrixWorld).invert();
    },
  };
  at.move(x);
  return c;
}

/** The key light's maps over `casters`, a frame at a time: each picture with its place and square, drawn in the order given. */
function stage(casters: THREE.Mesh[]) {
  const { renderer, renders } = recordingRenderer();
  const scene = new THREE.Scene();
  scene.add(...casters);
  const revision = new StaticShadowRevision(() => performance.now());
  const node = new CachedShadowNode(new THREE.DirectionalLight(), revision, PARAMS);
  const builder = { renderer, camera: { coordinateSystem: THREE.WebGPUCoordinateSystem }, createRenderTarget: (w: number, h: number) => new THREE.RenderTarget(w, h) };
  const inside = shadowInside<{ dynamicNode: { shadowMap: THREE.RenderTarget; ensureTarget(b: unknown): void }; staticNode: { shadowMap: THREE.RenderTarget } }>(node);
  node.setup(builder);
  inside.dynamicNode.ensureTarget(builder);
  let frameId = 0;
  let sun = SUN;
  const names = (target: THREE.RenderTarget | null, dynamic: boolean): string[] =>
    renders.filter((r) => (r.target === inside.dynamicNode.shadowMap) === dynamic && (dynamic || r.target !== null)).flatMap((r) => r.drawn).map((o) => o.name).filter((n) => !QUADS.has(n)).sort();
  return {
    node,
    revision,
    get sun() {
      return sun;
    },
    /**
     * A frame: the first square's place and pictures, the further one's (its maps asked for where `asks`), and what is
     * drawn with which square entered. What each map drew: the dynamic one a list a drawing, the static ones together.
     * `turns`: the sun is to shine along this from here on; it does once the maps are there.
     */
    frame(o: { at?: number; of: readonly THREE.Camera[]; further?: { at: number; of: readonly THREE.Camera[]; asks?: boolean }; draw: readonly (readonly [number, THREE.Camera])[]; turns?: THREE.Vector3 }) {
      renders.length = 0;
      frameId += 1;
      frameArbiter.beginFrame(performance.now(), FRAME_MS);
      if (o.turns !== undefined && node.takes(PARAMS, o.turns, true, false)) sun = o.turns;
      const comes = o.further?.asks === true ? node.comes(1, sun) : null;
      const at = new THREE.Vector3(o.at ?? 0, 0, 0);
      node.follow(at, snapToLightGrid(at, sun, TEXEL, new THREE.Vector3()), sun, o.of);
      if (o.further !== undefined) {
        const far = new THREE.Vector3(o.further.at, 0, 0);
        node.followFurther(1, far, snapToLightGrid(far, sun, TEXEL, new THREE.Vector3()), sun, o.further.of);
      }
      node.roll();
      const moving: string[][] = [];
      for (const [square, camera] of o.draw) {
        node.enter(square);
        const from = renders.length;
        node.updateBefore({ renderer, scene, camera, frameId });
        const own = renders.slice(from).filter((r) => r.target === inside.dynamicNode.shadowMap);
        if (own.length > 0) moving.push(own.flatMap((r) => r.drawn).map((m) => m.name).filter((n) => !QUADS.has(n)).sort());
      }
      frameArbiter.endFrame();
      return { comes, moving, fixed: names(null, false) };
    },
    dispose: () => node.dispose(),
  };
}

beforeEach(() => frameArbiter.setInterval(FRAME_MS));
afterEach(() => {
  frameArbiter.endFrame();
  frameArbiter.setInterval(null);
});

describe('pictures that read one square', () => {
  const west = eyeAt(0, -1);
  const east = eyeAt(4, 1);

  it('have both maps drawn once a frame, with what casts into either picture', () => {
    const s = stage([box('wall', 2, -6, true), box('west', -6, 0, false), box('east', 10, 0, false)]);
    const first = s.frame({ at: 2, of: [west, east], draw: [[0, east], [0, west]] });
    expect(first).toEqual({ comes: null, moving: [['east', 'west']], fixed: ['wall'] });
    expect(s.node.diagnostics().viewShare).toBeGreaterThan(0.2);
    const next = s.frame({ at: 2, of: [west, east], draw: [[0, east], [0, west]] });
    expect(next).toEqual({ comes: null, moving: [['east', 'west']], fixed: [] });
    expect([s.node.diagnostics().dynamicTotal, s.node.diagnostics().staticTotal]).toEqual([2, 1]);
    // One of them alone has what it reads itself.
    expect(s.frame({ at: 2, of: [west], draw: [[0, west]] }).moving).toEqual([['west']]);
    s.dispose();
  });

  it('a camera that is none of them (a probe\'s) has it drawn for itself, and the pictures again after it', () => {
    const s = stage([box('west', -6, 0, false), box('east', 10, 0, false)]);
    const probe = eyeAt(4, 1);
    expect(s.frame({ at: 2, of: [west], draw: [[0, west], [0, probe], [0, west]] }).moving).toEqual([['west'], ['east'], ['west']]);
    s.dispose();
  });
});

describe('the static depths under the moving map', () => {
  const light = new ShadowStandIn('test');
  light.size(PARAMS.mapSize, PARAMS.halfExtent, PARAMS.near, PARAMS.far);
  light.place(new THREE.Vector3(2, 0, 0), SUN, PARAMS.distance);
  const read = (camera: THREE.Camera): ViewFootprint => {
    const f = new ViewFootprint();
    expect(f.place(camera, light.shadow.camera as THREE.OrthographicCamera, 0.1)).toBe(true);
    return f;
  };
  /** The share of the map its triangles cover, those of each view for themselves. */
  const covered = (u: ShadowUnderlay): number => {
    const { position } = u.mesh.geometry.attributes as { position: THREE.BufferAttribute };
    const index = u.mesh.geometry.index!;
    const { start, count } = u.mesh.geometry.drawRange;
    let area = 0;
    for (let i = start; i < start + count; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector2(position.getX(index.getX(i + k)), position.getY(index.getX(i + k))));
      area += Math.abs((b!.x - a!.x) * (c!.y - a!.y) - (c!.x - a!.x) * (b!.y - a!.y)) / 2;
    }
    // (Clip space is two units wide.)
    return area / 4;
  };

  /** What the copy's program writes over a texel of the moving map where the static one holds `stored` (forward depths; null: it is left as it is). */
  const written = (u: ShadowUnderlay, reversed: boolean): ((stored: number) => number | null) => {
    const scene = new THREE.Scene();
    scene.add(u.mesh);
    const code = wgslOf(wgslRenderer(), scene, u.mesh).split('@fragment')[1]!;
    const texel = /(\w+) = textureLoad\(/.exec(code)![1]!;
    const lets = [...code.slice(0, code.indexOf('output.depth')).matchAll(/let (\w+) = (.+);/g)].map((m) => [m[1]!, m[2]!] as const);
    const [, scale, shift, nearest] = /\* object\.(\w+) \) \+ object\.(\w+)[ )]*, object\.(\w+)/.exec(code)!;
    // The texel lies inside the map; the program's other values are worked out as it does.
    const given = (e: string): string => (e.includes('fragCoord') ? '({ x: 4, y: 4 })' : e.startsWith('i32(') ? '7' : e);
    const run = new Function(texel, 'object', 'max', `${lets.map(([n, e]) => `const ${n} = ${given(e)};`).join(' ')} return ${/if \( (.+) \) \{/.exec(code)![1]!} ? null : ${/output\.depth = (.+);/.exec(code)![1]!};`) as (stored: number, object: object, max: typeof Math.max) => number | null;
    return (stored) => {
      const out = run(reversed ? 1 - stored : stored, { [scale!]: u.scale.value, [shift!]: u.shift.value, [nearest!]: u.nearest.value }, Math.max);
      return out === null || !reversed ? out : 1 - out;
    };
  };

  it.each([false, true])('hold what is before the near end at that end: what stands behind it would be in neither map (depth reversed: %s)', (reversed) => {
    const depths = [0.05, 0.1, 0.5, 0.95, 1];
    const through = (pressed: boolean): (number | null)[] => {
      const u = new ShadowUnderlay(new THREE.DepthTexture(8, 8), 8, reversed, pressed);
      // The static map begins a tenth of the moving one's range nearer to the light, and ends as much past it.
      u.scale.value = 1.2;
      u.shift.value = -0.1;
      const at = depths.map(written(u, reversed)).map((d) => (d === null ? null : Math.round(d * 1000) / 1000));
      u.dispose();
      return at;
    };
    expect(through(true)).toEqual([0, 0.02, 0.5, null, null]);
    // From one static map into the next it is left out, as a whole drawing would clip it.
    expect(through(false)).toEqual([null, 0.02, 0.5, null, null]);
  });

  it('are copied by one program, whichever map they go into: a map that steps builds none', () => {
    const programs = [false, true].map((pressed) => {
      const u = new ShadowUnderlay(new THREE.DepthTexture(8, 8), 8, false, pressed);
      const scene = new THREE.Scene();
      scene.add(u.mesh);
      const code = wgslOf(wgslRenderer(), scene, u.mesh);
      u.dispose();
      return code;
    });
    expect(programs[0]).toBe(programs[1]);
  });

  it('are copied where each picture reads the map, or all over it', () => {
    const u = new ShadowUnderlay(new THREE.DepthTexture(8, 8), 8, false);
    const [west, east, away] = [read(eyeAt(0, -1)), read(eyeAt(4, 1)), read(eyeAt(OFF, 1))];
    expect(covered(u)).toBeCloseTo(1);
    expect(west.share).toBeGreaterThan(0.05);
    expect(away.count).toBe(0);
    for (const views of [[west], [west, east], [away, east], [east, west, east, west], [away, away]]) {
      u.cover(views);
      expect(covered(u)).toBeCloseTo(views.reduce((sum, v) => sum + v.share, 0), 5);
    }
    u.cover(null);
    expect(covered(u)).toBeCloseTo(1);
    u.dispose();
  });
});

describe('a picture far off the first', () => {
  const near = eyeAt(0, -1);
  const far = eyeAt(OFF, 1);
  const casters = () => [box('wall here', -6, -3, true), box('here', -6, 0, false), box('wall there', OFF + 6, -3, true), box('there', OFF + 6, 0, false)];
  /** Frames until the further square is read, and the casters its static map was drawn with. */
  const brought = (s: ReturnType<typeof stage>) => {
    const drew: string[] = [];
    let frames = 0;
    for (;;) {
      const f = s.frame({ of: [near], further: { at: OFF, of: [far], asks: true }, draw: [[0, far], [0, near]] });
      if (f.comes === true) return { frames, drew };
      frames += 1;
      drew.push(...f.fixed);
      expect(frames).toBeLessThan(20);
    }
  };

  it('gets a static map of its own, a slice a frame beside the frames, and reads it once it is whole', () => {
    const s = stage(casters());
    s.frame({ of: [near, far], draw: [[0, far], [0, near]] });
    const { frames, drew } = brought(s);
    expect([frames, [...new Set(drew)]]).toEqual([SLICES, ['wall there']]);
    // From here on each picture's square has the moving map in its turn, and the static maps stay.
    for (let i = 0; i < 2; i += 1) {
      expect(s.frame({ of: [near], further: { at: OFF, of: [far] }, draw: [[1, far], [0, near]] })).toEqual({ comes: null, moving: [['there'], ['here']], fixed: [] });
    }
    s.dispose();
  });

  it('two far off together have theirs drawn once', () => {
    const s = stage([...casters(), box('behind', OFF - 6, 0, false)]);
    const other = eyeAt(OFF, -1);
    s.frame({ of: [near], draw: [[0, near]] });
    brought(s);
    expect(s.frame({ of: [near], further: { at: OFF, of: [far, other] }, draw: [[1, far], [1, other], [0, near]] }).moving).toEqual([['behind', 'there'], ['here']]);
    s.dispose();
  });

  it('what changes is drawn again in the map it lies in, and a change anywhere in both', () => {
    const s = stage(casters());
    s.frame({ of: [near], draw: [[0, near]] });
    brought(s);
    const pair = { of: [near], further: { at: OFF, of: [far] }, draw: [[1, far], [0, near]] } as const;
    const drawn = (): string[] => {
      const all = new Set<string>();
      for (let i = 0; i < 2 * SLICES; i += 1) for (const n of s.frame(pair).fixed) all.add(n);
      return [...all].sort();
    };
    expect(drawn()).toEqual([]);
    s.revision.changedWithin(OFF + 6, 0, -3, 1, 'portal');
    expect(drawn()).toEqual(['wall there']);
    s.revision.changedWithin(-6, 0, -3, 1, 'portal');
    expect(drawn()).toEqual(['wall here']);
    s.revision.bump();
    expect(drawn()).toEqual(['wall here', 'wall there']);
    expect(drawn()).toEqual([]);
    s.dispose();
  });

  it('goes back: its maps are kept a while for the next time, then let go', () => {
    const s = stage(casters());
    s.frame({ of: [near], draw: [[0, near]] });
    const alone = s.node.diagnostics().bytes;
    brought(s);
    const pair = s.node.diagnostics();
    expect(pair.bytes).toBeGreaterThan(alone);
    s.node.leave(1);
    expect(s.frame({ of: [near, far], draw: [[0, far], [0, near]] }).moving).toHaveLength(1);
    expect(s.node.diagnostics().bytes).toBe(pair.bytes);
    // Off again: what changed there meanwhile is in the map that is drawn now.
    expect(brought(s).frames).toBe(SLICES);
    expect(s.node.diagnostics().bytes).toBe(pair.bytes);
    for (let i = 0; i < 700; i += 1) s.node.leave(1);
    expect(s.node.diagnostics().bytes).toBeLessThan(pair.bytes);
    expect(s.node.diagnostics().staticTotal).toBeGreaterThanOrEqual(pair.staticTotal);
    // And one that is asked for after that is made anew.
    expect(brought(s).frames).toBe(SLICES);
    s.dispose();
  });

  it('under a sun that jumps both keep the old one until the maps of each square are there', () => {
    const s = stage(casters());
    s.frame({ of: [near], draw: [[0, near]] });
    brought(s);
    const other = new THREE.Vector3(-0.6, -1, 0.1).normalize();
    const pair = { of: [near], further: { at: OFF, of: [far] }, draw: [[1, far], [0, near]], turns: other } as const;
    const beside = new Set<string>();
    for (let i = 0; i < SLICES; i += 1) {
      const f = s.frame(pair);
      for (const n of f.fixed) beside.add(n);
      // The moving map goes on under the old sun in both.
      expect([s.node.changing, s.sun === SUN, f.moving]).toEqual([true, true, [['there'], ['here']]]);
    }
    expect([...beside].sort()).toEqual(['wall here', 'wall there']);
    expect(s.frame(pair)).toEqual({ comes: null, moving: [['there'], ['here']], fixed: [] });
    expect([s.node.changing, s.sun]).toEqual([false, other]);
    s.dispose();
  });
});

describe('a further look at the static casters\' changes', () => {
  it('has what is reported to the first, and takes it on its own', () => {
    const r = new StaticShadowRevision(() => 0);
    const b = r.beside();
    const anywhere = () => true;
    r.changedWithin(1, 0, 0, 1, 'portal');
    expect([r.meets(anywhere, new Set()), b.meets(anywhere, new Set())]).toEqual([true, true]);
    r.mapDrawn();
    expect([r.meets(anywhere, new Set()), b.meets(anywhere, new Set())]).toEqual([false, true]);
    r.bump();
    expect([r.value, b.value]).toEqual([1, 1]);
    r.hold(true);
    expect([r.holding, b.holding]).toEqual([true, true]);
    r.hold(false);
    // An arrival is waited for where it lies.
    r.arrived(0, 0, 0, 1);
    b.settle(anywhere, 0, 100);
    r.settle(() => false, 0, 100);
    expect([r.holding, b.holding]).toEqual([false, true]);
    b.end();
    r.bump();
    expect([r.value, b.value]).toEqual([2, 1]);
  });

  it('a caster is in the static maps when each that reaches it holds it', () => {
    const r = new StaticShadowRevision(() => 0);
    const o = new THREE.Mesh();
    r.setDrawnCheck(() => true, () => true);
    expect(r.holdsInStaticMap(o)).toBe(true);
    const b = r.beside();
    // One not drawn yet is no reason against it; one that reaches it and lacks it is.
    expect(r.holdsInStaticMap(o)).toBe(true);
    b.setDrawnCheck(() => false, () => false);
    expect(r.holdsInStaticMap(o)).toBe(true);
    b.setDrawnCheck(() => false, () => true);
    expect(r.holdsInStaticMap(o)).toBe(false);
    b.setDrawnCheck(() => true, () => true);
    r.setDrawnCheck(() => false, () => false);
    expect(r.holdsInStaticMap(o)).toBe(true);
    const stamp = r.drawnStamp;
    b.markDrawnUpdated();
    expect(r.drawnStamp).toBeGreaterThan(stamp);
    b.end();
    expect(r.holdsInStaticMap(o)).toBe(false);
  });
});
