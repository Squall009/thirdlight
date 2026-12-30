/**
 * Geometries say when something of them changed, instead of being asked at every picture.
 *
 * Whether a draw's buffers were written or replaced hangs on some ten objects that lie apart in memory (the geometry,
 * its list of attributes, each attribute and its data), and a full level has a thousand geometries: looking at all of
 * them costs more than any other question a settled draw is asked. three marks a write in one place, the setter
 * `needsUpdate`, and gives a geometry its attributes, its index and the part of it that is drawn by four methods. Told
 * there, whoever keeps a look at a geometry has nothing to read until something happened to it, and whoever has a
 * thousand of them goes through those alone that were told ({@link GeometryReader.lists}).
 *
 * What goes past those (a `version` raised by hand, an attribute put into `geometry.attributes` itself, a `drawRange`
 * written by hand) is not told: the engine does it to no geometry that is drawn, but for the ranges some draws choose
 * for each pass, and who keeps a look reads all of it now and then for code that does.
 */
import * as THREE from 'three';

/** Whoever keeps a look at a geometry: `told` once something of it may be another. */
export interface GeometryReader {
  told: boolean;
  /** Where it is put once it is told (null: nowhere). Who has one there looks at it, and takes it out when it is told no more. */
  lists: Set<GeometryReader>[] | null;
}

/** An attribute, or the interleaved data of several, and who is to hear of its writes. */
interface Heard {
  tlReaders?: WeakRef<GeometryReader>[];
  /** As many readers as there may be before those that are gone are left out. */
  tlSweepAt?: number;
}

/** So many readers a buffer has before those gone are looked for (a pool's buffer has one for each geometry in it). */
const SWEEP = 16;

const geometries = new WeakMap<THREE.BufferGeometry, GeometryReader>();
let installed = false;

function tell(of: Heard): void {
  const readers = of.tlReaders;
  if (readers === undefined) return;
  for (let i = 0; i < readers.length; i += 1) {
    const reader = readers[i]!.deref();
    if (reader !== undefined) hear(reader);
  }
}

function hear(reader: GeometryReader): void {
  // (Told before, and not looked at since: it is in all of its lists.)
  if (reader.told) return;
  reader.told = true;
  if (reader.lists !== null) for (const list of reader.lists) list.add(reader);
}

/** From now on `reader` is put into `list` once it is told; at once if it was, and nobody looked at it since. */
export function listNews(reader: GeometryReader, list: Set<GeometryReader>): void {
  (reader.lists ??= []).push(list);
  if (reader.told) list.add(reader);
}

/** `reader` is put into `list` no more. */
export function listNoNews(reader: GeometryReader, list: Set<GeometryReader>): void {
  const others = (reader.lists ?? []).filter((l) => l !== list);
  reader.lists = others.length > 0 ? others : null;
  list.delete(reader);
}

/** Have three's own methods tell. */
function install(): void {
  if (installed) return;
  installed = true;
  for (const { prototype } of [THREE.BufferAttribute, THREE.InterleavedBuffer]) {
    const { set } = Object.getOwnPropertyDescriptor(prototype, 'needsUpdate')!;
    Object.defineProperty(prototype, 'needsUpdate', {
      configurable: true,
      set(this: Heard, value: boolean) {
        set!.call(this, value);
        tell(this);
      },
    });
  }
  const of = THREE.BufferGeometry.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const name of ['setAttribute', 'deleteAttribute', 'setIndex', 'setDrawRange']) {
    const was = of[name]!;
    of[name] = function (this: THREE.BufferGeometry, ...a: unknown[]) {
      const reader = geometries.get(this);
      if (reader !== undefined) hear(reader);
      return was.apply(this, a);
    };
  }
}

/** `reader` is told from now on when `geometry` is given another attribute or index, or another part of it is to be drawn. */
export function hearGeometry(geometry: THREE.BufferGeometry, reader: GeometryReader): void {
  install();
  geometries.set(geometry, reader);
}

/** `reader` is told from now on when `buffer` (an attribute's, or an index) is written. */
export function hearWrites(buffer: THREE.BufferAttribute | THREE.InterleavedBuffer, reader: GeometryReader, ref: WeakRef<GeometryReader>): void {
  install();
  const of = buffer as Heard;
  const readers = (of.tlReaders ??= []);
  for (let i = 0; i < readers.length; i += 1) if (readers[i] === ref) return;
  readers.push(ref);
  if (readers.length < (of.tlSweepAt ?? SWEEP)) return;
  of.tlReaders = readers.filter((r) => r.deref() !== undefined);
  of.tlSweepAt = Math.max(SWEEP, 2 * of.tlReaders.length);
}
