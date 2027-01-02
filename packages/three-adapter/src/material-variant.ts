/**
 * Material variants: a material drawn with a different program for some
 * draws (a local-light mode, reading the surface cache, blending projected
 * decals) without touching `mesh.material`. A variant is a shallow copy of
 * the material's own values on the material's class, plus its own marks
 * and a program key that adds its tag; the material is looked at once a frame
 * (`material-looks.ts`), and its values are copied again where one is another,
 * so a colour, a texture or a version bump reaches it before it draws.
 *
 * Why a copy and not `Object.create(material)`: three reads some forty
 * material values per draw (its pipeline and refresh checks). Objects whose
 * prototype is a material each have a hidden class of their own, so with a
 * variant per material those reads go megamorphic and walk prototypes; on
 * the village that cost ~2 ms of main thread a frame. A copy on the
 * material's class shares one hidden class with every variant of its class
 * made with the same marks.
 */
import type * as THREE from 'three/webgpu';

import { COPIES_KEY, materialLookOf, materialStampAt, pollMark, type MaterialLook } from './material-looks';

type Keyed = THREE.Material & { customProgramCacheKey(): string };

/** A variant's bookkeeping (own, never copied: three's cache key skips `_` names). */
interface VariantState {
  _tlVariantOf: THREE.Material;
  _tlVariantCall: number;
  /** Its own values, put back over the material's after each copy: listeners, program key, marks. */
  _tlVariantOwn: Readonly<Record<string, unknown>>;
  /** The look at its material, and what that was when its values were copied. */
  _tlVariantLook: MaterialLook;
  _tlVariantStamp: number;
  [COPIES_KEY]: number;
}

/** A material's values are copied once in so many frames whether one is seen to be another or not: nobody looks at all of them. */
const COPIED_ANYWAY = 32;

/** Whether `a` is drawn as `b` is, by what a material changes of that without a new version. */
const drawnAlike = (a: THREE.Material, b: THREE.Material): boolean => a.side === b.side && a.transparent === b.transparent && a.visible === b.visible && a.blending === b.blending && a.depthTest === b.depthTest && a.depthWrite === b.depthWrite && a.depthFunc === b.depthFunc && a.colorWrite === b.colorWrite && a.polygonOffset === b.polygonOffset && a.polygonOffsetFactor === b.polygonOffsetFactor && a.polygonOffsetUnits === b.polygonOffsetUnits;

type Variant = Keyed & Record<string, unknown> & VariantState;

/**
 * A variant of `material` with `marks` (own values its builds read) and a
 * program key of the material's plus `tag`. Marks are given in a fixed set
 * and order per kind of variant, so its variants keep one shape.
 */
export function makeMaterialVariant(material: THREE.Material, marks: Readonly<Record<string, unknown>>, tag: string): THREE.Material {
  const base = material as Keyed;
  const v = Object.create(Object.getPrototypeOf(base) as object) as Variant;
  const own: Record<string, unknown> = {
    // Own listeners: three's render objects listen for the variant's dispose, never the material's.
    _listeners: {},
    ...marks,
    // Asked of the copy, not of the material: a texture can arrive while programs build between two copies, and
    // the build reads the copy's nodes. Keyed by the material's new ones, the old program would be kept as theirs.
    customProgramCacheKey: function variantKey(this: THREE.Material): string {
      return `${base.customProgramCacheKey.call(this)}${tag}`;
    },
  };
  Object.assign(v, own);
  v._tlVariantOf = base;
  v._tlVariantCall = -1;
  v._tlVariantOwn = own;
  v._tlVariantLook = materialLookOf(base);
  v._tlVariantStamp = Number.NaN;
  v[COPIES_KEY] = 0;
  // Values three made unlisted (its id, accessors such as a physical material's reflectivity).
  for (const name of Object.getOwnPropertyNames(base)) {
    const d = Object.getOwnPropertyDescriptor(base, name)!;
    if (!d.enumerable && !(name in own)) Object.defineProperty(v, name, d);
  }
  syncMaterialVariant(v, -1);
  return v;
}

/**
 * Copy the material's own values onto its variant where they are not what they
 * were, looked at once per render call `call` (-1: now, whatever they are).
 * `Object.assign` copies them in the material's order on V8's fast path (a
 * loop over the keys cost ~3× as much on the village); the variant's own
 * values and bookkeeping are put back after.
 */
export function syncMaterialVariant(variant: THREE.Material, call: number): void {
  const v = variant as Variant;
  if (call !== -1 && v._tlVariantCall === call) return;
  const of = v._tlVariantOf;
  const own = v._tlVariantOwn;
  const look = v._tlVariantLook;
  const copies = v[COPIES_KEY];
  const stamp = call === -1 ? Number.NaN : look.renderId === call ? look.stamp : materialStampAt(look, call);
  if (stamp === v._tlVariantStamp && ((call + of.id) & 31) !== 0 && drawnAlike(v, of)) {
    v._tlVariantCall = call;
    return;
  }
  const trackedChanged = call === -1 || stamp !== v._tlVariantStamp;
  Object.assign(v, of, own);
  v._tlVariantOf = of;
  v._tlVariantCall = call;
  v._tlVariantOwn = own;
  v._tlVariantLook = look;
  v._tlVariantStamp = stamp;
  v[COPIES_KEY] = trackedChanged ? copies + 1 : copies;
}

/** The material a variant is drawn for (null: `material` is no variant). */
export function variantSource(material: THREE.Material): THREE.Material | null {
  return (material as Partial<VariantState>)._tlVariantOf ?? null;
}

/** A renderer's render stamp: the drawn frame's where a frame driver counts them (`staticDrawsFrame`), so that variants are looked at once in it whatever number of passes draws them, else three's `info.calls`, or -1. */
export function renderCallOf(renderer: unknown): number {
  const calls = (renderer as { info?: { calls?: number } }).info?.calls ?? -1;
  return typeof renderer === 'object' && renderer !== null ? pollMark(renderer, calls) : calls;
}

/**
 * Each material's variants of one kind, by a small number per variant
 * (`code`: no string is built per draw), each made for a `stamp`: what it
 * reads that can be made anew (a surface cache's textures, the decals'
 * generation). A kept variant with another stamp is disposed, so three lets
 * go of its draws, and made again; a material's dispose disposes its variants.
 */
interface VariantEntry {
  stamp: unknown;
  variant: THREE.Material;
}

interface VariantSlot {
  code: number;
  stamp: unknown;
  variant: THREE.Material;
  more: Map<number, VariantEntry> | null;
}

export class MaterialVariants {
  private readonly byMaterial = new WeakMap<THREE.Material, VariantSlot>();
  /** Variants made so far (diagnostics). */
  made = 0;

  /** The kept variant of `material` under `code` made for `stamp`, its values copied for render call `call` (null: none kept for it). */
  find(material: THREE.Material, code: number, stamp: unknown, call: number): THREE.Material | null {
    const slot = this.byMaterial.get(material);
    if (slot === undefined) return null;
    if (slot.code === code) {
      if (slot.stamp === stamp) {
        const v = slot.variant as Variant;
        if (call === -1 || v._tlVariantCall !== call) syncMaterialVariant(v, call);
        return v;
      }
      const old = slot.variant;
      if (slot.more !== null && slot.more.size > 0) {
        const first = slot.more.entries().next().value!;
        slot.code = first[0];
        slot.stamp = first[1].stamp;
        slot.variant = first[1].variant;
        slot.more.delete(first[0]);
      } else {
        this.byMaterial.delete(material);
      }
      old.dispatchEvent({ type: 'dispose' });
      return null;
    }
    const kept = slot.more?.get(code);
    if (kept === undefined) return null;
    if (kept.stamp === stamp) {
      const v = kept.variant as Variant;
      if (call === -1 || v._tlVariantCall !== call) syncMaterialVariant(v, call);
      return v;
    }
    slot.more!.delete(code);
    kept.variant.dispatchEvent({ type: 'dispose' });
    return null;
  }

  /** Make and keep the variant of `material` under `code` for `stamp` (`makeMaterialVariant`'s marks and tag), copied for render call `call`. */
  make(material: THREE.Material, code: number, stamp: unknown, marks: Readonly<Record<string, unknown>>, tag: string, call: number): THREE.Material {
    const v = makeMaterialVariant(material, marks, tag);
    if (call !== -1) syncMaterialVariant(v, call);
    const slot = this.byMaterial.get(material);
    if (slot === undefined) {
      this.byMaterial.set(material, { code, stamp, variant: v, more: null });
      material.addEventListener('dispose', () => {
        const held = this.byMaterial.get(material);
        if (held === undefined) return;
        this.byMaterial.delete(material);
        held.variant.dispatchEvent({ type: 'dispose' });
        if (held.more !== null) for (const m of held.more.values()) m.variant.dispatchEvent({ type: 'dispose' });
      });
    } else if (slot.code === code) {
      slot.stamp = stamp;
      slot.variant = v;
    } else {
      if (slot.more === null) slot.more = new Map();
      slot.more.set(code, { stamp, variant: v });
    }
    this.made += 1;
    return v;
  }
}
