/**
 * The collision capsule a character's model brings (`AssetRecordV3.capsule`): how wide and tall the character is, in
 * metres from the model's origin. The model file says it (`extras.thirdlight.import.capsule`) or `setAssetOptions` does.
 *
 * A player made from the model starts with it: a `controller` put on an object that draws the model, itself or through
 * a direct child, without a capsule of its own. It is copied then, and is the controller's own from there on.
 */
import { CAPSULE_LIMITS, validateCapsule } from './components';
import type { ModelErrorV2 } from './errors';
import { unexpectedField } from './validate';

export interface ModelCapsule {
  radius: number;
  height: number;
  /** The capsule's centre from the model's origin (absent: at the origin). */
  offset?: [number, number, number];
}

/** What is wrong with a value as a model's capsule. */
export function modelCapsuleProblems(v: unknown, path: string): ModelErrorV2[] {
  const errors: ModelErrorV2[] = [];
  validateCapsule(v, path, errors);
  return errors;
}

export function canonicalModelCapsule(c: { radius: number; height: number; offset?: readonly number[] }): ModelCapsule {
  return { radius: c.radius, height: c.height, ...(c.offset !== undefined ? { offset: [c.offset[0] ?? 0, c.offset[1] ?? 0, c.offset[2] ?? 0] as [number, number, number] } : {}) };
}

/** The record-level `capsule`: models only. */
export function validateModelCapsuleField(a: Record<string, unknown>, path: string, errors: ModelErrorV2[], isModel: boolean): void {
  if (a['capsule'] === undefined) return;
  if (isModel) errors.push(...modelCapsuleProblems(a['capsule'], `${path}/capsule`));
  else errors.push(unexpectedField(`${path}/capsule`, 'capsule', 'only a model asset brings a capsule'));
}

interface Placed {
  readonly parentId?: string | null;
  readonly components: unknown;
}
interface Drawn {
  readonly model?: { readonly asset: { readonly assetId: string } };
  readonly transform?: { readonly position?: readonly number[]; readonly scale?: readonly number[] };
}

const round = (v: number): number => Math.round(v * 1000) / 1000;

/**
 * The capsule a controller without one starts with on `entity` (undefined: none of its models brings one, or it is
 * out of a capsule's range at the model's scale). `children`: the entity's direct children.
 */
export function capsuleOfModels(entity: Placed, children: readonly Placed[], capsuleOf: (assetId: string) => ModelCapsule | undefined): ModelCapsule | undefined {
  for (const e of [entity, ...children]) {
    const { model, transform } = e.components as Drawn;
    const own = model === undefined ? undefined : capsuleOf(model.asset.assetId);
    if (own === undefined) continue;
    // The object's own place is the capsule's origin; a child's model stands off it and may be scaled.
    const at = (k: number): number => (e === entity ? 0 : (transform?.position?.[k] ?? 0));
    const scale = (k: number): number => (e === entity ? 1 : Math.abs(transform?.scale?.[k] ?? 1));
    const height = round(own.height * scale(1));
    const radius = round(Math.min(own.radius * Math.max(scale(0), scale(2)), height / 2));
    const offset = [0, 1, 2].map((k) => round(at(k) + (own.offset?.[k] ?? 0) * scale(k))) as [number, number, number];
    const L = CAPSULE_LIMITS;
    if (radius < L.minRadius || radius > L.maxRadius || height < L.minHeight || height > L.maxHeight || height < 2 * radius || offset.some((v) => Math.abs(v) > L.maxOffset)) return undefined;
    return { radius, height, offset };
  }
  return undefined;
}
