import { describe, expect, it, vi } from 'vitest';
import type * as THREE from 'three';
import type { SceneAdapter } from '@thirdlight/three-adapter';

import type { ProjectedEntity } from '../session/projection';
import { EntityOverlays } from './entity-overlays';

vi.mock('./icons', async (load) => {
  const { Sprite } = await import('three');
  // The artwork is fetched and drawn by the browser.
  return { ...(await load<typeof import('./icons')>()), makeIconSprite: () => new Sprite(), setSpriteSelected: () => undefined };
});

const entity = (id: string, components: Record<string, unknown>, more: Partial<ProjectedEntity> = {}): ProjectedEntity => ({ id, name: id, kind: 'group', components, ...more }) as ProjectedEntity;

describe('the icon of an object in the Scene view', () => {
  it('is left out for one that shows a sprite, and comes back when its sheet is taken away', () => {
    const groups = new Map<string, THREE.Object3D>();
    const adapter = { attachOverlay: (id: string, o: THREE.Object3D) => groups.set(id, o), detachOverlay: (id: string) => groups.delete(id) } as unknown as SceneAdapter;
    const overlays = new EntityOverlays({ adapter: () => adapter, requestRender: () => undefined });
    const icons = (id: string): number => groups.get(id)?.children.filter((o) => (o as THREE.Sprite).isSprite).length ?? 0;

    overlays.sync(entity('empty', {}));
    overlays.sync(entity('figure', { sprite: { sheet: 'hero' } }));
    overlays.sync(entity('chooses', { sprite: { sheet: '' } }));
    overlays.sync(entity('lamp', { sprite: { sheet: 'hero' } }, { light: { type: 'point', color: '#ffffff', intensity: 1, range: 4 } as ProjectedEntity['light'] }));
    expect(['empty', 'figure', 'chooses', 'lamp'].map(icons)).toEqual([1, 0, 1, 1]);

    overlays.sync(entity('figure', {}));
    expect(icons('figure')).toBe(1);
  });
});
