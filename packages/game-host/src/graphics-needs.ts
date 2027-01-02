/**
 * What there is in a game for the graphics settings to change (`GraphicsNeed`): the engine's menu leaves out those of
 * what is not there.
 *
 * It is read off the build (its materials, and what grows on its ground), the looks of the scenes read so far, what
 * stands in the scenes that are loaded, and the machine. What was there once counts from then on: a row that came
 * and went from one scene to the next would look like a fault.
 */
import { materialFamilyOf, voxelCoverTable, type GraphicsNeed, type MaterialDef } from '@thirdlight/project-model';
import type { Runtime } from '@thirdlight/runtime';

import type { GamePageManifest } from './game-content';
import { readOnce } from './read-once';

/** Part of a look: the project's, a scene's, a preset's or what a script laid over one. */
interface LookLike {
  readonly post?: unknown;
}
interface EntityLike {
  readonly components?: unknown;
}

export interface GraphicsNeedsSources {
  readonly manifest: Pick<GamePageManifest, 'materials' | 'environment'>;
  /** What the first scene holds. */
  readonly start: readonly EntityLike[];
  /** The looks of the scenes read so far. */
  readonly looks: ReadonlyMap<string, LookLike | null>;
  readonly runtime: () => Pick<Runtime, 'sceneSet' | 'readEnvironmentBlend'> | null;
  /** The page can take the whole screen and give it back. */
  readonly window?: () => boolean;
  /** The picture is drawn with WebGPU. */
  readonly webgpu: () => boolean;
  /** The project draws its pixels sharp (the player may turn it off). */
  readonly sharp: boolean;
  /** They are drawn sharp now. */
  readonly sharpNow: () => boolean;
}

/** The screen effects a setting of its own turns off. */
const EFFECTS = ['bloom', 'ssao', 'dof', 'vignette'] as const;
/** What stands in a scene, by the component that says so. */
const COMPONENTS: readonly (readonly [string, GraphicsNeed])[] = [
  ['voxelWorld', 'voxels'],
  ['fogVolume', 'fog'],
  ['fogBody', 'fog'],
  ['waterBody', 'water'],
];

function addLook(needs: Set<GraphicsNeed>, look: LookLike | null | undefined): void {
  const post = (look?.post ?? {}) as Readonly<Record<string, { readonly enabled?: unknown } | undefined>>;
  for (const effect of EFFECTS) if (post[effect]?.enabled === true) needs.add(effect).add('look');
  if (post['grading'] !== undefined || (post['antialias'] ?? 'none') !== 'none') needs.add('look');
}

/** What stands in a loaded scene. */
const needsOfScene = readOnce((entities: readonly EntityLike[]): ReadonlySet<GraphicsNeed> => {
  const needs = new Set<GraphicsNeed>();
  addEntities(needs, entities);
  return needs;
});

function addEntities(needs: Set<GraphicsNeed>, entities: readonly EntityLike[]): void {
  for (const { components } of entities) for (const [name, need] of COMPONENTS) if ((components as Readonly<Record<string, unknown>> | undefined)?.[name] !== undefined) needs.add(need);
}

/** What the build says, whatever scene plays. */
function needsOfBuild({ manifest, start, sharp }: GraphicsNeedsSources): Set<GraphicsNeed> {
  const needs = new Set<GraphicsNeed>();
  const materials = (manifest.materials ?? []) as readonly MaterialDef[];
  if (materials.some((m) => materialFamilyOf(m) === 'liquid')) needs.add('water');
  if (materials.some((m) => m.voxel?.use === 'gas')) needs.add('fog');
  if (voxelCoverTable(manifest as Parameters<typeof voxelCoverTable>[0]).materials.length > 0) needs.add('cover');
  if (sharp) needs.add('sharp');
  addLook(needs, manifest.environment);
  for (const p of manifest.environment?.presets ?? []) addLook(needs, p as LookLike);
  addEntities(needs, start);
  return needs;
}

/** What the game has a use for, whenever it is asked (the same set until it is another). */
export function graphicsNeeds(o: GraphicsNeedsSources): () => ReadonlySet<GraphicsNeed> {
  const seen = needsOfBuild(o);
  let read = '';
  let given: { readonly key: string; readonly needs: ReadonlySet<GraphicsNeed> } | null = null;
  return () => {
    const runtime = o.runtime();
    const scenes = runtime?.sceneSet?.();
    const over = runtime?.readEnvironmentBlend?.()?.overrides ?? {};
    const now = `${o.looks.size}|${scenes?.revision ?? ''}|${Object.keys(over).join()}`;
    if (now !== read) {
      read = now;
      for (const look of o.looks.values()) addLook(seen, look);
      for (const look of Object.values(over)) addLook(seen, look as LookLike);
      for (const batch of scenes?.batches ?? []) for (const need of needsOfScene(batch.entities)) seen.add(need);
      addEntities(seen, scenes?.spawned ?? []);
    }
    // What changes both ways: the machine's, and the player's own.
    const [window, webgpu, dense, sharp] = [o.window?.() === true, o.webgpu(), (globalThis.devicePixelRatio ?? 1) > 1, o.sharpNow()];
    const key = `${seen.size}|${window}|${webgpu}|${dense}|${sharp}`;
    if (given?.key !== key) given = { key, needs: new Set([...seen, ...(window ? (['window'] as const) : []), ...(webgpu ? (['webgpu'] as const) : []), ...(dense ? (['dense'] as const) : []), ...(sharp ? [] : (['smooth'] as const))]) };
    return given.needs;
  };
}
