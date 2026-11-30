/**
 * Block layers, generated architecture and level kits are retired: the
 * editor's menu table (the GameObject menu, its descriptor create entries,
 * the Component menu, every other menu) and the Inspector's "+ Add component"
 * list, built from the real descriptor registry, offer no block layer, block
 * footprint or other block item, and no room, building, architecture or kit
 * entry. A retired object a project still holds is reported by the Problems
 * panel, not offered here.
 */
import { describe, expect, it } from 'vitest';

import { DESCRIPTORS } from '@thirdlight/project-model';
import { addEntries, createEntries } from '@thirdlight/editor/descriptor-fields';

import { editorMenus, type EditorMenuInput } from '../../../packages/editor/src/ui/shell/menus';
import type { MenuEntry } from '../../../packages/editor/src/ui/MenuBar';

const BLOCK = /block|cell field|stamp|footprint/i;
/** Generated architecture's and level kits' entries (rooms and buildings were its tools). */
const ARCHITECTURE = /\brooms?\b|\bbuildings?\b|architecture|\bkits?\b/i;

/** Every label of a menu's entries, submenus included. */
function labels(entries: readonly MenuEntry[]): string[] {
  return entries.flatMap((e) => (e === 'separator' ? [] : [e.label, ...labels(e.items ?? [])]));
}

const noop = (): void => undefined;
/** The menu input with a real registry and an empty scene; every callback does nothing. */
function input(): EditorMenuInput {
  const anything = new Proxy({}, { get: () => noop });
  return new Proxy(
    {
      registry: DESCRIPTORS,
      settings: {},
      sceneHeaders: [{ sceneId: 'scene-main', name: 'Main', active: true }],
      closedScenes: [],
      entities: [],
      selected: null,
      selectedId: null,
      selectedComponents: new Set<string>(),
      ui: { canUndo: false, canRedo: false },
      snapping: true,
      snapSettings: { translateM: 1, rotateDeg: 15, scale: 0.1 },
      gizmos: { icons: true, lights: true, colliders: true, gameplay: true, grid: true },
      effectPreview: false,
      occlusionView: {},
      sceneLighting: {},
      worldMap: { state: {}, toggle: noop },
      voxelViews: anything,
      workspace: { view: 'scene', docs: [] },
      scene: anything,
      entity: anything,
      dialogs: anything,
    } as Record<string, unknown>,
    { get: (t, k) => (k in t ? t[k as string] : noop) },
  ) as unknown as EditorMenuInput;
}

describe('no block layer is offered', () => {
  it('the registry has no block layer component to add or create', () => {
    const names = DESCRIPTORS.components.map((c) => c.name);
    expect(names).not.toContain('blockLayer');
    expect(names).not.toContain('blockFootprint');
    // The Inspector's "+ Add component" list, on an object with nothing but a transform.
    const add = addEntries(DESCRIPTORS, new Set(['transform']));
    expect(add.length).toBeGreaterThan(10);
    expect(add.filter((e) => e.component === 'blockLayer' || e.component === 'blockFootprint' || BLOCK.test(e.label))).toEqual([]);
    expect(createEntries(DESCRIPTORS).filter((e) => BLOCK.test(e.label))).toEqual([]);
  });

  it('the menu bar (GameObject and Component menus) has no block entry', () => {
    const menus = editorMenus(input());
    const go = menus.find((m) => m.label === 'GameObject');
    const comp = menus.find((m) => m.label === 'Component');
    expect(go).toBeDefined();
    expect(comp).toBeDefined();
    const goLabels = labels(go!.items);
    // The table is the real one: its level entries that stay are there; heightfield terrain is retired too.
    expect(goLabels).toContain('Structure');
    expect(goLabels).not.toContain('Terrain');
    expect(goLabels.filter((l) => BLOCK.test(l))).toEqual([]);
    const compLabels = labels(comp!.items);
    expect(compLabels.length).toBeGreaterThan(10);
    expect(compLabels.filter((l) => BLOCK.test(l))).toEqual([]);
  });

  it('no menu and no add-component entry offers a room, a building, architecture or a kit', () => {
    const all = editorMenus(input()).flatMap((m) => [m.label, ...labels(m.items)]);
    expect(all.length).toBeGreaterThan(30);
    expect(all.filter((l) => ARCHITECTURE.test(l))).toEqual([]);
    const add = addEntries(DESCRIPTORS, new Set(['transform']));
    expect(add.filter((e) => e.component === 'architecture' || ARCHITECTURE.test(e.label))).toEqual([]);
    expect(createEntries(DESCRIPTORS).filter((e) => ARCHITECTURE.test(e.label))).toEqual([]);
    expect(DESCRIPTORS.components.map((c) => c.name)).not.toContain('architecture');
  });
});
