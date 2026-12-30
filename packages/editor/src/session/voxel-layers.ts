/**
 * The world editor's Layers panel, as a model: a voxel world's layer stack
 * (bottom to top, as the backend lists it) shown top first, what each row
 * offers, the command each control sends, and where the brush's stroke lands.
 *
 * - **Rows**: a kind's glyph and words, the name, on or off. The base stays
 *   at the bottom and the props row at the top; neither moves or goes. Only a
 *   manual layer (sculpt, height, paint, stamp) is deleted, and never the
 *   stack's only sculpt layer (strokes naming no layer land on it).
 * - **Commands**: `addVoxelLayer` (manual kinds; over the selected layer),
 *   `setVoxelLayer` (name, on/off), `moveVoxelLayer` (a drag or a step),
 *   `deleteVoxelLayer`: each one step on the project's one undo line.
 * - **The brush's target** (hand edits land only on manual layers): the
 *   selected manual layer of the tool's kind takes the stroke. Sculpt: a
 *   sculpt layer (a voxel stroke naming it) or a height layer (a column
 *   stroke: Add raises, Dig lowers, Smooth and Flatten as named). Paint: a
 *   paint layer (a column paint, or its erase) or a sculpt layer (cell paint,
 *   for caves and walls). Fog, fills and the Select rail's paste: a sculpt
 *   layer. A 2D layer's mask is painted by either brush while the panel's
 *   Mask is on. Anything else (a generated layer, a layer of another kind,
 *   nothing) leaves the stroke naming no layer: the world's Hand edits.
 * - **Biomes**: a selected biome layer takes the Paint rail's stroke as a
 *   biome paint (its own map, never the voxels) of the biome picked in the
 *   panel; a biome not yet in the layer's table is added to it first
 *   (`setVoxelLayer {biomes}`), its own step.
 * - **Over**: a stroke's answer names the layers above it that write where it
 *   landed; the status line says so.
 *
 * Pure.
 */
import { MATERIAL_GROUP_LIMITS, type MaterialGroup, EDIT_LAYER_VERSION, editLayerOf, isManualLayerKind, LAYER_HEIGHT_STEPS, LAYER_KIND_FORMS, type LayerKind } from '@thirdlight/voxel';

/** A layer as the stack lists it (the fields the panel reads). */
export interface StackLayer {
  readonly id: number;
  readonly kind: LayerKind;
  readonly name: string;
  readonly on: boolean;
  readonly files: readonly string[];
  readonly mask?: { readonly on: boolean; readonly files: readonly string[] };
  /** The layer's settings as stored (the panel reads a biome layer's table: which biome each id of its map names; and the material groups). */
  readonly settings?: { readonly seed?: number; readonly groups?: readonly MaterialGroup[]; readonly biomes?: readonly { readonly id: number; readonly biome: string }[] };
}

/** The panel's read of a world: its stack (null: no stack yet, its voxels its only layer) and its compile's progress. */
export interface LayerStackRead {
  readonly layers: readonly StackLayer[] | null;
  readonly pending: { readonly columns: number; readonly regions: number; readonly ring: number };
}

/** What the panel says of each kind: its words and glyph. */
export const LAYER_KIND_INFO: Readonly<Record<LayerKind, { readonly label: string; readonly glyph: string; readonly hint: string }>> = Object.freeze({
  base: { label: 'Base', glyph: 'stack', hint: 'The voxels the world started from: the bottom of the stack.' },
  sculpt: { label: 'Sculpt', glyph: 'sculpt', hint: 'Cells added, dug and painted by hand (Sculpt, Paint, fills, pastes).' },
  height: { label: 'Height', glyph: 'raise', hint: 'Raises, lowers, smooths and flattens the ground\'s top surface (Sculpt with this layer selected).' },
  paint: { label: 'Paint', glyph: 'paint', hint: 'A material on the ground\'s top surface, to the layer\'s depth (Paint with this layer selected).' },
  stamp: { label: 'Stamp', glyph: 'stamp', hint: 'Stamps placed as records, moved later.' },
  spline: { label: 'Splines', glyph: 'ramp', hint: 'What the roads, paths and rivers write: changed through the splines themselves.' },
  props: { label: 'Props', glyph: 'place', hint: 'The stamped objects, always on top; off hides them in the editor only (an export always has them).' },
  heightmap: { label: 'Heightmap', glyph: 'tiles', hint: 'Ground from an image: changed through its import.' },
  biome: { label: 'Biomes', glyph: 'rules', hint: 'Materials by biome rules: changed through its map and rules.' },
  groups: { label: 'Material groups', glyph: 'tiles', hint: 'Painted materials broken up with others in natural patches, over every layer under it. Off shows the ground as it was painted.' },
  city: { label: 'City', glyph: 'room-building', hint: 'Ground, streets and buildings from a city\'s maps: changed through its import.' },
});

/** The kinds the panel adds (the manual kinds the compile evaluates). */
export const ADDABLE_LAYER_KINDS: readonly LayerKind[] = Object.freeze(['sculpt', 'height', 'paint']);

/** A row of the panel: the layer and what it offers. */
export interface LayerRow {
  readonly layer: StackLayer;
  readonly manual: boolean;
  /** Takes a drag or a step up or down. */
  readonly movable: boolean;
  readonly deletable: boolean;
  /** Its on/off switch works (the base is always on). */
  readonly switchable: boolean;
  /** A 2D manual layer or a biome layer: its mask can be painted. */
  readonly masked: boolean;
}

/** The panel's rows, top first. */
export function layerRows(layers: readonly StackLayer[]): LayerRow[] {
  const sculpts = layers.filter((l) => l.kind === 'sculpt').length;
  return [...layers].reverse().map((l) => {
    const manual = isManualLayerKind(l.kind);
    const fixed = l.kind === 'base' || onTop(l.kind);
    return { layer: l, manual, movable: !fixed, deletable: manual && !(l.kind === 'sculpt' && sculpts <= 1), switchable: l.kind !== 'base', masked: (manual || l.kind === 'biome') && LAYER_KIND_FORMS[l.kind].shape === '2d' };
  });
}

type Args = Record<string, unknown>;

/** The kinds that stay over every other layer: the material groups, then the props row. */
const onTop = (kind: LayerKind): boolean => kind === 'groups' || kind === 'props';

/** A new layer of `kind`, over the selected layer (under the props row when none is, or the props row is). */
export function addLayerArgs(world: string, layers: readonly StackLayer[] | null, kind: LayerKind, selected: number | null): Args {
  const all = layers ?? [];
  const at = all.findIndex((l) => l.id === selected);
  const over = at < 0 ? undefined : all[at + 1];
  return { world, kind, ...(over !== undefined && over.kind !== 'props' ? { below: over.id } : {}) };
}

/** A rename (null: nothing to send, the name blank or as it is). */
export function renameArgs(world: string, l: StackLayer, name: string): Args | null {
  const n = name.trim();
  return n.length === 0 || n === l.name ? null : { world, layer: l.id, name: n };
}

export function switchArgs(world: string, l: StackLayer): Args {
  return { world, layer: l.id, on: !l.on };
}

export function deleteArgs(world: string, l: StackLayer): Args {
  return { world, layer: l.id };
}

/**
 * A row dropped on another (the panel lists top first): the dragged layer goes just over the one dropped on. Null:
 * nothing to send (the base or the props row dragged, dropped on the props row, or where it already is).
 */
export function dropArgs(world: string, layers: readonly StackLayer[], dragged: number, onto: number): Args | null {
  const l = layers.find((x) => x.id === dragged);
  const rest = layers.filter((x) => x.id !== dragged);
  const t = rest.findIndex((x) => x.id === onto);
  if (l === undefined || t < 0 || l.kind === 'base' || onTop(l.kind) || onTop(rest[t]!.kind)) return null;
  const next = [...rest.slice(0, t + 1), l, ...rest.slice(t + 1)];
  if (next.every((x, i) => x.id === layers[i]!.id)) return null;
  const above = next[t + 2];
  return { world, layer: dragged, ...(above !== undefined && above.kind !== 'props' ? { below: above.id } : {}) };
}

/** One step up (toward the top) or down: the move command, or null at the end of what it can pass. */
export function stepArgs(world: string, layers: readonly StackLayer[], id: number, dir: 'up' | 'down'): Args | null {
  const i = layers.findIndex((l) => l.id === id);
  const l = layers[i];
  if (l === undefined || l.kind === 'base' || onTop(l.kind)) return null;
  if (dir === 'up') {
    const next = layers[i + 1];
    if (next === undefined || onTop(next.kind)) return null;
    const after = layers[i + 2];
    return { world, layer: id, ...(after !== undefined && after.kind !== 'props' ? { below: after.id } : {}) };
  }
  const prev = layers[i - 1];
  if (prev === undefined || prev.kind === 'base') return null;
  return { world, layer: id, below: prev.id };
}

/** The panel's brush settings: the layer selected (null: none), whether the brush paints its mask or erases, the biome a biome layer's brush paints (a biome resource id; null: none picked). */
export interface LayerBrushState {
  readonly selected: number | null;
  readonly mask: boolean;
  readonly erase: boolean;
  readonly biome: string | null;
}

export const LAYER_BRUSH_START: LayerBrushState = Object.freeze({ selected: null, mask: false, erase: false, biome: null });

/**
 * Where a stroke lands: a sculpt layer named on the voxel stroke, a column stroke on a height or paint layer or a
 * mask, or a biome paint on a biome layer (`id`: the biome's id in the layer's table; null: not in it yet).
 */
export type BrushLayerTarget =
  | { readonly kind: 'sculpt'; readonly layer: number }
  | { readonly kind: 'height'; readonly layer: number }
  | { readonly kind: 'paint' | 'mask'; readonly layer: number; readonly erase: boolean }
  | { readonly kind: 'biome'; readonly layer: number; readonly biome: string; readonly id: number | null };

/** The world mode's rails that write through a brush or a voxel command (the others write none). */
export type LayerRail = 'sculpt' | 'paint' | 'fog' | 'fill' | 'select' | 'other';

/** The brush's target for a rail (null: the stroke names no layer: a world with no stack, or the world's Hand edits). */
export function brushLayerTarget(layers: readonly StackLayer[] | null, s: LayerBrushState, rail: LayerRail): BrushLayerTarget | null {
  if (layers === null || s.selected === null) return null;
  const l = layers.find((x) => x.id === s.selected);
  if (l === undefined) return null;
  if (l.kind === 'biome') {
    if (rail !== 'paint') return null;
    if (s.mask) return { kind: 'mask', layer: l.id, erase: s.erase };
    if (s.biome === null) return null;
    return { kind: 'biome', layer: l.id, biome: s.biome, id: biomeIdOf(l, s.biome) };
  }
  if (!isManualLayerKind(l.kind)) return null;
  const twoD = LAYER_KIND_FORMS[l.kind].shape === '2d';
  if (s.mask && twoD && (rail === 'sculpt' || rail === 'paint')) return { kind: 'mask', layer: l.id, erase: s.erase };
  if (l.kind === 'sculpt' && rail !== 'other') return { kind: 'sculpt', layer: l.id };
  if (l.kind === 'height' && rail === 'sculpt') return { kind: 'height', layer: l.id };
  if (l.kind === 'paint' && rail === 'paint') return { kind: 'paint', layer: l.id, erase: s.erase };
  return null;
}

/** A biome's id in a biome layer's table (null: the table lacks it). */
export function biomeIdOf(l: StackLayer, biome: string): number | null {
  return l.settings?.biomes?.find((b) => b.biome === biome)?.id ?? null;
}

/** The command that adds a biome brush's biome to its layer's table before the stroke (null: it is there already). */
export function biomeTableArgs(world: string, layers: readonly StackLayer[], target: BrushLayerTarget | null): Args | null {
  if (target?.kind !== 'biome' || target.id !== null) return null;
  const l = layers.find((x) => x.id === target.layer);
  const held = (l?.settings?.biomes ?? []).map((b) => b.biome);
  return { world, layer: target.layer, biomes: [...held, target.biome] };
}

/** What the panel says the brush writes into (a stack's rail). */
export function targetLine(layers: readonly StackLayer[] | null, target: BrushLayerTarget | null, rail: LayerRail): string {
  if (layers === null) return 'The world has no layers yet: strokes write its voxels. Adding a layer makes them its base.';
  if (rail === 'other') return 'This tool writes no layer.';
  const name = (id: number): string => layers.find((l) => l.id === id)?.name ?? `layer ${id}`;
  if (target === null) {
    const edit = editLayerOf(layers);
    return edit === null ? 'No sculpt layer to take strokes: add one.' : `Strokes land on ${edit.name} (no layer of this tool's kind is selected).`;
  }
  if (target.kind === 'mask') return `Strokes ${target.erase ? 'erase' : 'paint'} the mask of ${name(target.layer)}.`;
  if (target.kind === 'paint' && target.erase) return `Strokes erase ${name(target.layer)}'s paint.`;
  if (target.kind === 'biome') return `Strokes paint ${target.biome} into ${name(target.layer)}'s map${target.id === null ? ' (the first stroke adds it to the layer\'s biomes)' : ''}.`;
  return `Strokes land on ${name(target.layer)}.`;
}

/** A raise or a lower of one stroke, in height steps: a cell (0.5 m) at the brush's middle. */
export const LAYER_RAISE_STEPS = LAYER_HEIGHT_STEPS;

/**
 * The command a voxel brush stroke (an `editVoxels` command, as the brush tool makes it) becomes for its target:
 * the same stroke naming a sculpt layer, or a column stroke (`editLayer`) whose dabs are the stroke's cells' columns.
 * Null: nothing to send (a column stroke of a tool that writes no column).
 */
export function layerStrokeRequest(world: string, command: Record<string, unknown>, target: BrushLayerTarget | null): { op: 'editVoxels' | 'editLayer'; args: Args } | null {
  if (target === null) return { op: 'editVoxels', args: { world, command } };
  if (target.kind === 'sculpt') return { op: 'editVoxels', args: { world, command: { ...command, layer: target.layer } } };
  const mode = command['mode'];
  const points = (command['points'] as readonly number[] | undefined) ?? [];
  const size = (command['size'] as readonly number[] | undefined) ?? [0.5, 0.5, 0.5];
  const radius = size[0]!;
  const seen = new Set<string>();
  const dabs: number[] = [];
  for (let i = 0; i + 2 < points.length; i += 3) {
    const k = `${points[i]},${points[i + 2]}`;
    if (seen.has(k)) continue;
    seen.add(k);
    dabs.push(points[i]!, points[i + 2]!);
  }
  if (dabs.length === 0) return null;
  const rim = command['smooth'] === true ? radius / 2 : 0;
  const strength = command['strength'] as number | undefined;
  const base = { v: EDIT_LAYER_VERSION, world, layer: target.layer, dabs, radius, rim };
  let fields: Args;
  if (target.kind === 'mask') fields = { op: target.erase !== (mode === 'dig') ? 'maskErase' : 'maskPaint' };
  else if (target.kind === 'biome') {
    if (mode !== 'paint' || target.id === null) return null;
    fields = { op: 'biome', biome: target.id };
  }
  else if (target.kind === 'paint') {
    if (mode !== 'paint') return null;
    const material = (command['voxel'] as { material?: number } | undefined)?.material;
    fields = target.erase ? { op: 'erase' } : material === undefined ? {} : { op: 'paint', material };
    if (fields['op'] === undefined) return null;
  } else if (mode === 'add' || mode === 'dig') fields = { op: mode === 'add' ? 'raise' : 'lower', strength: LAYER_RAISE_STEPS };
  else if (mode === 'smooth') fields = { op: 'smooth', ...(strength !== undefined ? { strength } : {}) };
  else if (mode === 'flatten') fields = { op: 'flatten', target: Math.round(((command['height'] as number | undefined) ?? 0) * LAYER_HEIGHT_STEPS), ...(strength !== undefined ? { strength } : {}) };
  else return null;
  return { op: 'editLayer', args: { world, command: { ...base, ...fields } } };
}

/** The status line's words for a stroke landed under layers that write where it landed (null: none). */
export function overNote(layers: readonly StackLayer[] | null, over: readonly number[] | undefined): string | null {
  if (over === undefined || over.length === 0) return null;
  const names = over.map((id) => layers?.find((l) => l.id === id)?.name ?? `layer ${id}`);
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
  return `${list} ${names.length === 1 ? 'lies' : 'lie'} over this stroke and ${names.length === 1 ? 'writes' : 'write'} here: it may not show. Select a higher layer, move this one up, or switch ${names.length === 1 ? 'it' : 'them'} off.`;
}

/** The compile's progress in words. */
export function progressLine(p: LayerStackRead['pending']): string {
  if (p.columns === 0) return 'Compiled: the world shows every layer.';
  return `Compiling ${p.regions} region${p.regions === 1 ? '' : 's'} (${p.columns} chunk column${p.columns === 1 ? '' : 's'}); ${p.ring === 0 ? 'the ground round the camera is done' : 'the ground round the camera first'}.`;
}

/** The world's material groups as its stack holds them (none: no groups layer yet). */
export function groupsOf(layers: readonly StackLayer[] | null): readonly MaterialGroup[] {
  return layers?.find((l) => l.kind === 'groups')?.settings?.groups ?? [];
}

/** `setMaterialGroups` with every group as it is but `material`'s, whose members become `members` (none: the group goes). */
export function groupArgs(world: string, groups: readonly MaterialGroup[], material: number, members: MaterialGroup['members']): Args {
  const rest = groups.filter((g) => g.material !== material);
  return { world, groups: members.length === 0 ? rest : [...rest, { material, members }] };
}

/** What a group's members leave its painted material, in percent. */
export function groupRest(g: MaterialGroup): number {
  return Math.max(0, Math.round((100 - g.members.reduce((n, m) => n + m.percent, 0)) * 100) / 100);
}

/** A new member of a group: a fifth of its surface, or what is left of it (null: nothing is left, or the group has the material). */
export function newMember(g: MaterialGroup | null, material: number): MaterialGroup['members'][number] | null {
  const left = g === null ? 100 : groupRest(g);
  if (left <= 0 || g?.material === material || g?.members.some((m) => m.material === material) === true) return null;
  return { material, percent: Math.min(20, left), patchM: MATERIAL_GROUP_LIMITS.patchDefault };
}
