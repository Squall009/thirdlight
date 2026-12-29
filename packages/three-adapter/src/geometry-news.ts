/**
 * Geometries say when something of them changed, instead of being asked at every picture.
 *
 * Whether a draw's buffers were written or replaced hangs on some ten objects that lie apart in memory (the geometry,
 * its list of attributes, each attribute and its data), and a full level has a thousand geometries: looking at all of
 * them costs more than any other question a settled draw is asked. three marks a write in one place, the setter
 * `needsUpdate`, and gives a geometry its attributes and its index by three methods. Told there, whoever keeps a look at
 * a geometry has nothing to read until something happened to it.
 *
 * What goes past those (a `version` raised by hand, an attribute put into `geometry.attributes` itself, another
 * `drawRange` object) is not told: the engine does none of it to a geometry that is drawn, and who keeps a look reads
 * all of it now and then for code that does.
 */
import * as THREE from 'three';

/** Whoever keeps a look at a geometry: `told` once something of it may be another. */
export interface GeometryReader {
  told: boolean;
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
    if (reader !== undefined) reader.told = true;
  }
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
  for (const name of ['setAttribute', 'deleteAttribute', 'setIndex']) {
    const was = of[name]!;
    of[name] = function (this: THREE.BufferGeometry, ...a: unknown[]) {
      const reader = geometries.get(this);
      if (reader !== undefined) reader.told = true;
      return was.apply(this, a);
    };
  }
}

/** `reader` is told from now on when `geometry` is given another attribute or index. */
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
