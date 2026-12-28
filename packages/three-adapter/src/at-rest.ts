/**
 * Placed models that no one marked static and nothing is known to move: most of a level.
 *
 * An author can say of an object that it never moves (`static`), and what is drawn of it is then merged by material
 * (`static-merge.ts`) and kept in the shadow maps of what stands (`shadow-casters.ts`). Few levels say it of all they
 * could. In Play and in an export a scene's model counts as static too when neither its own data nor that of anything
 * above it names a thing that moves it or may: no system of the engine, no script of its own, no animation
 * (`chainStandsAsPlaced`).
 *
 * That is a guess where the author's mark is a promise: another object's script can move anything. So the first time
 * one is moved from where it was placed it counts as what moves for good, before anything is drawn of it anew; the
 * shadow maps of what stands are told of the place it leaves. (Kept as static it would have them drawn again at each
 * step of it.) What reads the promise itself, the surface cache and the bakes, goes by the author's mark alone.
 */
import type * as THREE from 'three';

import { pageFlagOn } from '@thirdlight/shared';

import { chainStandsAsPlaced } from './entity-refs';
import type { RenderGraph } from './render-graph';
import { pageSearch } from './renderer-factory';
import { isStaticCaster } from './shadow-casters';
import { unmarkStatic } from './static-merge';

/** The page flag that leaves such models as they are (`?atRest=off`: a diagnostic comparison). */
export const AT_REST_URL_PARAM = 'atRest';

type Doc = { readonly id: string; readonly parentId?: string | null; readonly static?: boolean; readonly keepLoaded?: boolean; readonly components: unknown };

/** What the adapter does for the objects at rest. */
export interface AtRestHost {
  docOf(id: string): Doc | undefined;
  node(id: string): THREE.Object3D | undefined;
  /** A mesh that casts into the maps of what stands goes from where it is. */
  leaves(mesh: THREE.Object3D): void;
  /** What is below `root` is no longer static: it is grouped again, and casts as what moves does. */
  stirred(id: string, root: THREE.Object3D): void;
}

export class AtRest {
  /** The scene of each realized object the author did not mark (none for one spawned: it belongs to no scene). */
  private readonly scenes = new Map<string, string>();
  private readonly resting = new Set<string>();
  /** Those that were moved after all. */
  private readonly moved = new Set<string>();

  constructor(private readonly host: AtRestHost) {}

  /** An entity of the scene `sceneId` was realized. */
  realized(e: Doc, sceneId: string | null): void {
    if (sceneId !== null && e.static !== true) this.scenes.set(e.id, sceneId);
  }

  released(id: string): void {
    this.scenes.delete(id);
    this.resting.delete(id);
    this.moved.delete(id);
  }

  /** The scope to mark a model of `id` static in, which just came (undefined: it counts as what may move). */
  scopeFor(id: string): string | undefined {
    const scene = this.scenes.get(id);
    if (scene === undefined || this.moved.has(id)) return undefined;
    if ((this.host.docOf(id)?.components as { model?: unknown } | undefined)?.model === undefined || !chainStandsAsPlaced(id, (of) => this.host.docOf(of))) return undefined;
    this.resting.add(id);
    return scene;
  }

  /** `id`, placed before, is about to be placed elsewhere: its meshes still are where they were. */
  moves(id: string): void {
    if (!this.resting.delete(id)) return;
    this.moved.add(id);
    const root = this.host.node(id);
    if (root === undefined) return;
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh === true && isStaticCaster(o)) this.host.leaves(o);
    });
    unmarkStatic(root);
    this.host.stirred(id, root);
  }

  /** How many objects count as static by this now, and how many were moved after all. */
  counts(): { readonly resting: number; readonly moved: number } {
    return { resting: this.resting.size, moved: this.moved.size };
  }
}

/** The objects at rest of an adapter that merges what is static as it loads, which `graph` places (null: only what is marked counts as static). */
export function createAtRest(merges: boolean, graph: RenderGraph, host: Omit<AtRestHost, 'node'>): AtRest | null {
  if (!merges || !pageFlagOn(pageSearch(), AT_REST_URL_PARAM)) return null;
  const rest = new AtRest({ ...host, node: (id) => graph.node(id) });
  graph.onEntityMoved('before', (id) => rest.moves(id));
  return rest;
}
