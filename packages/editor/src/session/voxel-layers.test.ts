/**
 * The Layers panel's model: the rows it offers, the command each control sends (each read by the command's own
 * parser where the format has one), where each tool's stroke lands, a brush stroke made a column stroke, the status
 * line's words for a stroke under a layer that writes over it, and the compile's progress.
 */
import { canonicalEditCommand, canonicalEditLayer, canonicalMaterialGroups, LAYER_HEIGHT_STEPS, VOXEL_ROLE } from '@thirdlight/voxel';
import { describe, expect, it } from 'vitest';

import { voxelStrokeCommand } from './voxel-brush';
import { addLayerArgs, biomeTableArgs, brushLayerTarget, deleteArgs, dropArgs, groupArgs, groupRest, groupsOf, LAYER_BRUSH_START, LAYER_RAISE_STEPS, layerRows, layerStrokeRequest, newMember, overNote, progressLine, renameArgs, stepArgs, switchArgs, targetLine, type StackLayer } from './voxel-layers';

const layer = (id: number, kind: StackLayer['kind'], name: string, on = true): StackLayer => ({ id, kind, name, on, files: [] });
/** A stack as a world is made one, with a height layer (4) and a paint layer (5) added. */
const STACK: StackLayer[] = [layer(0, 'base', 'Base'), layer(6, 'spline', 'Splines'), layer(1, 'sculpt', 'Hand edits'), layer(2, 'paint', 'Hand paint'), layer(4, 'height', 'Hills'), layer(5, 'paint', 'Paths', false), layer(3, 'props', 'Props')];

describe('the rows', () => {
  it('lists the stack top first; the base and the props row stay put, generated layers and the only sculpt layer stay', () => {
    const rows = layerRows(STACK);
    expect(rows.map((r) => r.layer.id)).toEqual([3, 5, 4, 2, 1, 6, 0]);
    const by = new Map(rows.map((r) => [r.layer.id, r]));
    expect([0, 3].map((id) => by.get(id)!.movable)).toEqual([false, false]);
    expect(by.get(6)!.movable).toBe(true);
    expect(rows.filter((r) => r.deletable).map((r) => r.layer.id)).toEqual([5, 4, 2]);
    expect(by.get(0)!.switchable).toBe(false);
    expect(rows.filter((r) => r.masked).map((r) => r.layer.id)).toEqual([5, 4, 2]);
    // With a second sculpt layer either may go.
    expect(layerRows([...STACK.slice(0, -1), layer(7, 'sculpt', 'Caves'), STACK.at(-1)!]).filter((r) => r.layer.kind === 'sculpt' && r.deletable)).toHaveLength(2);
  });
});

describe('each control sends its command', () => {
  it('add (over the selected layer), rename, switch, delete', () => {
    expect(addLayerArgs('w', null, 'paint', null)).toEqual({ world: 'w', kind: 'paint' });
    expect(addLayerArgs('w', STACK, 'height', 1)).toEqual({ world: 'w', kind: 'height', below: 2 });
    // Over the top layer under the props row, or over the props row itself: under the props row.
    expect(addLayerArgs('w', STACK, 'sculpt', 5)).toEqual({ world: 'w', kind: 'sculpt' });
    expect(addLayerArgs('w', STACK, 'sculpt', 3)).toEqual({ world: 'w', kind: 'sculpt' });
    expect(renameArgs('w', STACK[4]!, '  Mountains ')).toEqual({ world: 'w', layer: 4, name: 'Mountains' });
    expect(renameArgs('w', STACK[4]!, 'Hills')).toBeNull();
    expect(renameArgs('w', STACK[4]!, '   ')).toBeNull();
    expect(switchArgs('w', STACK[5]!)).toEqual({ world: 'w', layer: 5, on: true });
    expect(switchArgs('w', STACK[6]!)).toEqual({ world: 'w', layer: 3, on: false });
    expect(deleteArgs('w', STACK[4]!)).toEqual({ world: 'w', layer: 4 });
  });

  it('a drag puts the dragged layer just over the row dropped on; a step passes one layer', () => {
    // Paths (5) dropped on Hand edits (1): over it, so under Hand paint (2).
    expect(dropArgs('w', STACK, 5, 1)).toEqual({ world: 'w', layer: 5, below: 2 });
    // Hand edits dropped on Paths (the top under the props row): no below, the top of what compiles.
    expect(dropArgs('w', STACK, 1, 5)).toEqual({ world: 'w', layer: 1 });
    // Dropped on the base: just over it.
    expect(dropArgs('w', STACK, 4, 0)).toEqual({ world: 'w', layer: 4, below: 6 });
    expect(dropArgs('w', STACK, 4, 2)).toBeNull();
    expect(dropArgs('w', STACK, 0, 4)).toBeNull();
    expect(dropArgs('w', STACK, 3, 4)).toBeNull();
    expect(dropArgs('w', STACK, 4, 3)).toBeNull();
    expect(stepArgs('w', STACK, 4, 'up')).toEqual({ world: 'w', layer: 4 });
    expect(stepArgs('w', STACK, 2, 'up')).toEqual({ world: 'w', layer: 2, below: 5 });
    expect(stepArgs('w', STACK, 5, 'up')).toBeNull();
    expect(stepArgs('w', STACK, 4, 'down')).toEqual({ world: 'w', layer: 4, below: 2 });
    expect(stepArgs('w', STACK, 6, 'down')).toBeNull();
    expect(stepArgs('w', STACK, 0, 'up')).toBeNull();
  });
});

describe("the brush's target (hand edits only on manual layers)", () => {
  const at = (selected: number | null, mask = false, erase = false) => ({ ...LAYER_BRUSH_START, selected, mask, erase });
  it('routes each tool to the selected manual layer of its kind, else the Hand edits', () => {
    expect(brushLayerTarget(null, at(1), 'sculpt')).toBeNull();
    expect(brushLayerTarget(STACK, at(null), 'sculpt')).toBeNull();
    expect(brushLayerTarget(STACK, at(1), 'sculpt')).toEqual({ kind: 'sculpt', layer: 1 });
    expect(brushLayerTarget(STACK, at(1), 'paint')).toEqual({ kind: 'sculpt', layer: 1 });
    expect(brushLayerTarget(STACK, at(1), 'fog')).toEqual({ kind: 'sculpt', layer: 1 });
    expect(brushLayerTarget(STACK, at(1), 'select')).toEqual({ kind: 'sculpt', layer: 1 });
    expect(brushLayerTarget(STACK, at(1), 'other')).toBeNull();
    expect(brushLayerTarget(STACK, at(4), 'sculpt')).toEqual({ kind: 'height', layer: 4 });
    expect(brushLayerTarget(STACK, at(4), 'paint')).toBeNull();
    expect(brushLayerTarget(STACK, at(5, false, true), 'paint')).toEqual({ kind: 'paint', layer: 5, erase: true });
    expect(brushLayerTarget(STACK, at(5), 'sculpt')).toBeNull();
    expect(brushLayerTarget(STACK, at(5), 'fill')).toBeNull();
    // A mask: either brush rail; never the fog brush or a fill.
    expect(brushLayerTarget(STACK, at(4, true), 'paint')).toEqual({ kind: 'mask', layer: 4, erase: false });
    expect(brushLayerTarget(STACK, at(4, true), 'fog')).toBeNull();
    // Generated layers: never (the Hand edits take the stroke).
    for (const id of [0, 6, 3]) for (const rail of ['sculpt', 'paint', 'fill', 'select'] as const) expect(brushLayerTarget(STACK, at(id), rail)).toBeNull();
    expect(brushLayerTarget(STACK, at(99), 'sculpt')).toBeNull();
    expect(targetLine(STACK, null, 'sculpt')).toMatch(/Hand edits/);
    expect(targetLine(STACK, { kind: 'mask', layer: 4, erase: true }, 'paint')).toBe('Strokes erase the mask of Hills.');
    expect(targetLine(null, null, 'sculpt')).toMatch(/no layers yet/);
  });

  it('makes a brush stroke a column stroke the command reads, or the voxel stroke naming its sculpt layer', () => {
    const stroke = (kind: 'add' | 'dig' | 'smooth' | 'flatten' | 'paint', extra: Record<string, unknown> = {}) => voxelStrokeCommand({ grid: 0, kind, shape: 'sphere', across: 9, soft: true, cells: [[10, 4, 10], [12, 4, 10], [12, 5, 10]], voxel: { material: 7, role: VOXEL_ROLE.terrain, wetness: 0 }, ...extra })!;
    const sculpt = layerStrokeRequest('w', stroke('dig'), { kind: 'sculpt', layer: 1 })!;
    expect(sculpt.op).toBe('editVoxels');
    expect(canonicalEditCommand((sculpt.args['command'] as object)).layer).toBe(1);
    expect(layerStrokeRequest('w', stroke('dig'), null)).toEqual({ op: 'editVoxels', args: { world: 'w', command: stroke('dig') } });
    const column = (c: Record<string, unknown>, t: Parameters<typeof layerStrokeRequest>[2]) => {
      const r = layerStrokeRequest('w', c, t)!;
      expect(r.op).toBe('editLayer');
      return canonicalEditLayer(r.args['command']);
    };
    const raise = column(stroke('add'), { kind: 'height', layer: 4 });
    // Two dabs: the cells' columns, each once; the brush's half width the radius, a soft rim half of it.
    expect(raise).toMatchObject({ op: 'raise', layer: 4, dabs: [10.5, 10.5, 12.5, 10.5], radius: 4.5, rim: 2.25, strength: LAYER_RAISE_STEPS });
    expect(column(stroke('dig'), { kind: 'height', layer: 4 }).op).toBe('lower');
    expect(column(stroke('smooth', { strength: 0.5 }), { kind: 'height', layer: 4 })).toMatchObject({ op: 'smooth', strength: 0.5 });
    expect(column(stroke('flatten', { height: 4.5 }), { kind: 'height', layer: 4 })).toMatchObject({ op: 'flatten', target: Math.round(4.5 * LAYER_HEIGHT_STEPS) });
    expect(column(stroke('paint'), { kind: 'paint', layer: 5, erase: false })).toMatchObject({ op: 'paint', material: 7, rim: 0 });
    expect(column(stroke('paint'), { kind: 'paint', layer: 5, erase: true }).op).toBe('erase');
    expect(column(stroke('paint'), { kind: 'mask', layer: 5, erase: false }).op).toBe('maskPaint');
    expect(column(stroke('dig'), { kind: 'mask', layer: 4, erase: false }).op).toBe('maskErase');
    expect(column(stroke('add'), { kind: 'mask', layer: 4, erase: true }).op).toBe('maskErase');
    // A tool that writes no column of that layer: nothing sent.
    expect(layerStrokeRequest('w', stroke('add'), { kind: 'paint', layer: 5, erase: false })).toBeNull();
  });
});

describe('what the panel says', () => {
  it('names the layers over a stroke, and the compile as it goes', () => {
    expect(overNote(STACK, undefined)).toBeNull();
    expect(overNote(STACK, [5])).toMatch(/^Paths lies over this stroke and writes here/);
    expect(overNote(STACK, [4, 5])).toMatch(/^Hills and Paths lie over this stroke/);
    expect(progressLine({ columns: 0, regions: 0, ring: 0 })).toMatch(/^Compiled/);
    expect(progressLine({ columns: 70, regions: 2, ring: 5 })).toBe('Compiling 2 regions (70 chunk columns); the ground round the camera first.');
    expect(progressLine({ columns: 1, regions: 1, ring: 0 })).toBe('Compiling 1 region (1 chunk column); the ground round the camera is done.');
  });
});

describe("a biome layer's brush", () => {
  const BIOMES: StackLayer = { id: 7, kind: 'biome', name: 'Biomes', on: true, files: [], settings: { biomes: [{ id: 1, biome: 'meadow' }, { id: 3, biome: 'desert' }] } };
  const STACK_B = [...STACK.slice(0, -1), BIOMES, STACK.at(-1)!];
  const sel = { ...LAYER_BRUSH_START, selected: 7 };
  it('paints the picked biome into the layer\'s map on the Paint rail only, by its id in the layer\'s table', () => {
    expect(brushLayerTarget(STACK_B, sel, 'paint')).toBeNull();
    expect(brushLayerTarget(STACK_B, { ...sel, biome: 'desert' }, 'paint')).toEqual({ kind: 'biome', layer: 7, biome: 'desert', id: 3 });
    expect(brushLayerTarget(STACK_B, { ...sel, biome: 'desert' }, 'sculpt')).toBeNull();
    expect(brushLayerTarget(STACK_B, { ...sel, biome: 'tundra' }, 'paint')).toEqual({ kind: 'biome', layer: 7, biome: 'tundra', id: null });
    expect(brushLayerTarget(STACK_B, { ...sel, mask: true, erase: true }, 'paint')).toEqual({ kind: 'mask', layer: 7, erase: true });
    expect(layerRows(STACK_B).find((r) => r.layer.id === 7)).toMatchObject({ manual: false, masked: true, deletable: false });
    const paint = voxelStrokeCommand({ grid: 0, kind: 'paint', shape: 'sphere', across: 9, soft: false, cells: [[10, 4, 10], [10, 5, 10]], voxel: { material: 7, role: VOXEL_ROLE.terrain, wetness: 0 } })!;
    const r = layerStrokeRequest('w', paint, { kind: 'biome', layer: 7, biome: 'desert', id: 3 })!;
    expect(r.op).toBe('editLayer');
    // One dab (the two cells share a column); the material the voxel brush holds is not the biome's.
    expect(canonicalEditLayer(r.args['command'])).toMatchObject({ op: 'biome', layer: 7, biome: 3, dabs: [10.5, 10.5], rim: 0 });
    expect(canonicalEditLayer(r.args['command']).material).toBeUndefined();
    // A biome the table lacks: no stroke until it is added; a dig paints nothing.
    expect(layerStrokeRequest('w', { mode: 'paint', points: [1, 1, 1], size: [1, 1, 1] }, { kind: 'biome', layer: 7, biome: 'tundra', id: null })).toBeNull();
    expect(layerStrokeRequest('w', { mode: 'dig', points: [1, 1, 1], size: [1, 1, 1] }, { kind: 'biome', layer: 7, biome: 'desert', id: 3 })).toBeNull();
  });
  it('adds a biome the table lacks first (setVoxelLayer biomes, the held ones kept), and says so', () => {
    expect(biomeTableArgs('w', STACK_B, { kind: 'biome', layer: 7, biome: 'tundra', id: null })).toEqual({ world: 'w', layer: 7, biomes: ['meadow', 'desert', 'tundra'] });
    expect(biomeTableArgs('w', STACK_B, { kind: 'biome', layer: 7, biome: 'desert', id: 3 })).toBeNull();
    expect(biomeTableArgs('w', STACK_B, { kind: 'paint', layer: 2, erase: false })).toBeNull();
    expect(targetLine(STACK_B, { kind: 'biome', layer: 7, biome: 'tundra', id: null }, 'paint')).toBe("Strokes paint tundra into Biomes's map (the first stroke adds it to the layer's biomes).");
    expect(targetLine(STACK_B, { kind: 'biome', layer: 7, biome: 'desert', id: 3 }, 'paint')).toBe("Strokes paint desert into Biomes's map.");
  });
});

describe('material groups', () => {
  const members = [{ material: 7, percent: 70, patchM: 16 }, { material: 8, percent: 20, patchM: 4 }];
  const groups = [{ material: 2, members }, { material: 5, members: [{ material: 7, percent: 10, patchM: 12 }] }];

  it('changes one group and sends the others as they are; a group goes with its last member', () => {
    const sent = groupArgs('w', groups, 2, members.slice(1));
    expect(sent['world']).toBe('w');
    expect(canonicalMaterialGroups(sent['groups'])).toEqual([{ material: 2, members: [members[1]] }, groups[1]]);
    expect(groupArgs('w', groups, 2, [])['groups']).toEqual([groups[1]]);
  });

  it('offers a new member no more than what is left, and none twice', () => {
    expect(groupRest(groups[0]!)).toBe(10);
    expect(newMember(groups[0]!, 9)).toMatchObject({ material: 9, percent: 10 });
    expect([2, 7].map((id) => newMember(groups[0]!, id))).toEqual([null, null]);
    expect(newMember({ material: 2, members: [{ material: 7, percent: 100, patchM: 12 }] }, 9)).toBeNull();
  });

  it('reads them off the stack, where their row stays on top', () => {
    const row: StackLayer = { ...layer(9, 'groups', 'Material groups'), settings: { seed: 0, groups } } as StackLayer;
    const stack = [...STACK.slice(0, -1), row, STACK.at(-1)!];
    expect(groupsOf(stack)).toEqual(groups);
    expect(groupsOf(STACK)).toEqual([]);
    const shown = layerRows(stack).find((r) => r.layer.id === 9)!;
    expect([shown.movable, shown.switchable]).toEqual([false, true]);
    // A layer added over the topmost paint layer goes under the groups.
    expect(addLayerArgs('w', stack, 'sculpt', 5)).toEqual({ world: 'w', kind: 'sculpt', below: 9 });
  });
});
