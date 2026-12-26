/**
 * Character parts from scripts — `ctx.parts` — and the checks every slot
 * write passes.
 *
 * Which part each slot of an object wears is simulation state: the authored
 * `parts` component, then what scripts wrote over it (`ctx.parts`, or
 * `ctx.entity(id).set('parts', …)`), kept here and owned by entity access
 * beside the material swaps: it shares their digest (absent while nothing
 * was written), their save (the components section's `fields`), their reset
 * on a new run and their road to the renderer (`WrittenVisuals.parts`).
 *
 * A write applies at once (`get` reads it back in the same step) and never
 * waits for a file: the renderer loads a part on first use, keeps the old one
 * drawn until the new one is ready, and names a part it cannot wear in the
 * play's problems and the observation. Nothing answers back into the step: a
 * game that wants a part ready before it is worn loads it first with
 * `ctx.assets.load(partId)` and reads the handle's state.
 *
 * Pure simulation state: no I/O, no three.js.
 */
import { PARTS_MAX_SLOTS, PART_SLOT_RE, type EntityV3, type PartSlot } from '@thirdlight/project-model';
import { isPlainObject } from '@thirdlight/shared';

/** Why a slot write was refused. */
export type PartWriteCode = 'entity_unknown' | 'part_no_rig' | 'part_slot' | 'part_unknown' | 'part_not_for_rig';

/**
 * `ctx.parts` — the parts a character wears (a chest, boots, a weapon): skinned meshes made for its model (the
 * rig), moved by its animator. A change shows once the part has loaded (the old part stays drawn until then, and
 * the animation never restarts); load a part ahead with `ctx.assets.load(partId)` to have it ready.
 */
export interface BehaviorParts {
  /**
   * Wear a part in a slot of an object (its model is the rig; the part's "Part for" names that model). True when
   * accepted (`get` reads it back at once); false and a warning in the play log when refused: an unknown object,
   * an object without a model, a slot name that is not an identifier (or past the slots an object may have), or an
   * asset that is not a part of this rig.
   * @graphNode Wear part
   * @graphLabel entityId object
   * @graphAsset assetId model
   */
  set(entityId: string, slot: string, assetId: string): boolean;
  /**
   * Empty a slot (the object wears nothing there). False and a warning in the play log for an unknown object, an
   * object without a model or a bad slot name.
   * @graphNode Take off part
   * @graphLabel entityId object
   */
  clear(entityId: string, slot: string): boolean;
  /**
   * The part worn in a slot now (what was last set, loaded or not), or null when the slot is empty or the object
   * unknown.
   * @graphPure
   * @graphNode Part worn
   * @graphLabel entityId object
   */
  get(entityId: string, slot: string): string | null;
  /**
   * Every slot of an object and the part worn in it (null: empty); empty for an unknown object.
   * @graphNode skip a map of slots; read one with Part worn
   */
  slots(entityId: string): Readonly<Record<string, string | null>>;
  /**
   * Many slot writes at once (a crowd dressed in one step; `assetId` null empties the slot), each checked as `set`
   * and `clear` check it. Returns how many were accepted.
   * @graphNode skip a list of writes; use Wear part in a loop
   */
  setMany(batch: readonly { readonly entityId: string; readonly slot: string; readonly assetId: string | null }[]): number;
}

/** The written slots by object, and a revision that moves with every change (the renderer reads them again then). */
export interface PartWrites {
  readonly revision: number;
  /** Slot → the part written there, over the object's authored slots. */
  readonly slots: ReadonlyMap<string, Readonly<Record<string, PartSlot>>>;
}

/** What the parts read of the runtime. */
export interface RuntimePartsHost {
  doc(id: string): EntityV3 | undefined;
  /** Every part the game ships with its rig (null: the host does not say; a part is then refused). */
  partRigs(): ReadonlyMap<string, string> | null;
  /** A refused write, for the play log. */
  warn(message: string): void;
  /** What an object wears changed. */
  wrote(id: string): void;
}

const NO_SLOTS: Readonly<Record<string, string | null>> = Object.freeze({});

/** The rig an object wears parts on (its model's asset), or null. */
function rigOf(doc: EntityV3): string | null {
  const model = (doc.components as unknown as { model?: { asset?: { assetId?: unknown } } }).model;
  return typeof model?.asset?.assetId === 'string' ? model.asset.assetId : null;
}

function authoredOf(doc: EntityV3): Readonly<Record<string, PartSlot>> | undefined {
  return (doc.components as unknown as { parts?: { slots?: Readonly<Record<string, PartSlot>> } }).parts?.slots;
}

/** A slot value as stored (`castShadow` only when off). */
const slotValue = (asset: string | null, castShadow: boolean): PartSlot => (castShadow ? { asset } : { asset, castShadow: false });

export class RuntimeParts implements PartWrites {
  private readonly written = new Map<string, Readonly<Record<string, PartSlot>>>();
  revision = 0;
  readonly api: BehaviorParts;

  constructor(private readonly host: RuntimePartsHost) {
    const parts = this;
    this.api = Object.freeze({
      set: (entityId: string, slot: string, assetId: string) => parts.scriptWrite('set', entityId, slot, assetId),
      clear: (entityId: string, slot: string) => parts.scriptWrite('clear', entityId, slot, null),
      get(entityId: string, slot: string): string | null {
        const doc = typeof entityId === 'string' ? parts.host.doc(entityId) : undefined;
        return doc === undefined || typeof slot !== 'string' ? null : (parts.worn(entityId, doc)?.[slot]?.asset ?? null);
      },
      slots(entityId: string): Readonly<Record<string, string | null>> {
        const doc = typeof entityId === 'string' ? parts.host.doc(entityId) : undefined;
        const worn = doc === undefined ? null : parts.worn(entityId, doc);
        if (worn === null) return NO_SLOTS;
        const out: Record<string, string | null> = {};
        for (const name of Object.keys(worn).sort()) out[name] = worn[name]!.asset;
        return Object.freeze(out);
      },
      setMany(batch: readonly { readonly entityId: string; readonly slot: string; readonly assetId: string | null }[]): number {
        if (!Array.isArray(batch)) {
          parts.host.warn('ctx.parts.setMany takes a list of { entityId, slot, assetId }');
          return 0;
        }
        let n = 0;
        for (const w of batch) {
          if (!isPlainObject(w)) continue;
          const assetId = w['assetId'];
          if (parts.scriptWrite(assetId === null ? 'clear' : 'set', w['entityId'] as string, w['slot'] as string, assetId as string | null)) n += 1;
        }
        return n;
      },
    });
  }

  get slots(): ReadonlyMap<string, Readonly<Record<string, PartSlot>>> {
    return this.written;
  }

  /** The slots an object wears now: authored, then written over (null: neither). */
  worn(id: string, doc: EntityV3): Readonly<Record<string, PartSlot>> | null {
    const authored = authoredOf(doc);
    const written = this.written.get(id);
    if (written === undefined) return authored ?? null;
    return authored === undefined ? written : { ...authored, ...written };
  }

  /** Why `asset` cannot be worn in `slot` of the object (null: it can; `asset` null empties the slot). */
  problem(id: string, doc: EntityV3 | undefined, slot: unknown, asset: unknown): { code: PartWriteCode; message: string } | null {
    if (doc === undefined) return { code: 'entity_unknown', message: `object "${String(id).slice(0, 64)}" is not loaded` };
    const rig = rigOf(doc);
    if (rig === null) return { code: 'part_no_rig', message: `object "${id}" has no model to wear parts on` };
    if (typeof slot !== 'string' || !PART_SLOT_RE.test(slot)) return { code: 'part_slot', message: `slot ${JSON.stringify(slot)?.slice(0, 40) ?? String(slot)} is not a slot name (a letter, then letters, digits or _; at most 32)` };
    const worn = this.worn(id, doc);
    if (worn?.[slot] === undefined && Object.keys(worn ?? {}).length >= PARTS_MAX_SLOTS) return { code: 'part_slot', message: `object "${id}" wears at most ${PARTS_MAX_SLOTS} slots` };
    if (asset === null) return null;
    if (typeof asset !== 'string') return { code: 'part_unknown', message: `slot "${slot}": a part is an asset id (a text), got ${typeof asset}` };
    const partFor = this.host.partRigs()?.get(asset);
    if (partFor === undefined) return { code: 'part_unknown', message: `"${asset.slice(0, 64)}" is not a part this game ships (its "Part for" names no model)` };
    if (partFor !== rig) return { code: 'part_not_for_rig', message: `"${asset.slice(0, 64)}" is a part of ${partFor}, not of object "${id}"'s model ${rig}` };
    return null;
  }

  private scriptWrite(op: 'set' | 'clear', entityId: unknown, slot: unknown, asset: unknown): boolean {
    const id = typeof entityId === 'string' ? entityId : String(entityId);
    const doc = typeof entityId === 'string' ? this.host.doc(entityId) : undefined;
    const problem = this.problem(id, doc, slot, op === 'clear' ? null : asset === null || asset === undefined ? undefined : asset);
    if (problem !== null) {
      this.host.warn(`ctx.parts.${op}("${id.slice(0, 64)}", ${JSON.stringify(slot)?.slice(0, 40) ?? String(slot)}): ${problem.message}`);
      return false;
    }
    const keep = this.worn(id, doc!)?.[slot as string]?.castShadow !== false;
    this.write(id, slot as string, slotValue(op === 'clear' ? null : (asset as string), keep));
    return true;
  }

  /** Put a checked value in a slot (null: back to the authored slot). */
  write(id: string, slot: string, value: PartSlot | null): void {
    const next: Record<string, PartSlot> = { ...(this.written.get(id) ?? {}) };
    if (value === null) delete next[slot];
    else next[slot] = slotValue(value.asset, value.castShadow !== false);
    if (Object.keys(next).length === 0) this.written.delete(id);
    else this.written.set(id, Object.freeze(next));
    this.revision += 1;
    this.host.wrote(id);
  }

  /** The written slots of one object for a save or the digest (slots in name order), or undefined. */
  saved(id: string): Readonly<Record<string, PartSlot>> | undefined {
    const w = this.written.get(id);
    if (w === undefined) return undefined;
    const out: Record<string, PartSlot> = {};
    for (const name of Object.keys(w).sort()) out[name] = { ...w[name]! };
    return out;
  }

  /** Why a save's written slots of an object cannot be restored (null: they can). */
  checkSaved(id: string, doc: EntityV3, v: unknown): string | null {
    if (!isPlainObject(v)) return `fields of "${id.slice(0, 64)}": parts is { slot: { asset, castShadow? } }`;
    for (const [slot, s] of Object.entries(v)) {
      if (!isPlainObject(s) || !('asset' in s) || Object.keys(s).some((k) => k !== 'asset' && k !== 'castShadow') || (s['castShadow'] !== undefined && s['castShadow'] !== false)) return `fields of "${id.slice(0, 64)}": parts.${slot.slice(0, 32)} is { asset, castShadow? }`;
      const problem = this.problem(id, doc, slot, s['asset']);
      if (problem !== null) return `fields of "${id.slice(0, 64)}": ${problem.message}`;
    }
    return null;
  }

  /** Objects left the game: their writes go with them. */
  removed(ids: ReadonlySet<string>): void {
    let changed = false;
    for (const id of ids) if (this.written.delete(id)) changed = true;
    if (changed) this.revision += 1;
  }

  /** Every object back to its authored slots. */
  clear(): void {
    if (this.written.size === 0) return;
    this.written.clear();
    this.revision += 1;
  }

  get size(): number {
    return this.written.size;
  }

  ids(): IterableIterator<string> {
    return this.written.keys();
  }
}
