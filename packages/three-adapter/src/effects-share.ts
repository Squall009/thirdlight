/**
 * Effect draws that share their programs.
 *
 * three finds a built program by its material's nodes (by their ids), so a
 * draw that makes its own nodes builds its own program, though another play
 * of the same effect already draws with the very same shader: a spell cast
 * by a crowd held the page for a second. Here the nodes of a draw are made
 * once per **shape** (what its shader is written from: orientation, blend,
 * shading) and everything that differs between two draws is read from the
 * object drawn: its particles are attributes of its geometry (or lie in the
 * one buffer of all plays, from a place of its own on), its numbers
 * sit in {@link EffectDrawValues}, its texture in its material's table.
 */
import * as THREE from 'three';
import * as TSLTyped from 'three/tsl';

import { GPU_STATE_FIELDS, storedField } from './effects-gpu-particle';
import type { N } from './effects-tsl';
import { drawThroughBank, GraphBank } from './graph-share';

const TSL: N = TSLTyped;

/**
 * Per-instance particle data for the vertex stage: vec4 nodes (a dead slot of the GPU's has size 0). `sizeRot` is its
 * size, its initial size, its rotation (degrees) and the random number (0–1) it was born with.
 */
export interface ParticleData {
  posAge: N;
  velLife: N;
  color: N;
  sizeRot: N;
}

/** The particles of one source, as the buffers its draws read. */
export type ParticleAttributes = { readonly [K in keyof ParticleData]: THREE.BufferAttribute };

/** Particles read where the graphics card's passes left them: the buffer they are in, and the one of their order (null: as they lie), each from `first` on. */
export interface StoredParticles {
  readonly state: { readonly node: N; readonly first: number };
  readonly order: { readonly node: N; readonly first: number } | null;
}

/** Which buffers `p` is read from, as part of a shape's name: two draws share nodes that read the same ones. */
export const storedKey = (p: StoredParticles): string => `${p.state.node.id}|${p.order?.node.id ?? '-'}`;

const ATTRIBUTE_NAMES: { readonly [K in keyof ParticleData]: string } = { posAge: 'fxPosAge', velLife: 'fxVelLife', color: 'fxColor', sizeRot: 'fxSizeRot' };
const FIELDS = Object.keys(ATTRIBUTE_NAMES) as (keyof ParticleData)[];

/**
 * A copy of `shape` drawn once a particle, with their attributes on it (`from` null: its nodes read storage). Its geometry holds how many are drawn: three takes a mesh with a count of
 * its own for one of a kind and builds it a program no other mesh shares, again each time the count passes one.
 */
export function particleGeometry(shape: THREE.BufferGeometry, from: ParticleAttributes | null): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  THREE.BufferGeometry.prototype.copy.call(g, shape);
  if (from !== null) for (const k of FIELDS) g.setAttribute(ATTRIBUTE_NAMES[k], from[k]);
  g.instanceCount = 0;
  return g;
}

/**
 * Take them off again (a kept material's render object holds a geometry past its end: not the particles' memory with it).
 * One empty particle stands in for each: a program is built over several frames, and one still being built for this
 * draw when it ends would find an attribute its shader reads gone, and fail for every draw that shares it.
 */
export function takeParticles(geometry: THREE.BufferGeometry): void {
  for (const k of FIELDS) geometry.setAttribute(ATTRIBUTE_NAMES[k], new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
}

/** The particles of whichever object is drawn. */
export function particleNodes(): ParticleData {
  const read = (k: keyof ParticleData): N => TSL.attribute(ATTRIBUTE_NAMES[k], 'vec4');
  return { posAge: read('posAge'), velLife: read('velLife'), color: read('color'), sizeRot: read('sizeRot') };
}

/** The particles of whichever object is drawn, from the buffers `from` names; where in them they begin is the object's own ({@link EffectDrawValues}). A dead one has size 0. */
export function storedParticleNodes(from: StoredParticles): ParticleData {
  const { state, order } = from;
  const first = drawValue(0, (v) => v.first, 'uint');
  const own = order === null ? TSL.instanceIndex : order.node.element(drawValue(0, (v) => v.firstOfOrder, 'uint').add(TSL.instanceIndex));
  return storedParticle(state.node, first.add(own));
}

/** The particle in place `at` of the buffer `state`. A dead one has size 0, and so has one that is not `there` (absent: it is). */
export function storedParticle(state: N, at: N, there: N | null = null): ParticleData {
  const field = (k: number): N => storedField(state, at, k);
  const size = field(GPU_STATE_FIELDS.sizeRot);
  const born = field(GPU_STATE_FIELDS.massRand);
  const alive = born.z.greaterThan(0.5);
  return {
    posAge: field(GPU_STATE_FIELDS.posAge),
    velLife: field(GPU_STATE_FIELDS.velLife),
    color: field(GPU_STATE_FIELDS.color),
    sizeRot: TSL.vec4(TSL.select(there === null ? alive : alive.and(there), size.x, TSL.float(0)), size.y, size.z, born.y),
  };
}

/** `d` as a pixel reads it: of the particle its vertices are of. (An attribute is handed on by itself; from storage each pixel would read it.) */
export function particleInPixels(d: ParticleData): ParticleData {
  return { posAge: TSL.varying(d.posAge), velLife: TSL.varying(d.velLife), color: TSL.varying(d.color), sizeRot: TSL.varying(d.sizeRot) };
}

/** What one draw gives the nodes it shares. */
export class EffectDrawValues {
  /** Local → world of a local-space system. */
  readonly origin = new THREE.Matrix4();
  readonly axis = new THREE.Vector3(0, 1, 0);
  soft = 0.25;
  /** Where its particles begin, and their order, where they are read from storage. */
  first = 0;
  firstOfOrder = 0;
  /** A flipbook's columns, rows and frames a second. */
  readonly flipbook = new THREE.Vector3(1, 1, 0);
  /** A moving mesh's beat: how far into this one, how far through its round (both 0–1), how far it goes, how much it glides (effects-mesh-motion.ts). */
  readonly beat = new THREE.Vector4(0, 0, 1, 0);
  /** The beat a frame back (motion vectors). */
  readonly beatBefore = new THREE.Vector4(0, 0, 1, 0);
  /** A moving mesh's body: half its width, its nose (+Z) and its tail. */
  readonly body = new THREE.Vector3(1, 1, -1);
}

const values = new WeakMap<THREE.Object3D, EffectDrawValues>();

/** The values `object` draws with from now. */
export function setDrawValues(object: THREE.Object3D, v: EffectDrawValues): void {
  values.set(object, v);
}

/** A uniform holding what `read` takes from the drawn object's values. */
export function drawValue<T>(initial: T, read: (v: EffectDrawValues) => T, type?: 'uint'): N {
  return TSL.uniform(initial, type).onObjectUpdate(({ object }: { object?: THREE.Object3D | null }) => {
    const v = object ? values.get(object) : undefined;
    return v === undefined ? undefined : read(v);
  });
}

/** The nodes of one shape, as they go on a material (null: the material's own). */
export interface EffectDrawNodes {
  readonly position: N;
  readonly normal: N;
  readonly color: N;
  readonly opacity: N;
  /** The particle's centre in world space (null: each vertex where it is). */
  readonly centre: N;
  /** The texture's slot (null: none read). */
  readonly bank: GraphBank | null;
}

/** Dress `material` in a shape's nodes, reading `texture`. */
export function dressEffect(material: THREE.Material, nodes: EffectDrawNodes, texture: THREE.Texture): void {
  const m = material as unknown as { positionNode: N; normalNode: N; colorNode: N; opacityNode: N };
  if (nodes.position !== null) m.positionNode = nodes.position;
  if (nodes.normal !== null) m.normalNode = nodes.normal;
  m.colorNode = nodes.color;
  m.opacityNode = nodes.opacity;
  if (nodes.bank !== null) drawThroughBank(material, nodes.bank, [texture]);
}

/** The shapes an effect player's draws have taken. */
export class EffectShapes {
  private readonly nodes = new Map<string, EffectDrawNodes>();
  private readonly kept = new Map<string, THREE.Material>();

  /** Shapes made (diagnostics, tests). */
  get size(): number {
    return this.nodes.size;
  }

  /** The nodes of `shape`, made the first time. */
  get(shape: string, make: () => EffectDrawNodes): EffectDrawNodes {
    let n = this.nodes.get(shape);
    if (n === undefined) this.nodes.set(shape, (n = make()));
    return n;
  }

  /**
   * A draw of `shape` ends and its `material` with it. three drops a program with the last material drawn through
   * it, and a shape's plays come and go, so the first material drawn of each shape stays.
   */
  retire(shape: string | null, material: THREE.Material, drawn: boolean): void {
    if (shape !== null && drawn && !this.kept.has(shape)) this.kept.set(shape, material);
    else material.dispose();
  }

  /** Let the kept programs go (the renderer they were built for is gone). */
  release(): void {
    for (const m of this.kept.values()) m.dispose();
    this.kept.clear();
  }

  dispose(): void {
    this.release();
    this.nodes.clear();
  }
}
