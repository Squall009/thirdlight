import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';

import { rendererWithoutCard } from './cardless-renderer-fixture';
import { installValuesOnKeys, ValuesOnKeys } from './values-on-keys';

/** Of every kind three asks about, and of those a property may not hold. */
function everyKind(): object[] {
  const geometry = new THREE.BoxGeometry();
  const [target, other] = [{ target: true }, { other: true }];
  return [
    {}, [], [{}, {}], new Map(), () => undefined, new Float32Array(4), new Float32Array(4).buffer,
    geometry, geometry.getAttribute('position'), Object.create(geometry) as object, Object.create(geometry) as object,
    new THREE.Texture(), new THREE.StorageBufferAttribute(new Float32Array(4), 4),
    Object.freeze({ frozen: true }), Object.preventExtensions([1]),
    target, new Proxy(target, {}), new Proxy(other, {}), other,
  ];
}

describe('a WeakMap with its values on the keys', () => {
  it('answers as a WeakMap does, for every kind of object in any order', () => {
    const [before, objects] = [new WeakMap<object, number>(), everyKind()];
    // (Some are known before.)
    for (const o of objects.slice(0, 3)) before.set(o, -1);
    const was = new WeakMap<object, number>(objects.slice(0, 3).map((o) => [o, -1]));
    const ours = new ValuesOnKeys<number>(before);
    let seed = 7;
    const random = (n: number): number => (seed = (seed * 16807) % 2147483647) % n;
    for (let i = 0; i < 6000; i += 1) {
      const o = objects[random(objects.length)]!;
      const what = random(6);
      if (what === 0) expect(ours.delete(o)).toBe(was.delete(o));
      else if (what === 1) {
        expect(ours.set(o, i)).toBe(ours);
        was.set(o, i);
      } else {
        expect(ours.has(o)).toBe(was.has(o));
        expect(ours.get(o)).toBe(was.get(o));
      }
    }
  });

  it('has nothing for no object, and refuses to keep something for one', () => {
    const ours = new ValuesOnKeys<number>();
    for (const none of [null, undefined, 3, 'three'] as unknown as object[]) {
      expect(ours.get(none)).toBeUndefined();
      expect(ours.has(none)).toBe(false);
      expect(ours.delete(none)).toBe(false);
      expect(() => ours.set(none, 1)).toThrow(TypeError);
    }
  });

  it('uses the WeakMap only for what takes no property, or has it for another', () => {
    const rest = new WeakMap<object, number>();
    const ours = new ValuesOnKeys<number>(rest);
    const objects = everyKind();
    objects.forEach((o, i) => ours.set(o, i));
    expect(objects.map((o) => ours.get(o))).toEqual(objects.map((_, i) => i));
    expect(objects.filter((o) => rest.has(o))).toEqual(objects.filter((o, i) => !Object.isExtensible(o) || i === 16 || i === 18));
  });

  it('leaves no trace in a copy of a key, nor among its names', () => {
    const o = { a: 1 };
    new ValuesOnKeys<number>().set(o, 1);
    expect(Reflect.ownKeys({ ...o })).toEqual(['a']);
    expect(Reflect.ownKeys(Object.assign({}, o))).toEqual(['a']);
    expect(Object.keys(o)).toEqual(['a']);
  });

  it('knows nothing of another one\'s', () => {
    const [a, b, o] = [new ValuesOnKeys<string>(), new ValuesOnKeys<string>(), {}];
    a.set(o, 'a');
    expect(b.has(o)).toBe(false);
    b.set(o, 'b');
    a.delete(o);
    expect([a.get(o), b.get(o)]).toEqual([undefined, 'b']);
  });
});

describe('the tables of a renderer', () => {
  it('are kept on the objects from then on, and it draws as before', async () => {
    const { r, drawn } = await rendererWithoutCard();
    const inner = r as unknown as {
      _attributes: { data: { has(o: object): boolean } };
      _nodes: { nodeFrame: { renderId: number } };
      _renderContexts: { get(t: null): object };
      _currentRenderContext: object;
      lighting: { getNode(s: THREE.Scene): object };
      renderObject(...a: unknown[]): void;
    };
    const [scene, camera, material] = [new THREE.Scene(), new THREE.PerspectiveCamera(), new THREE.MeshBasicMaterial()];
    inner._currentRenderContext = Object.assign(inner._renderContexts.get(null), { width: 64, height: 64, camera });
    const draw = (...meshes: THREE.Mesh[]): THREE.Object3D[] => {
      drawn.length = 0;
      inner._nodes.nodeFrame.renderId += 1;
      for (const m of meshes) inner.renderObject(m, scene, camera, m.geometry, m.material, null, inner.lighting.getNode(scene), null, undefined);
      return drawn.map((d) => d.object);
    };
    const [before, after] = [new THREE.Mesh(new THREE.BoxGeometry(), material), new THREE.Mesh(new THREE.SphereGeometry(), material)];
    const known = (m: THREE.Mesh): boolean => inner._attributes.data.has(m.geometry.getAttribute('position'));

    expect(draw(before)).toEqual([before]);
    const table = inner._attributes.data;
    expect(known(before)).toBe(true);
    expect(installValuesOnKeys(r)).toBe(9);
    expect(inner._attributes.data).not.toBe(table);
    // What it knew it still knows, and what is new does not go into the table.
    expect(known(before)).toBe(true);
    expect(known(after)).toBe(false);
    expect(draw(before, after)).toEqual([before, after]);
    expect(known(after)).toBe(true);
    expect(table.has(after.geometry.getAttribute('position'))).toBe(false);
    // They are no WeakMaps any more.
    expect(installValuesOnKeys(r)).toBe(0);
  });
});
