/**
 * The layer kind table: one row a kind, as the role traits table is, so a
 * later kind is a row. A row says what the kind stores (its stored form,
 * layer-format.ts), how far it reads round a column it writes, which brush
 * edits it, what a change of its source dirties, and whether the fold
 * evaluates it yet.
 *
 * Two reaches, each in columns of the world grid and a function of the
 * layer's settings:
 * - **composite reach**: how far round a column it writes it reads the
 *   composite below it. A change below a layer grows by it as it goes up.
 * - **source reach**: how far round a column it writes it reads its own
 *   source. A change of its source grows by it.
 * `'boxes'`: it writes inside boxes its records give (a placement's, a
 * spline writer's), grown by nothing else; `null`: it reads no composite
 * (composed at read).
 */
import { VOXEL_SIZE_M } from '../coords';
import { SURFACE_PAD_CELLS } from '../surface-fields';
import { EDIT_LAYER_OP_TARGET, EDIT_LAYER_OPS, type EditLayerOp } from './edit-layer';
import { LAYER_KIND_FORMS, LAYER_KINDS, type LayerKind, type LayerKindForm } from './layer-format';
import { MATERIAL_GROUP_DEPTH_CELLS } from './material-groups';

/** A reach in columns, `'boxes'` (its records' boxes) or null (it reads no composite). */
export type LayerReach = number | 'boxes' | null;

/**
 * What a change of a layer's source dirties: the cells it changed (a store
 * of cells), the tiles it changed (a column grid), its image's covered
 * columns, its records' boxes, or nothing (composed at read).
 */
export type LayerDirties = 'cells' | 'tiles' | 'image' | 'boxes' | 'nothing';

export interface LayerKindRow extends LayerKindForm {
  compositeReach(settings: unknown): LayerReach;
  sourceReach(settings: unknown): LayerReach;
  /** How hands edit it: voxel strokes, the column ops that edit its grid or mask, or none (generated). */
  readonly brush: 'voxels' | readonly EditLayerOp[] | null;
  readonly dirties: LayerDirties;
  /** Whether the fold evaluates it (fold.ts); a kind that is not yet is refused there by name. */
  readonly folded: boolean;
}

const none = (): LayerReach => 0;
const boxes = (): LayerReach => 'boxes';
const opsOf = (kind: LayerKind): EditLayerOp[] => EDIT_LAYER_OPS.filter((op) => (EDIT_LAYER_OP_TARGET[op].kinds as readonly string[]).includes(kind));

/** A biome layer's blend width in columns (0 when its settings name none): its source reach. */
export function blendColumns(settings: unknown): number {
  const w = (settings as { blend?: { widthM?: unknown } } | null)?.blend?.widthM;
  return typeof w === 'number' && w > 0 ? Math.ceil(w / VOXEL_SIZE_M) : 0;
}

export const LAYER_KIND_TABLE: Readonly<Record<LayerKind, LayerKindRow>> = Object.freeze({
  base: { ...LAYER_KIND_FORMS.base, compositeReach: none, sourceReach: none, brush: null, dirties: 'cells', folded: true },
  sculpt: { ...LAYER_KIND_FORMS.sculpt, compositeReach: none, sourceReach: none, brush: 'voxels', dirties: 'cells', folded: true },
  height: { ...LAYER_KIND_FORMS.height, compositeReach: none, sourceReach: none, brush: opsOf('height'), dirties: 'tiles', folded: true },
  paint: { ...LAYER_KIND_FORMS.paint, compositeReach: none, sourceReach: none, brush: opsOf('paint'), dirties: 'tiles', folded: true },
  stamp: { ...LAYER_KIND_FORMS.stamp, compositeReach: boxes, sourceReach: boxes, brush: 'voxels', dirties: 'boxes', folded: false },
  spline: { ...LAYER_KIND_FORMS.spline, compositeReach: boxes, sourceReach: boxes, brush: null, dirties: 'boxes', folded: true },
  props: { ...LAYER_KIND_FORMS.props, compositeReach: () => null, sourceReach: () => null, brush: null, dirties: 'nothing', folded: true },
  // A heightmap reads its own sampled column only (the image's mix is in its grid) and nothing round it below.
  heightmap: { ...LAYER_KIND_FORMS.heightmap, compositeReach: none, sourceReach: none, brush: opsOf('heightmap'), dirties: 'image', folded: true },
  // Its rules read the surface fields' distances (8 m) round a column; its border blend reads its own grid over the blend's width.
  biome: { ...LAYER_KIND_FORMS.biome, compositeReach: () => SURFACE_PAD_CELLS, sourceReach: blendColumns, brush: opsOf('biome'), dirties: 'tiles', folded: true },
  // Its import wrote its cells once, each building whole: a column reads its own cells only.
  city: { ...LAYER_KIND_FORMS.city, compositeReach: none, sourceReach: none, brush: null, dirties: 'cells', folded: true },
  // Which cells lie near the open reads the composite that far round a cell; its source is its settings alone.
  groups: { ...LAYER_KIND_FORMS.groups, compositeReach: () => MATERIAL_GROUP_DEPTH_CELLS, sourceReach: none, brush: null, dirties: 'nothing', folded: true },
});

// Every kind is a row, and a manual kind is one hands can edit.
for (const k of LAYER_KINDS) {
  const row = LAYER_KIND_TABLE[k];
  if (row.manual && row.brush === null) throw new RangeError(`layer kinds: ${k} is manual but no brush edits it`);
}

/**
 * How far a change dirties up the stack: a change of layer `from`'s source
 * grown by its source reach, then by each layer's composite reach above it
 * (layers bottom to top, with their settings). `'boxes'` where a layer
 * writes in its records' boxes (its own box joins, nothing grows).
 */
export function dirtyReach(layers: readonly { readonly kind: LayerKind; readonly settings: unknown; readonly on?: boolean }[], from: number): number {
  let reach = 0;
  layers.forEach((l, i) => {
    if (i < from || l.on === false) return;
    const r = i === from ? LAYER_KIND_TABLE[l.kind].sourceReach(l.settings) : LAYER_KIND_TABLE[l.kind].compositeReach(l.settings);
    if (typeof r === 'number') reach += r;
  });
  return reach;
}
