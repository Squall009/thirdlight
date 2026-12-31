/**
 * What a live frame draws for the first time waits for its program: left out, what it stands for drawn instead, and
 * no program built in the frame; then for its textures, a few sent a frame.
 */
import { frameArbiter } from '@thirdlight/shared';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { buildPacerOf, MISSED_MS } from './build-pacer';
import { awaitedWarmDraw } from './decal-programs';
import { firstDrawStage } from './first-draw-fixture';
import { attachFirstDraws, drawnAnew, drawnBefore, FIRST_DRAW_WAIT_MS, FirstDraws, mayBeLeftOut, STAND_INS_KEY } from './first-draws';
import { localLightVariant } from './local-lights';
import { textureByteSize } from './resource-bytes';

describe('what a live frame draws for the first time', () => {
  let s: Awaited<ReturnType<typeof firstDrawStage>>;
  let asked: { object: THREE.Object3D; done: (tried: boolean) => void }[];
  let now: number;
  beforeEach(async () => {
    s = await firstDrawStage();
    asked = [];
    now = 1000;
    attachFirstDraws(s.scene, new FirstDraws((object, done) => void asked.push({ object, done }), () => now));
  });

  it('leaves out each group of an object with several materials until that group\'s program is there', () => {
    const [a, b] = [new THREE.MeshBasicMaterial(), new THREE.MeshNormalMaterial()];
    const m = s.mesh();
    m.material = [a, b];
    const group = (material: THREE.Material, live: boolean) => s.drawAs(m, material, live);
    expect(group(a, true)).toEqual({ drawn: [], builds: 0 });
    // Built in the background (no live frame), and handed back.
    expect(group(a, false).builds).toBe(1);
    asked[0]!.done(true);
    expect(group(a, true)).toEqual({ drawn: [m], builds: 0 });
    expect(group(b, true)).toEqual({ drawn: [], builds: 0 });
    group(b, false);
    asked[1]!.done(true);
    expect(group(b, true)).toEqual({ drawn: [m], builds: 0 });
  });

  it('is left out until its program is built, and the frame builds none', () => {
    const m = s.mesh();
    for (let i = 0; i < 3; i += 1) expect(s.draw(m)).toEqual({ drawn: [], builds: 0 });
    expect(asked.map((a) => a.object)).toEqual([m]);
    // The background build is no live frame.
    expect(s.draw(m, false)).toEqual({ drawn: [m], builds: 1 });
    asked[0]!.done(true);
    expect(s.draw(m)).toEqual({ drawn: [m], builds: 0 });
    expect(asked).toHaveLength(1);
  });

  it('is drawn once its own program is there, whatever is still being built with it', () => {
    const [a, b] = [s.mesh(), s.mesh(new THREE.MeshNormalMaterial())];
    const frame = (): THREE.Object3D[] => [a, b].flatMap((m) => s.draw(m).drawn);
    expect(frame()).toEqual([]);
    expect(asked.map((x) => x.object)).toEqual([a, b]);
    // One build takes both: neither is told of before both are through.
    s.precompile(a);
    expect(frame()).toEqual([a]);
    s.precompile(b);
    expect(frame()).toEqual([a, b]);
    for (const x of asked) x.done(true);
    expect(frame()).toEqual([a, b]);
    expect(asked).toHaveLength(2);
  });

  it('has its program hurried once it has been missing for a moment, in every frame that lacks it', () => {
    const hurry = vi.spyOn(buildPacerOf(s.renderer), 'hurry');
    const m = s.mesh();
    s.draw(m);
    now += MISSED_MS - 1;
    s.draw(m);
    expect(hurry).not.toHaveBeenCalled();
    now += 1;
    s.draw(m);
    s.draw(m);
    expect(hurry).toHaveBeenCalledTimes(2);
    s.draw(m, false);
    asked[0]!.done(true);
    s.draw(m);
    expect(hurry).toHaveBeenCalledTimes(2);
  });

  it('is drawn at once when another draw has the program already', () => {
    const a = s.mesh();
    s.draw(a, false);
    const b = s.mesh(a.material as THREE.Material);
    expect(s.draw(b)).toEqual({ drawn: [b], builds: 0 });
    expect(asked).toEqual([]);
  });

  it('waits for both of a glass pane\'s programs (its back faces\' and its front ones\'), its side left as it was', () => {
    const glass = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide });
    glass.forceSinglePass = false;
    const m = s.mesh(glass);
    expect(s.draw(m)).toEqual({ drawn: [], builds: 0 });
    expect(glass.side).toBe(THREE.DoubleSide);
    s.draw(m, false);
    asked[0]!.done(true);
    expect(s.draw(m).drawn).toEqual([m, m]);
    expect(asked).toHaveLength(1);
  });

  it('has what it stands for drawn in its place, but for those that have no program either', () => {
    const [a, b] = [s.mesh(), s.mesh(new THREE.MeshNormalMaterial())];
    s.draw(a, false);
    const batch = s.mesh(new THREE.MeshLambertMaterial());
    batch.userData[STAND_INS_KEY] = () => [a, b];
    expect(s.draw(batch)).toEqual({ drawn: [a], builds: 0 });
    expect(asked.map((x) => x.object)).toEqual([batch]);
    s.draw(batch, false);
    asked[0]!.done(true);
    expect(s.draw(batch)).toEqual({ drawn: [batch], builds: 0 });
  });

  it('waits too when it is never in the scene but names what it stands for (a merged draw), unlike the background', () => {
    const member = s.mesh();
    s.draw(member, false);
    const merged = s.mesh(new THREE.MeshLambertMaterial());
    merged.removeFromParent();
    merged.userData[STAND_INS_KEY] = () => [member];
    expect(s.draw(merged)).toEqual({ drawn: [member], builds: 0 });
    expect(awaitedWarmDraw('first-draw', merged, () => undefined).alive()).toBe(true);
    const background = s.mesh(new THREE.MeshNormalMaterial());
    background.removeFromParent();
    expect(s.draw(background)).toEqual({ drawn: [background], builds: 1 });
  });

  it('of the background waits as well where the scene names what is drawn in its place', () => {
    const dome = s.mesh();
    s.draw(dome, false);
    dome.removeFromParent();
    const background = s.mesh(new THREE.MeshNormalMaterial());
    background.removeFromParent();
    s.scene.userData[STAND_INS_KEY] = () => [dome];
    expect(s.draw(background)).toEqual({ drawn: [dome], builds: 0 });
    // A draw in the scene has nothing to do with it.
    const other = s.mesh(new THREE.MeshLambertMaterial());
    expect(s.draw(other)).toEqual({ drawn: [], builds: 0 });
    expect(asked.map((x) => x.object)).toEqual([background, other]);
    s.draw(background, false);
    asked[0]!.done(true);
    expect(s.draw(background)).toEqual({ drawn: [background], builds: 0 });
  });

  it.each([
    ['never leaves out what was on the screen: given another material it keeps the one it had until that has a program', false],
    ['nor where a mark on its geometry that keys its programs comes with it', true],
  ])('%s', (_name, marked) => {
    const m = s.mesh();
    s.draw(m, false);
    expect(s.draw(m).drawn).toEqual([m]);
    m.material = new THREE.MeshNormalMaterial();
    if (marked) m.geometry.setAttribute('mark', m.geometry.getAttribute('position'));
    for (let i = 0; i < 3; i += 1) expect(s.draw(m)).toEqual({ drawn: [m], builds: 0 });
    expect(asked.map((a) => a.object)).toEqual([m]);
    expect(s.draw(m, false).builds).toBe(1);
    asked[0]!.done(true);
    expect(s.draw(m)).toEqual({ drawn: [m], builds: 0 });
  });

  it('asks for a program again when the draw that asked for it went before it was built', () => {
    const [a, b] = [s.mesh(), s.mesh()];
    b.material = a.material;
    s.draw(a);
    s.draw(b);
    expect(asked.map((x) => x.object)).toEqual([a]);
    asked[0]!.done(false);
    expect(s.draw(b)).toEqual({ drawn: [], builds: 0 });
    expect(asked.map((x) => x.object)).toEqual([a, b]);
  });

  it('is asked for again when the program built was another\'s, and built by the draw when that goes on', () => {
    const m = s.mesh();
    for (let n = 1; n <= 3; n += 1) {
      expect(s.draw(m)).toEqual({ drawn: [], builds: 0 });
      expect(asked.length).toBe(n);
      asked[n - 1]!.done(true);
    }
    expect(s.draw(m)).toEqual({ drawn: [m], builds: 1 });
    expect(asked.length).toBe(3);
  });

  it('waits again when its own material was given other nodes and says so (an effect whose texture came)', () => {
    const m = s.mesh();
    s.draw(m, false);
    expect(s.draw(m).drawn).toEqual([m]);
    (m.material as THREE.MeshBasicMaterial).map = new THREE.Texture();
    m.material = Object.assign(m.material, { needsUpdate: true });
    drawnAnew(m);
    expect(s.draw(m)).toEqual({ drawn: [], builds: 0 });
    expect(s.draw(m, false).builds).toBe(1);
    asked[0]!.done(true);
    expect(s.draw(m)).toEqual({ drawn: [m], builds: 0 });
  });

  it('builds one at a time of what ran out of time together', () => {
    const all = [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial({ alphaTest: 0.5 }), new THREE.MeshNormalMaterial(), new THREE.MeshLambertMaterial(), new THREE.MeshBasicMaterial({ map: new THREE.Texture() })].map((m) => s.mesh(m));
    const frame = (): number => all.reduce((n, m) => n + s.draw(m).builds, 0);
    expect(frame()).toBe(0);
    now += FIRST_DRAW_WAIT_MS;
    const built: number[] = [];
    for (let i = 0; i < 100 && built.reduce((a, b) => a + b, 0) < all.length; i += 1, now += 16) built.push(frame());
    expect(Math.max(...built)).toBe(1);
    expect(built.reduce((a, b) => a + b, 0)).toBe(all.length);
  });

  describe('with a program that is there and a pipeline the device still makes', () => {
    /** A material another draw brought the program of, before the device turned slow. */
    const known = (material: THREE.Material): THREE.Material => {
      s.draw(s.mesh(material), false);
      return material;
    };

    it('keeps the look it had until the new one can be drawn, however long that takes', () => {
      const m = s.mesh();
      const had = m.material as THREE.Material;
      s.draw(m, false);
      s.draw(m);
      const next = known(new THREE.MeshNormalMaterial());
      const device = s.slowDevice();
      m.material = next;
      for (let i = 0; i < 3; i += 1) {
        expect([s.draw(m), s.worn()]).toEqual([{ drawn: [m], builds: 0 }, [had]]);
        now += FIRST_DRAW_WAIT_MS;
      }
      device.makes();
      expect([s.draw(m), s.worn()]).toEqual([{ drawn: [m], builds: 0 }, [next]]);
      expect(asked).toEqual([]);
    });

    it('shows as soon as that is made, though the build it was asked for in is not through', () => {
      const m = s.mesh(new THREE.MeshNormalMaterial());
      expect(s.draw(m).drawn).toEqual([]);
      known(m.material as THREE.Material);
      const device = s.slowDevice();
      expect(s.draw(m)).toEqual({ drawn: [], builds: 0 });
      device.makes();
      expect(s.draw(m)).toEqual({ drawn: [m], builds: 0 });
      expect(asked).toHaveLength(1);
    });

    it('was not drawn where it had none: what it stands for is, in its place', () => {
      const member = s.mesh();
      s.draw(member, false);
      s.draw(member);
      const batch = s.mesh(known(new THREE.MeshLambertMaterial()));
      batch.userData[STAND_INS_KEY] = () => [member];
      const device = s.slowDevice();
      const told = (): boolean[] => [drawnBefore(s.scene, batch), mayBeLeftOut(s.scene, batch)];
      for (let i = 0; i < 3; i += 1) {
        expect(s.draw(batch)).toEqual({ drawn: [member], builds: 0 });
        expect(told()).toEqual([false, true]);
      }
      device.makes();
      expect(s.draw(batch)).toEqual({ drawn: [batch], builds: 0 });
      expect(told()).toEqual([true, false]);
    });

    it('is told a group at a time where the object has several materials', () => {
      const [a, b] = [known(new THREE.MeshLambertMaterial()), known(new THREE.MeshPhongMaterial())];
      const m = s.mesh();
      m.material = [a, b];
      expect(s.drawAs(m, a, true).drawn).toEqual([m]);
      const device = s.slowDevice();
      expect(s.drawAs(m, b, true).drawn).toEqual([]);
      expect(drawnBefore(s.scene, m)).toBe(true);
      expect(s.drawAs(m, a, true).drawn).toEqual([m]);
      device.makes();
      expect(s.drawAs(m, b, true).drawn).toEqual([m]);
    });
  });

  it('is drawn anyway once the wait is over, and in any picture that is not a live frame', () => {
    const m = s.mesh();
    expect(s.draw(m).drawn).toEqual([]);
    now += FIRST_DRAW_WAIT_MS;
    expect(s.draw(m)).toEqual({ drawn: [m], builds: 1 });
    const captured = s.mesh(new THREE.MeshNormalMaterial());
    expect(s.draw(captured, false).drawn).toEqual([captured]);
  });

  describe('wearing another variant of its material for a frame (the one that writes its colours for the light)', () => {
    const lit = (): THREE.Material => new THREE.MeshLambertMaterial();
    let heard: THREE.Material[];
    beforeEach(() => {
      heard = [];
      attachFirstDraws(s.scene, new FirstDraws((object, done) => void asked.push({ object, done }), () => now, null, (m) => void heard.push(m)));
    });
    /** Drawn once in a live frame, its program built before. */
    const shown = (m: THREE.Mesh, material = m.material as THREE.Material): void => {
      s.drawAs(m, material, false);
      expect(s.drawAs(m, material, true).drawn).toEqual([m]);
    };

    it('keeps the one it had until the other is built, by a precompile that finds it wearing its own again', () => {
      const m = s.mesh(lit());
      const own = m.material as THREE.Material;
      const other = localLightVariant(own, 'none');
      shown(m);
      expect(s.drawAs(m, other, true)).toEqual({ drawn: [m], builds: 0 });
      expect([asked.length, heard]).toEqual([1, [other]]);
      // It wears the other for one frame only: asked for then, the program is built of it all the same.
      expect(s.drawAs(m, own, true)).toEqual({ drawn: [m], builds: 0 });
      expect(s.precompile(m)).toEqual({ drawn: [m, m], builds: 1 });
      asked[0]!.done(true);
      expect(s.drawAs(m, other, true)).toEqual({ drawn: [m], builds: 0 });
      expect([asked.length, heard.length]).toEqual([1, 1]);
      // Nothing waits any more: a precompile takes it as it is.
      expect(s.precompile(m)).toEqual({ drawn: [m], builds: 0 });
    });

    it('of an object with several materials: each group keeps its own, and only its own variants are built with it', () => {
      const [a, b] = [lit(), new THREE.MeshPhongMaterial()];
      const m = s.mesh();
      m.material = [a, b];
      shown(m, a);
      const [otherA, otherB] = [localLightVariant(a, 'none'), localLightVariant(b, 'none')];
      expect(s.drawAs(m, otherA, true)).toEqual({ drawn: [m], builds: 0 });
      // Its second group was never on the screen: what the first one shows is no picture of it.
      expect(s.drawAs(m, otherB, true)).toEqual({ drawn: [], builds: 0 });
      expect(heard).toEqual([otherA]);
      expect(s.precompile(m, a)).toEqual({ drawn: [m, m], builds: 1 });
      expect(s.precompile(m, b)).toEqual({ drawn: [m, m], builds: 2 });
      for (const x of asked) x.done(true);
      for (const v of [otherA, otherB, b]) expect(s.drawAs(m, v, true)).toEqual({ drawn: [m], builds: 0 });
    });

    it('stands in for another draw with whichever variant of its material is there, and with no other material', () => {
      const member = s.mesh(lit());
      const own = member.material as THREE.Material;
      const other = localLightVariant(own, 'none');
      shown(member, other);
      const batch = s.mesh(new THREE.MeshPhongMaterial());
      batch.userData[STAND_INS_KEY] = () => [member];
      // Its own variant of now has no program: the one it was last drawn with has.
      expect(s.draw(batch)).toEqual({ drawn: [member], builds: 0 });
      member.material = new THREE.MeshNormalMaterial();
      expect(s.draw(batch)).toEqual({ drawn: [], builds: 0 });
    });

    it('keeps the one it had while the device still makes the other\'s pipeline, standing in for another draw too', () => {
      const [m, twin] = [s.mesh(lit()), s.mesh()];
      const own = m.material as THREE.Material;
      const other = localLightVariant(own, 'none');
      twin.material = own;
      s.drawAs(twin, other, false);
      shown(m);
      const batch = s.mesh(new THREE.MeshPhongMaterial());
      batch.userData[STAND_INS_KEY] = () => [m];
      const device = s.slowDevice();
      for (let i = 0; i < 3; i += 1) {
        expect([s.drawAs(m, other, true), s.worn()]).toEqual([{ drawn: [m], builds: 0 }, [own]]);
        m.material = other;
        expect([s.draw(batch).drawn, s.worn()]).toEqual([[m], [own]]);
        m.material = own;
      }
      expect([...new Set(heard)]).toEqual([other]);
      device.makes();
      expect([s.drawAs(m, other, true).drawn, s.worn()]).toEqual([[m], [other]]);
    });

    it('is told apart from what no frame drew yet', () => {
      const m = s.mesh(lit());
      const told = (scene = s.scene): boolean[] => [drawnBefore(scene, m), mayBeLeftOut(scene, m)];
      expect(told()).toEqual([false, true]);
      s.draw(m);
      s.draw(m, false);
      expect(told()).toEqual([false, true]);
      asked[0]!.done(true);
      s.draw(m);
      expect(told()).toEqual([true, false]);
      drawnAnew(m);
      expect(told()).toEqual([false, true]);
      // Where nothing waits for its program, nothing is left out either.
      expect(told(new THREE.Scene())).toEqual([true, false]);
    });
  });
});

describe('the textures of what a live frame draws for the first time', () => {
  const FRAME_MS = 1000 / 60;
  const MIB = 1024 * 1024;
  let s: Awaited<ReturnType<typeof firstDrawStage>>;
  let at: number;
  beforeEach(async () => {
    s = await firstDrawStage();
    at = 1000;
    attachFirstDraws(s.scene, new FirstDraws(() => undefined));
    vi.stubGlobal('document', { timeline: { get currentTime() { return at; } } });
    // (Nor does what a frame sends take any of the next one's time.)
    vi.spyOn(performance, 'now').mockImplementation(() => at);
    frameArbiter.setInterval(FRAME_MS);
    // A game whose frames are shown.
    frame([], new Map());
  });
  afterEach(() => {
    frameArbiter.held();
    frameArbiter.setInterval(null);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A texture `side` texels a side, sent as four bytes a texel. */
  const picture = (side: number): THREE.Texture => {
    const t = new THREE.DataTexture(null, side, side);
    t.needsUpdate = true;
    return t;
  };
  const wearing = (...sides: number[]): THREE.Mesh => {
    const [map, alphaMap] = sides.map(picture);
    return s.mesh(new THREE.MeshBasicMaterial({ map: map!, ...(alphaMap !== undefined ? { alphaMap } : {}) }));
  };
  /** Have the program of what is drawn as `like` is there already. */
  const built = (like: THREE.Mesh): void => void s.precompile(like);
  /** One frame that draws `meshes`: those it drew, and the MiB it sent. */
  const frame = (meshes: readonly THREE.Mesh[], worn: ReadonlyMap<THREE.Mesh, THREE.Material>, shown = true): { drawn: THREE.Object3D[]; mib: number } => {
    at += FRAME_MS;
    const from = s.sent.length;
    frameArbiter.beginFrame(at);
    const drawn = meshes.flatMap((m) => s.drawAs(m, worn.get(m) ?? (m.material as THREE.Material), true).drawn);
    if (shown) frameArbiter.shown(at + 1);
    else frameArbiter.held();
    frameArbiter.endFrame();
    return { drawn, mib: s.sent.slice(from).reduce((n, t) => n + textureByteSize(t), 0) / MIB };
  };
  const NONE: ReadonlyMap<THREE.Mesh, THREE.Material> = new Map();

  it('are sent a few a frame, each once, and what waits for them is drawn when it has all of its own', () => {
    // A MiB each, two to a mesh; one more like them was there before.
    const street = Array.from({ length: 9 }, () => wearing(512, 512));
    built(wearing(512, 512));
    s.sent.length = 0;
    const seen = new Set<THREE.Object3D>();
    let frames = 0;
    for (; seen.size < street.length; frames += 1) {
      expect(frames).toBeLessThan(20);
      const { drawn, mib } = frame(street, NONE);
      expect(mib).toBeLessThanOrEqual(5);
      // Nothing that was on the screen goes again.
      for (const m of seen) expect(drawn).toContain(m);
      for (const m of drawn) seen.add(m);
    }
    expect(frames).toBeGreaterThan(3);
    expect(s.sent).toHaveLength(18);
    expect(new Set(s.sent).size).toBe(18);
    expect(frame(street, NONE)).toEqual({ drawn: street, mib: 0 });
  });

  it('go alone, one a frame, where each is more than a frame has room for', () => {
    const street = [wearing(512), ...Array.from({ length: 4 }, () => wearing(2048))];
    built(wearing(2048));
    expect(frame(street, NONE)).toEqual({ drawn: street.slice(0, 1), mib: 1 });
    for (let i = 2; i <= street.length; i += 1) expect(frame(street, NONE)).toEqual({ drawn: street.slice(0, i), mib: 16 });
  });

  it('take no room where nothing of theirs is sent: a streamed one that joins others is filled on the GPU', () => {
    const joining = Array.from({ length: 4 }, () => wearing(2048));
    for (const m of joining) (m.material as THREE.MeshBasicMaterial).map!.source.dataReady = false;
    const street = [...joining, wearing(512)];
    built(wearing(2048));
    expect(frame(street, NONE).drawn).toEqual(street);
  });

  it('all go in the frame that first draws them where no game\'s frames are shown', () => {
    frame([], NONE, false);
    const boards = Array.from({ length: 4 }, () => wearing(2048));
    built(wearing(2048));
    expect(frame(boards, NONE, false)).toEqual({ drawn: boards, mib: 64 });
  });

  it('of another material: what was on the screen keeps the one it had until they are there', () => {
    const [m, other] = [wearing(512), wearing(2048, 2048)];
    built(wearing(512));
    built(wearing(2048, 2048));
    expect(frame([m], NONE).drawn).toEqual([m]);
    const was = m.material as THREE.MeshBasicMaterial;
    const next = other.material as THREE.MeshBasicMaterial;
    s.sent.length = 0;
    const worn = new Map([[m, next]]);
    expect(frame([m], worn)).toEqual({ drawn: [m], mib: 16 });
    expect(s.sent).toEqual([next.map]);
    expect(was.map).not.toBeNull();
    expect(frame([m], worn)).toEqual({ drawn: [m], mib: 16 });
    expect(s.sent).toEqual([next.map, next.alphaMap]);
  });
});
