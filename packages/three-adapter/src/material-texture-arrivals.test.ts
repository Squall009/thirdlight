import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { textureDresser } from './material-texture-arrivals';

const m = new THREE.MeshStandardMaterial();

describe('textures handed to the materials that draw with them', () => {
  it('puts one that is decoded already on the material at once, and nothing runs after it', () => {
    const t = new THREE.Texture();
    const said: string[] = [];
    const dress = textureDresser({ now: () => t, coming: () => Promise.reject(new Error('asked for again')), gone: () => false });
    dress(
      m,
      'a',
      (got) => said.push(got === t ? 'put' : 'another'),
      () => said.push('late'),
    );
    expect(said).toEqual(['put']);
  });

  it('puts one that comes later on it then, and says that it came late', async () => {
    const t = new THREE.Texture();
    const said: string[] = [];
    let arrive!: (t: THREE.Texture | null) => void;
    const dress = textureDresser({ now: () => undefined, coming: () => new Promise((r) => (arrive = r)), gone: () => false });
    dress(
      m,
      'a',
      (got) => said.push(got === t ? 'put' : 'another'),
      () => said.push('late'),
    );
    expect(said).toEqual([]);
    arrive(t);
    await Promise.resolve();
    expect(said).toEqual(['put', 'late']);
  });

  it('leaves a material alone that is gone by then, and one whose texture cannot be made', async () => {
    const said: string[] = [];
    let gone = false;
    const answers = [Promise.resolve<THREE.Texture | null>(new THREE.Texture()), Promise.resolve<THREE.Texture | null>(null)];
    const dress = textureDresser({ now: () => undefined, coming: () => answers.shift()!, gone: () => gone });
    gone = true;
    dress(
      m,
      'a',
      () => said.push('put'),
      () => said.push('late'),
    );
    await Promise.resolve();
    gone = false;
    dress(
      m,
      'a',
      () => said.push('put'),
      () => said.push('late'),
    );
    await Promise.resolve();
    expect(said).toEqual([]);
  });
});
