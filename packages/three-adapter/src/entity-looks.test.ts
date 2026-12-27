/**
 * The looks scripts put on objects, over materials that change under them: a texture that arrives after the look was
 * put on (a game that starts at night with its windows lit) and a material swapped while the object glows.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { EntityLooks, type EntityLook } from './entity-looks';
import { createMaterialLibrary, type MaterialDefLike } from './material-library';

const house: MaterialDefLike = { materialId: 'house', name: 'House', shader: 'standard', params: {}, textures: { map: 'bricks' } };
const plain: MaterialDefLike = { materialId: 'plain', name: 'Plain', shader: 'standard', params: { color: '#808080' }, textures: {} };
const GLOW: EntityLook = { emissive: '#ffcc88', emissiveIntensity: 2 };
const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0));
};

/** Two objects wearing the project's house material, whose picture is on its way until `arrive`. */
function street() {
  let arrive = (_t: THREE.Texture): void => undefined;
  const bricks = new Promise<THREE.Texture>((r) => (arrive = r));
  let changes = 0;
  const library = createMaterialLibrary({ loadTexture: () => bricks, onChange: () => void (changes += 1) });
  library.setMaterials([house, plain]);
  const file = new THREE.MeshStandardMaterial({ name: 'wall' });
  const objects = new Map(['a', 'b'].map((id) => [id, new THREE.Mesh(new THREE.BoxGeometry(), file)]));
  for (const o of objects.values()) library.apply(o, { '*': 'house' });
  const regrouped: string[] = [];
  const looks = new EntityLooks({ node: (id) => objects.get(id), regroup: (id) => void regrouped.push(id), materialChanges: () => changes });
  return {
    library, looks, regrouped,
    worn: (id: string) => objects.get(id)!.material as THREE.MeshStandardMaterial,
    swap: (id: string, material: string) => {
      library.apply(objects.get(id)!, { '*': material });
      changes += 1;
    },
    arrive: async () => {
      arrive(new THREE.Texture());
      await settle();
    },
  };
}

describe('looks over materials that change', () => {
  it('a texture that arrives after the look was put on is drawn, and the glow stays the object\'s own', async () => {
    const s = street();
    s.looks.sync(new Map([['a', GLOW]]));
    expect(s.worn('a')).not.toBe(s.worn('b'));
    expect(s.worn('a').map).toBeNull();
    await s.arrive();
    s.regrouped.length = 0;
    s.looks.sync(new Map([['a', GLOW]]));
    expect(s.worn('b').map).not.toBeNull();
    expect(s.worn('a').map).toBe(s.worn('b').map);
    expect(s.worn('a').emissive.getHexString()).toBe('ffcc88');
    expect(s.worn('a').emissiveIntensity).toBe(2);
    expect(s.worn('b').emissive.getHex()).toBe(0);
    expect(s.regrouped).toEqual(['a']);
    // Nothing moved since: nothing is put on again.
    s.looks.sync(new Map([['a', GLOW]]));
    expect(s.regrouped).toEqual(['a']);
    // Its own look back is the material's, not the glow's.
    s.looks.sync(new Map());
    expect(s.worn('a').emissive.getHex()).toBe(0);
    expect(s.worn('a').map).toBe(s.worn('b').map);
  });

  it('a look that went before the texture arrived leaves the object with the shared material', async () => {
    const s = street();
    s.looks.sync(new Map([['a', GLOW]]));
    s.looks.sync(new Map());
    expect(s.worn('a')).not.toBe(s.worn('b'));
    await s.arrive();
    s.looks.sync(new Map());
    expect(s.worn('a')).toBe(s.worn('b'));
    expect(s.worn('a').map).not.toBeNull();
    // A look that comes back goes on a copy again.
    s.looks.sync(new Map([['a', GLOW]]));
    expect(s.worn('a')).not.toBe(s.worn('b'));
    expect(s.worn('b').emissive.getHex()).toBe(0);
  });

  it('an object given another material while it glows glows on, and the others that wear it do not', () => {
    const s = street();
    s.looks.sync(new Map([['a', GLOW]]));
    s.swap('a', 'plain');
    s.swap('b', 'plain');
    s.looks.sync(new Map([['a', GLOW]]));
    expect(s.worn('a').color.getHexString()).toBe('808080');
    expect(s.worn('a').emissive.getHexString()).toBe('ffcc88');
    expect(s.worn('b').emissive.getHex()).toBe(0);
    s.looks.sync(new Map([['a', { ...GLOW, emissiveIntensity: 5 }]]));
    expect(s.worn('a').emissiveIntensity).toBe(5);
    expect(s.worn('b').emissiveIntensity).toBe(1);
  });
});
