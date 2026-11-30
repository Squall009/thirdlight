/**
 * How many material layers a surface can index: in a module of its own with
 * no imports, so the modules the materials' own modules load (the surface
 * rules, splines, scatter) find it whatever loads first.
 */

/** The most material layers a surface can index (one byte per index). */
export const MATERIAL_LAYER_MAX = 255;
