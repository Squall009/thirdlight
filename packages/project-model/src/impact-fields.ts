/**
 * What a knock is, and what it sounds like: the fields shared by the things
 * that are knocked about, loose objects (`physics-body.ts`) and the bodies of
 * people and animals (`character-body.ts`).
 *
 * - `impactSpeed` 1 m/s: a drop of a hand's breadth and a shoulder brushed in
 *   passing are knocks to hear of, a crate that scrapes along or settles on
 *   another is not.
 * - `impactSound` none. Where one is named it is as loud as `impactVolume`
 *   (1) for a knock of `impactFullSpeed` (8 m/s, a drop of a little over
 *   three metres on Earth) or more, quieter in proportion below it, and gone
 *   `impactRange` (30 m, a script's sound's own default) away.
 *
 * Pure data.
 */
import { isPlainObject } from '@thirdlight/shared';
import type { ModelErrorV2 } from './errors';

export interface ImpactFields {
  /** m/s: a knock at least this hard is an `impact` event, and is heard (absent: 1). */
  impactSpeed?: number;
  /** An audio asset: what a knock sounds like, played where it hit (absent: nothing). */
  impactSound?: string;
  /** 0–1: how loud a hard knock is (absent: 1). */
  impactVolume?: number;
  /** m/s: a knock this hard or harder is at full volume (absent: 8). */
  impactFullSpeed?: number;
  /** m: how far away it is heard (absent: 30). */
  impactRange?: number;
}

/** The fields in canonical order. */
export const IMPACT_FIELDS = ['impactSpeed', 'impactSound', 'impactVolume', 'impactFullSpeed', 'impactRange'] as const satisfies readonly (keyof ImpactFields)[];

/** The values of absent fields (`impactSound` has none). */
export const IMPACT_DEFAULTS = Object.freeze({ impactSpeed: 1, impactVolume: 1, impactFullSpeed: 8, impactRange: 30 });

export const IMPACT_LIMITS = Object.freeze({
  impactSpeed: Object.freeze({ min: 0, max: 100 }),
  impactVolume: Object.freeze({ min: 0, max: 1 }),
  impactFullSpeed: Object.freeze({ min: 0.1, max: 100 }),
  impactRange: Object.freeze({ min: 0.5, max: 500 }),
});

/** The number fields' units, as an error names them. */
export const IMPACT_UNITS = Object.freeze({ impactSpeed: 'm/s', impactVolume: 'a share', impactFullSpeed: 'm/s', impactRange: 'm' });

/** What knocks sound like. */
export interface ImpactSound {
  readonly assetId: string;
  /** 0–1, at `fullSpeed` (m/s) and more. */
  readonly volume: number;
  readonly fullSpeed: number;
  /** m. */
  readonly range: number;
}

const isSound = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;

/** `impactSound` checked (the number fields go through their component's own ranges). */
export function validateImpactSound(value: Readonly<Record<string, unknown>>, path: string, errors: ModelErrorV2[]): void {
  const sound = value['impactSound'];
  if (sound !== undefined && !isSound(sound)) errors.push({ code: 'field_value', path: `${path}/impactSound`, message: 'impactSound names an audio asset', found: sound } as ModelErrorV2);
}

/** The fields that are set, in canonical order. */
export function canonicalImpactFields(c: ImpactFields): ImpactFields {
  return {
    ...(c.impactSpeed !== undefined ? { impactSpeed: c.impactSpeed } : {}),
    ...(c.impactSound !== undefined ? { impactSound: c.impactSound } : {}),
    ...(c.impactVolume !== undefined ? { impactVolume: c.impactVolume } : {}),
    ...(c.impactFullSpeed !== undefined ? { impactFullSpeed: c.impactFullSpeed } : {}),
    ...(c.impactRange !== undefined ? { impactRange: c.impactRange } : {}),
  };
}

/** The sound a component's impact fields name (null: none). */
export function impactSoundOf(component: unknown): ImpactSound | null {
  if (!isPlainObject(component) || !isSound(component['impactSound'])) return null;
  const pick = (k: Exclude<keyof typeof IMPACT_LIMITS, 'impactSpeed'>): number => {
    const v = component[k];
    return typeof v === 'number' && v >= IMPACT_LIMITS[k].min && v <= IMPACT_LIMITS[k].max ? v : IMPACT_DEFAULTS[k];
  };
  return { assetId: component['impactSound'], volume: pick('impactVolume'), fullSpeed: pick('impactFullSpeed'), range: pick('impactRange') };
}

/** The components whose objects are knocked about. */
const KNOCKED = ['physicsBody', 'characterBody'] as const;

/** The sounds an object's components name for its knocks, each with the component that names it. */
export function impactSoundRefs(components: unknown): readonly { readonly component: (typeof KNOCKED)[number]; readonly assetId: string }[] {
  if (!isPlainObject(components)) return [];
  return KNOCKED.flatMap((component) => {
    const c = components[component];
    return isPlainObject(c) && typeof c['impactSound'] === 'string' ? [{ component, assetId: c['impactSound'] }] : [];
  });
}
