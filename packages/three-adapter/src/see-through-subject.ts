/**
 * Whom see-through keeps in sight (and who presses into the interaction field): a view's subjects, as entities of the
 * scene, and how much room each takes where it stands.
 */
import * as THREE from 'three/webgpu';
import { controllerCapsuleOf, controllerCapsuleOffsetZ } from '@thirdlight/project-model';

import type { RenderGraph } from './render-graph';

const _box = new THREE.Box3();
const _part = new THREE.Box3();
const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();

/** Where a view finds its subjects: entities, through the engine's entity hierarchy. */
export interface SeeThroughEntities {
  /** An entity's world matrix into `out` (false: it is not realized). */
  matrix(id: string, out: THREE.Matrix4): boolean;
  /** What draws for the entity and for every entity below it (empty: nothing). */
  drawn(id: string): readonly THREE.Object3D[];
}

/** Whom a view is about when nobody names its subjects. */
export interface ViewTargets {
  /** The entity the camera follows (null: none). */
  cameraTarget(): string | null;
  /** What the cameras of the others follow who look at the same picture (players who are together on one screen). */
  targetsBeside?(): readonly string[];
}

/** A view's subjects: those named for it, else whom it is about. */
export function viewSubjects(view: ViewTargets, named: readonly string[] | null): readonly string[] {
  if (named !== null) return named;
  const target = view.cameraTarget();
  return [...(target !== null ? [target] : []), ...(view.targetsBeside?.() ?? [])];
}

/** The render graph's entities as a view's subjects (what the adapter hands its view). */
export function seeThroughEntitiesOf(graph: RenderGraph): SeeThroughEntities {
  return { matrix: (id, out) => graph.worldMatrixOf(id, out), drawn: (id) => graph.subtreeNodes(id) };
}

/** Where a subject stands: the middle of its body (world), its feet's height, its height and its body's radius. */
export interface SubjectExtent {
  readonly centre: THREE.Vector3;
  feet: number;
  height: number;
  radius: number;
}

/** The visible meshes below a subject's root as last walked, and how often they were read since. */
const sizing = new WeakMap<THREE.Object3D, { readonly meshes: THREE.Mesh[]; reads: number }>();
/** Reads of a subject's meshes before its nodes are walked again (what it puts on or hides sizes it that much later). */
const SIZING_READS = 15;

/**
 * The meshes that size a subject: every visible one below `root` (what is hidden, and what is no mesh, does not).
 * A character is a hundred nodes of bones round a handful of meshes, so the walk's answer is kept for a few reads.
 */
function sizingMeshes(root: THREE.Object3D): readonly THREE.Mesh[] {
  let s = sizing.get(root);
  if (s === undefined) sizing.set(root, (s = { meshes: [], reads: SIZING_READS }));
  if (s.meshes.length > 0 && s.reads < SIZING_READS) {
    s.reads += 1;
    return s.meshes;
  }
  s.reads = 0;
  const meshes = s.meshes;
  meshes.length = 0;
  root.traverseVisible((o) => {
    if ((o as THREE.Mesh).isMesh === true && (o as THREE.Mesh).geometry !== undefined) meshes.push(o as THREE.Mesh);
  });
  return meshes;
}

/**
 * A subject's extent: a character's controller capsule (its height, its
 * feet at the capsule's bottom; `matrix` is the entity's world matrix),
 * else the bounds of the visible meshes `drawn` for it and the entities
 * below it, else its origin with no height.
 */
export function subjectExtent(matrix: THREE.Matrix4, drawn: readonly THREE.Object3D[], components: unknown, out: SubjectExtent): void {
  const controller = (components as { controller?: unknown } | undefined)?.controller;
  if (controller !== undefined) {
    const cap = controllerCapsuleOf(controller);
    matrix.decompose(_v, _q, _s);
    const h = cap.height * Math.abs(_s.y);
    out.centre.set(cap.offset[0], cap.offset[1], controllerCapsuleOffsetZ(controller)).applyMatrix4(matrix);
    out.feet = out.centre.y - h / 2;
    out.height = h;
    out.radius = cap.radius * Math.max(Math.abs(_s.x), Math.abs(_s.z));
    return;
  }
  _box.makeEmpty();
  for (const root of drawn) {
    for (const o of sizingMeshes(root)) {
      const g = o.geometry;
      if (g.boundingBox === null) g.computeBoundingBox();
      if (g.boundingBox !== null && !g.boundingBox.isEmpty()) _box.union(_part.copy(g.boundingBox).applyMatrix4(o.matrixWorld));
    }
  }
  if (_box.isEmpty()) {
    out.centre.setFromMatrixPosition(matrix);
    out.feet = out.centre.y;
    out.height = 0;
    out.radius = 0;
    return;
  }
  _box.getCenter(out.centre);
  out.feet = _box.min.y;
  out.height = _box.max.y - _box.min.y;
  out.radius = Math.max(_box.max.x - _box.min.x, _box.max.z - _box.min.z) / 2;
}
