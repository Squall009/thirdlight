/**
 * A WeakMap that keeps its values on the keys, for the tables in which three keeps what it holds for each object.
 *
 * three has one WeakMap for everything its backend knows (attributes, textures, bindings, bind groups, pipelines,
 * render objects, each list of compute passes it is handed) and one for each part of the renderer. In a large scene
 * the first has tens of thousands of entries and the next ones thousands, and some of them come and go in every frame.
 * V8 puts such a table in order inside the call that adds one more, each time a third of what it held has gone, and
 * that call takes as long as reading the whole table does: one frame in some seconds of play stood still for 18 to
 * 29 ms. A property is found without a table, and goes with its object.
 *
 * A key that takes no property (a frozen object) is kept in a WeakMap after all. An object made with another as its
 * prototype (`Object.create(geometry)`) would read the other's value as its own, so what is kept says whose it is;
 * where one property would have to serve two (a proxy and what it stands for), the second is kept in the WeakMap.
 */

/** What is on a key: whose it is (null: deleted), and its value. */
interface Slot<V> {
  of: object | null;
  value: V | undefined;
}

export class ValuesOnKeys<V> {
  private readonly at: symbol = Symbol('value');

  /** `rest`: what is known already, and where the keys go that take no property. */
  constructor(private readonly rest: WeakMap<object, V> = new WeakMap()) {}

  get(key: object): V | undefined {
    const slot = this.slotOn(key);
    return slot !== undefined && slot.of === key ? slot.value : this.rest.get(key);
  }

  set(key: object, value: V): this {
    const slot = this.slotOn(key);
    if (slot !== undefined && slot.of === key) slot.value = value;
    else if (this.rest.has(key) || !Object.isExtensible(key)) this.rest.set(key, value);
    else if (!Object.hasOwn(key, this.at)) Object.defineProperty(key, this.at, { value: { of: key, value } satisfies Slot<V> });
    else if (slot!.of === null) {
      slot!.of = key;
      slot!.value = value;
    } else this.rest.set(key, value);
    return this;
  }

  has(key: object): boolean {
    const slot = this.slotOn(key);
    return (slot !== undefined && slot.of === key) || this.rest.has(key);
  }

  delete(key: object): boolean {
    const slot = this.slotOn(key);
    if (slot === undefined || slot.of !== key) return this.rest.delete(key);
    slot.of = null;
    slot.value = undefined;
    return true;
  }

  /** (A WeakMap is asked for no object at all now and then, and says that it has none.) */
  private slotOn(key: object | null | undefined): Slot<V> | undefined {
    return (key as { readonly [at: symbol]: Slot<V> | undefined } | null | undefined)?.[this.at];
  }
}

/** The parts of three's renderer that have such a table, and its name there. */
const TABLES = [
  ['backend', 'data'],
  ['_attributes', 'data'],
  ['_bindings', 'data'],
  ['_geometries', 'data'],
  ['_geometries', 'attributeCall'],
  ['_nodes', 'data'],
  ['_pipelines', 'data'],
  ['_textures', 'data'],
  ['info', 'memoryMap'],
] as const;

/** Have a renderer that is ready keep them on the objects from now on. Returns how many (a three that has another way for one keeps it). */
export function installValuesOnKeys(renderer: object): number {
  let n = 0;
  for (const [part, name] of TABLES) {
    const owner = (renderer as Record<string, Record<string, unknown> | null | undefined>)[part];
    const table = owner?.[name];
    if (!(table instanceof WeakMap)) continue;
    owner![name] = new ValuesOnKeys(table);
    n += 1;
  }
  return n;
}
