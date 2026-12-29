/**
 * Objects say when they are changed, instead of being asked at every picture.
 *
 * A full level has thousands of objects, and nearly all of them are what they were in the picture before. Each lies
 * somewhere else in memory, so that reading one value of each costs more than all that is worked out from it. What is
 * drawn hangs on a few values three itself never writes: whether an object is shown, casts and receives shadows, its
 * order, what it draws and what it wears. three gives each of them to an object in its constructor, so a setter of the
 * class is asked for all of them; the values lie in the object as before.
 *
 * Where an object is, is written into its matrix in one place (the render graph's), which tells with {@link stirred}.
 *
 * Only those somebody keeps a record of are told of ({@link hearObject}), and what goes past this (a `mask` of its layers, a
 * hook) is for whoever keeps the record to look at now and then.
 */
import * as THREE from 'three';

/** Whoever keeps a record of objects. */
export interface ObjectReader {
  /** `o` is not what it was, or not where. */
  stirred(o: THREE.Object3D): void;
}

interface Heard {
  tlReader?: ObjectReader | null;
  tlVisible: unknown;
  tlCasts: unknown;
  tlReceives: unknown;
  tlOrder: unknown;
  tlGeometry: unknown;
  tlMaterial: unknown;
}

function tell(o: Heard): void {
  const reader = o.tlReader;
  if (reader !== undefined && reader !== null) reader.stirred(o as unknown as THREE.Object3D);
}

// (Each written out: a getter that finds its value by a name it was given is slow, and these are read more than anything.)
const ofObjects = {
  get visible(): unknown { return (this as unknown as Heard).tlVisible; },
  set visible(v: unknown) {
    const o = this as unknown as Heard;
    if (o.tlVisible === v) return;
    o.tlVisible = v;
    tell(o);
  },
  get castShadow(): unknown { return (this as unknown as Heard).tlCasts; },
  set castShadow(v: unknown) {
    const o = this as unknown as Heard;
    if (o.tlCasts === v) return;
    o.tlCasts = v;
    tell(o);
  },
  get receiveShadow(): unknown { return (this as unknown as Heard).tlReceives; },
  set receiveShadow(v: unknown) {
    const o = this as unknown as Heard;
    if (o.tlReceives === v) return;
    o.tlReceives = v;
    tell(o);
  },
  get renderOrder(): unknown { return (this as unknown as Heard).tlOrder; },
  set renderOrder(v: unknown) {
    const o = this as unknown as Heard;
    if (o.tlOrder === v) return;
    o.tlOrder = v;
    tell(o);
  },
};
const ofMeshes = {
  get geometry(): unknown { return (this as unknown as Heard).tlGeometry; },
  set geometry(v: unknown) {
    const o = this as unknown as Heard;
    if (o.tlGeometry === v) return;
    o.tlGeometry = v;
    tell(o);
  },
  get material(): unknown { return (this as unknown as Heard).tlMaterial; },
  set material(v: unknown) {
    const o = this as unknown as Heard;
    if (o.tlMaterial === v) return;
    o.tlMaterial = v;
    tell(o);
  },
};

let installed = false;

/** Have three's own classes tell. An object made before has its values itself, and tells nothing: whoever keeps a record asks {@link tells}. */
function install(): void {
  if (installed) return;
  installed = true;
  Object.defineProperties(THREE.Object3D.prototype, Object.getOwnPropertyDescriptors(ofObjects));
  Object.defineProperties(THREE.Mesh.prototype, Object.getOwnPropertyDescriptors(ofMeshes));
}
install();

/** Whether `o` tells of its changes. */
export function tells(o: THREE.Object3D): boolean {
  const h = o as unknown as Heard;
  return h.tlVisible !== undefined && h.tlMaterial !== undefined && h.tlGeometry !== undefined;
}

/** `reader` hears of `o` from now on (null: nobody does). False: somebody else does. */
export function hearObject(o: THREE.Object3D, reader: ObjectReader | null): boolean {
  const h = o as unknown as Heard;
  if (reader !== null && h.tlReader !== undefined && h.tlReader !== null && h.tlReader !== reader) return false;
  h.tlReader = reader;
  return true;
}

/** Whether `reader` hears of `o`. */
export function isHeardBy(o: THREE.Object3D, reader: ObjectReader): boolean {
  return (o as unknown as Heard).tlReader === reader;
}

/** `o` was written to by hand (its place in the world): whoever keeps a record of it hears of it. */
export function stirred(o: THREE.Object3D): void {
  tell(o as unknown as Heard);
}
