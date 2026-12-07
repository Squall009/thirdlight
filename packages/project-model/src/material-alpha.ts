/**
 * How a project material's parameters set the alpha of the material the page
 * builds (over a model file's own, where the asset maps one onto a slot): the
 * one rule the material library draws by and a prop stamp's colour reads by,
 * so a stamp keeps the texels the page shows. A parameter left out leaves
 * the built material's own (the file's) as it was; a cut-out names its
 * cutoff or takes the schema's default, never the file's.
 */

/** The cutoff a cut-out material draws at when it names none (the material schema's default, and glTF's for MASK). */
export const MATERIAL_ALPHA_CUTOFF_DEFAULT = 0.5;

/** A project material's alpha as it sets it on a built material (each null: the built material keeps its own). */
export interface ProjectMaterialAlpha {
  /** How its pixels are drawn: blended, cut at {@link alphaTest}, or opaque. */
  readonly mode: 'blend' | 'cutout' | 'opaque' | null;
  /** The alpha test the mode draws with (0: none); null with no mode. */
  readonly alphaTest: number | null;
  /** The material's opacity (the base colour's alpha factor). */
  readonly opacity: number | null;
}

const finite = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** What a project material's `alphaMode`, `alphaCutoff` and `opacity` set on the material built from it. */
export function projectMaterialAlpha(params: Readonly<Record<string, unknown>>): ProjectMaterialAlpha {
  const m = params['alphaMode'];
  const mode = m === 'blend' || m === 'cutout' || m === 'opaque' ? m : null;
  const alphaTest = mode === 'cutout' ? finite(params['alphaCutoff'], MATERIAL_ALPHA_CUTOFF_DEFAULT) : mode === null ? null : 0;
  const opacity = params['opacity'] !== undefined ? finite(params['opacity'], 1) : null;
  return { mode, alphaTest, opacity };
}
