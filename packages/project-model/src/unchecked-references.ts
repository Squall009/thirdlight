/**
 * What objects name of a project that no rule of the project checks.
 *
 * The rules read the objects a scene stores. A prefab's own objects, the
 * fields a placed copy changes in its parts, a texture an object gives a
 * graph material's parameter, a script's default asset and a sprite sheet's
 * images are read only where they are drawn or run: a project with such a gap
 * (a model's file deleted outside the editor) still opens and takes edits.
 *
 * A delete must not make the gap. It asks here with the content it would
 * leave, and refuses or keeps what is still named. The prefab objects go
 * through the scene's own reference rules, so a component's references count
 * in a prefab as they do in a scene.
 */
import { derivedOf } from './content-helpers';
import type { ModelErrorV3 } from './errors';
import { resolveMaterialInstances, type MaterialDef } from './materials';
import { createPrefabAssembler, type AssemblyEntity, type AssemblyPrefab } from './prefab-assembly';
import { isPrefabLink } from './prefab-links';
import { composeSceneV4, sceneReferenceRules } from './project-v4';
import { spriteSheetTextures } from './sprite-sheet';
import type { ContentCatalogV4, SceneV4 } from './types-v3';
import { withFound } from './validate';

/** Objects of prefabs as the objects of one scene, and the stored object (its JSON pointer) each came from. */
interface PrefabObjects {
  readonly scene: SceneV4;
  readonly from: readonly string[];
}

function asScene(objects: readonly { object: AssemblyEntity; from: string }[]): PrefabObjects {
  return { scene: { schemaVersion: 4, sceneId: 'prefab-objects', revision: 0, entities: objects.map((o) => o.object) } as unknown as SceneV4, from: objects.map((o) => o.from) };
}

const assemblerOf = (prefabs: readonly AssemblyPrefab[]): ReturnType<typeof createPrefabAssembler> => derivedOf(prefabs, 'unchecked-assembler', () => createPrefabAssembler(prefabs));

/** The parts of a copy that changes some of them, as it changes them (none: a copy that is its prefab as it is). */
function changedParts(copy: AssemblyEntity, from: string, prefabs: readonly AssemblyPrefab[]): { object: AssemblyEntity; from: string }[] {
  const link = (copy.components as { prefab?: unknown }).prefab;
  if (!isPrefabLink(link) || (link.overrides ?? []).length === 0) return [];
  return assemblerOf(prefabs)
    .assembleCopy(copy)
    .entities.map((object) => ({ object, from: `${from}/components/prefab` }));
}

/** Every object of every prefab, with the parts its nested copies change. */
function objectsOfPrefabs(prefabs: readonly AssemblyPrefab[]): PrefabObjects {
  return derivedOf(prefabs, 'unchecked-objects', () =>
    asScene(
      prefabs.flatMap((d, i) =>
        d.entities.flatMap((e, j) => {
          const from = `/prefabs/${i}/entities/${j}`;
          const object = { id: e.localId, components: e.components } as unknown as AssemblyEntity;
          return [{ object, from }, ...changedParts(object, from, prefabs)];
        }),
      ),
    ),
  );
}

const copiesOf = new WeakMap<object, { readonly prefabs: object; readonly objects: PrefabObjects }>();

/** The parts a scene's placed copies change (kept with the scene's objects and the prefabs: both are immutable values). */
function objectsOfCopies(scene: SceneV4, prefabs: readonly AssemblyPrefab[]): PrefabObjects {
  const hit = copiesOf.get(scene.entities);
  if (hit !== undefined && hit.prefabs === prefabs) return hit.objects;
  const objects = asScene(scene.entities.flatMap((e, i) => changedParts(e as unknown as AssemblyEntity, `/entities/${i}`, prefabs)));
  copiesOf.set(scene.entities, { prefabs, objects });
  return objects;
}

/** The references of one scene's objects that `content` lacks, by the rules a scene's own objects meet. */
function missingOf(objects: PrefabObjects, content: ContentCatalogV4): ModelErrorV3[] {
  if (objects.from.length === 0) return [];
  const all: ModelErrorV3[] = [];
  composeSceneV4(objects.scene, content, all);
  for (const rule of sceneReferenceRules(objects.scene, content)) all.push(...rule);
  return all.flatMap((e) => {
    const at = /^\/entities\/(\d+)(.*)$/.exec(e.path ?? '');
    return at === null || !e.code.endsWith('reference_missing') ? [] : [{ ...e, path: `${objects.from[Number(at[1])]!}${at[2]}` }];
  });
}

/** The textures an object's overrides give graph materials' texture parameters, by their path in the object. */
function* overrideTextures(components: object, textureKeys: ReadonlyMap<string, ReadonlySet<string>>): Generator<[path: string, id: string]> {
  const { materialParams } = components as { materialParams?: Readonly<Record<string, Readonly<Record<string, unknown>>>> };
  for (const [material, values] of Object.entries(materialParams ?? {})) {
    for (const [key, v] of Object.entries(values)) if (typeof v === 'string' && v !== '' && textureKeys.get(material)?.has(key) === true) yield [`/components/materialParams/${material}/${key}`, v];
  }
}

/**
 * The references described above that `content` has nothing for, each as the
 * error a rule would give (`found`: the id it misses). `prefabs`: the ones
 * the scenes' copies are made of, when `content` lacks some of them.
 */
export function uncheckedReferenceErrors(scenes: readonly SceneV4[], content: ContentCatalogV4, prefabs: ContentCatalogV4['prefabs'] = content.prefabs): ModelErrorV3[] {
  const made = (prefabs ?? []) as unknown as readonly AssemblyPrefab[];
  const own = objectsOfPrefabs((content.prefabs ?? []) as unknown as readonly AssemblyPrefab[]);
  const errors: ModelErrorV3[] = missingOf(own, content).map((e) => ({ ...e, document: 'content', sceneId: undefined }) as ModelErrorV3);
  const inScene = (sceneId: string, e: ModelErrorV3): ModelErrorV3 => ({ ...e, document: 'scene', sceneId }) as ModelErrorV3;
  for (const s of scenes) for (const e of missingOf(objectsOfCopies(s, made), content)) errors.push(inScene(s.sceneId, e));

  const assets = derivedOf(content.assets, 'unchecked-ids', () => new Set(content.assets.map((a) => a.assetId)));
  const missing = (path: string, id: string, message: string): ModelErrorV3 => withFound({ code: 'asset_reference_missing', path, document: 'content', message, expected: 'an assetId of this project' }, id) as ModelErrorV3;
  const materials = (content.materials ?? []) as MaterialDef[];
  const textureKeys = derivedOf(materials, 'unchecked-texture-keys', () => new Map(resolveMaterialInstances(materials).map((m) => [m.materialId, new Set((m.parameters ?? []).filter((p) => p.type === 'texture').map((p) => p.key))])));
  const overridden = (objects: readonly { readonly components: object }[], from: (i: number) => string): ModelErrorV3[] =>
    objects.flatMap((o, i) => [...overrideTextures(o.components, textureKeys)].filter(([, id]) => !assets.has(id)).map(([path, id]) => missing(`${from(i)}${path}`, id, "an object gives a material's texture parameter a texture this project does not have")));
  errors.push(...overridden(own.scene.entities, (i) => own.from[i]!));
  for (const s of scenes) {
    const copies = objectsOfCopies(s, made);
    for (const e of [...overridden(s.entities, (i) => `/entities/${i}`), ...overridden(copies.scene.entities, (i) => copies.from[i]!)]) errors.push(inScene(s.sceneId, e));
  }
  content.behaviors.forEach((b, i) =>
    b.declaration.properties.forEach((p, j) => {
      if (p.type === 'assetRef' && typeof p.default === 'string' && p.default !== '' && !assets.has(p.default)) errors.push(missing(`/behaviors/${i}/declaration/properties/${j}/default`, p.default, "a script property's default asset is not in this project"));
    }),
  );
  (content.spriteSheets ?? []).forEach((s, i) => {
    for (const id of spriteSheetTextures(s)) if (!assets.has(id)) errors.push(missing(`/spriteSheets/${i}`, id, 'a sprite sheet names an image this project does not have'));
  });
  return errors;
}
