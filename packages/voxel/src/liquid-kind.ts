/**
 * A cell as the liquid reads it: liquid of its fill, open, ground under the
 * surface or closed. The one reading the liquid part (derived-liquid.ts)
 * and the flow (water/flow.ts) share, so the faces drawn and the flow
 * answered at a point see the same cells.
 */
import { closesMedium } from './derived-medium';
import { MATERIAL_ID_MAX, ROLE_MASK, ROLE_SHIFT, SHAPE_FULL, SHAPE_SHIFT, valueDensity } from './record';
import { isFillRole, isLiquidRole } from './role-traits';

/** Air, an opening, or a medium of another kind (and a liquid of fill 0, which holds nothing). */
export const LIQUID_OPEN = -1;
/** Ground filled to the surface, or any built role: the liquid stops at it. */
export const LIQUID_CLOSED = -2;
/** Ground filled below the surface: open to the liquid, as the media read it, but ground. */
export const LIQUID_GROUND = -3;

/** Steps a metre a second of a liquid vertex's flow. */
export const LIQUID_FLOW_STEPS_PER_MS = 8;

/** Fill (1 … 15) of a liquid value, else {@link LIQUID_OPEN}, {@link LIQUID_CLOSED} or {@link LIQUID_GROUND}; `density` the value's (valueDensity). */
export function liquidCellKind(v: number, density: number): number {
  if ((v & MATERIAL_ID_MAX) === 0) return LIQUID_OPEN;
  const role = (v >>> ROLE_SHIFT) & ROLE_MASK;
  if (isLiquidRole(role)) {
    const h = (v >>> SHAPE_SHIFT) & SHAPE_FULL;
    return h === 0 ? LIQUID_OPEN : h;
  }
  if (closesMedium(role, density)) return LIQUID_CLOSED;
  return isFillRole(role) ? LIQUID_GROUND : LIQUID_OPEN;
}

/** {@link liquidCellKind} of a value read alone. */
export const liquidKindOfValue = (v: number): number => liquidCellKind(v, valueDensity(v));
