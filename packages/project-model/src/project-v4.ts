/**
 * The v4 project — several scenes, one file each — and the
 * pure v3 → v4 migration.
 *
 * Layout (storage v4, workspace `store-v4.ts`): `project.json` (manifest
 * schemaVersion `PROJECT_SCHEMA_VERSION`; the loader upgrades a 6 or a 7
 * before validating and refuses older ones), `content.json` (the project-wide
 * content block: settings, trust, tags, startScenes…; resources such as
 * prefabs, materials and behaviors are files of their own and an asset with a
 * file has a sidecar; the workspace folds them back into the block before it
 * reaches this module) and one v4 scene file each. This module holds the rules that
 * span documents:
 *
 * - scene ids are unique; entity ids are unique across the whole project;
 * - the scene index and the scene files match one to one;
 * - `startScenes` name existing scenes; lights, cameras and the player belong
 *   to any scene (each scene's own limits apply), and where the player and
 *   the cameras are is checked when the game starts (`play-checks.ts`), not
 *   per edit;
 * - the shell's listed scenes, scene transitions and building interiors name
 *   existing scenes, and a spawn sits in the scene it starts or loads (or its
 *   own);
 * - every scene's asset, cue, tag and behavior references resolve against
 *   the content block (the v3 per-scene cross-block rules, reused).
 *
 * v4 has no level bounds or kill height: rules like these are a game's own
 * logic (scripts). Pure: no I/O.
 */

import type { ScatterRule } from './scatter';
import { composeContentChecks, composeV3 } from './project-v3';
import { derivedOf } from './content-helpers';
import { validateContentV4, arrayTextureIds, TEXTURE_ARRAY_KIND } from './content';
import { countsOfComponents, EMPTY_COUNTS, sceneCountErrors, validateSceneV4, type EntityV3Counts } from './scene-v3';
import { sceneObjectsAssembled, type AssemblyEntity } from './prefab-assembly';
import { isPrefabLink } from './prefab-links';
import { ID_RE_V2, colliderShapeParts, physicsRotationErrors, physicsScaleErrors } from './components';
import { physicsBodyShapeProblem } from './physics-body';
import { fail, fieldMissing, fieldType, fieldValue, isPlainObject, isValidName, pointerSegment, unexpectedField, withFound } from './validate';
import type { ModelErrorV3, ModelResultV3 } from './errors';
import type { Manifest as M1Manifest } from './types';
import type { AssetRecordV3, ContentCatalogV3, ContentCatalogV4, SceneEntityV3, SceneV3, SceneV4 } from './types-v3';
import type { PartsComponent } from './parts';
import { isFolderEntity } from './types-v3';
import { materialOverrideErrors, resolveMaterial } from './materials';
import { resolvedVoxelParts, type BindableMaterial } from './voxel-materials';
import { behaviorGroupErrors } from './modes';
import { effectComponentErrors } from './effects';
import { animatorFamily } from './animator';
import { PROJECT_SCHEMA_VERSION, isRefusedProjectSchemaVersion, isUpgradedProjectSchemaVersion, refusedProjectSchemaMessage } from './project-schema';
import { nextFreeEntityIdOf } from './entity-ids';
import { upgradeSceneModel } from './upgrade-scene-model';
import { RECORDED_SCHEMA_8_STEPS, SCHEMA_8_STEPS, upgradeToSchema8, type Schema8Step } from './upgrade-schema-8';

/**
 * `project.json` — scenes are the files in `scenes/`. Its schemaVersion is
 * `PROJECT_SCHEMA_VERSION` (`project-schema.ts`: the loader upgrades a 6 or
 * a 7 before validating and refuses older formats).
 */
export interface ProjectManifestV2 {
  schemaVersion: typeof PROJECT_SCHEMA_VERSION;
  engineVersion: string;
  id: string;
  name: string;
  createdAt: string;
  /**
   * The open-time data upgrades this project has had (ids, ascending; absent = none). An upgrade that rewrites
   * data whose old and new meanings look alike (paint channels) runs once, recorded here, rather than being
   * re-derived from what the data looks like at every open.
   */
  upgrades?: string[];
}

const MANIFEST_V2_FIELDS = ['schemaVersion', 'engineVersion', 'id', 'name', 'createdAt'] as const;
const MANIFEST_V2_OPTIONAL = ['upgrades'] as const;
const UTC_SECONDS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

export function validateManifestV2Project(doc: unknown): ModelResultV3<ProjectManifestV2> {
  if (!isPlainObject(doc)) return fail([fieldType('', doc, 'object')]);
  const errors: ModelErrorV3[] = [];
  if (doc['schemaVersion'] !== PROJECT_SCHEMA_VERSION) {
    const newer = Number(doc['schemaVersion']) > PROJECT_SCHEMA_VERSION;
    errors.push(
      isUpgradedProjectSchemaVersion(doc['schemaVersion'])
        ? fieldValue('/schemaVersion', doc['schemaVersion'], String(PROJECT_SCHEMA_VERSION), `a schemaVersion ${String(doc['schemaVersion'])} project is upgraded by the loader before it is validated (upgradeSceneModel, upgradeToSchema8)`)
        : isRefusedProjectSchemaVersion(doc['schemaVersion'])
          ? fieldValue('/schemaVersion', doc['schemaVersion'], String(PROJECT_SCHEMA_VERSION), refusedProjectSchemaMessage(doc['schemaVersion']))
          : fieldValue('/schemaVersion', doc['schemaVersion'], String(PROJECT_SCHEMA_VERSION), newer ? `project format ${String(doc['schemaVersion'])} is newer than this engine reads (${PROJECT_SCHEMA_VERSION})` : `a v4 project manifest has schemaVersion ${PROJECT_SCHEMA_VERSION}`),
    );
  }
  for (const k of MANIFEST_V2_FIELDS) if (doc[k] === undefined) errors.push(fieldMissing(`/${k}`, k));
  for (const k of Object.keys(doc)) {
    if (!(MANIFEST_V2_FIELDS as readonly string[]).includes(k) && !(MANIFEST_V2_OPTIONAL as readonly string[]).includes(k)) errors.push(unexpectedField(`/${pointerSegment(k)}`, k, [...MANIFEST_V2_FIELDS, ...MANIFEST_V2_OPTIONAL.map((o) => `${o} (optional)`)].join(', ')));
  }
  const id = doc['id'];
  if (id !== undefined && (typeof id !== 'string' || !ID_RE_V2.test(id))) errors.push(fieldValue('/id', id, 'project id syntax', 'the project id uses the id syntax'));
  const name = doc['name'];
  if (name !== undefined && (typeof name !== 'string' || !isValidName(name))) errors.push(fieldValue('/name', name, '1-128 chars, no control characters', 'project name'));
  const ev = doc['engineVersion'];
  if (ev !== undefined && typeof ev !== 'string') errors.push(fieldType('/engineVersion', ev, 'string'));
  const at = doc['createdAt'];
  if (at !== undefined && (typeof at !== 'string' || !UTC_SECONDS_RE.test(at))) errors.push(fieldValue('/createdAt', at, 'YYYY-MM-DDTHH:MM:SSZ', 'createdAt is a UTC second'));
  const up = doc['upgrades'];
  if (up !== undefined && (!Array.isArray(up) || up.some((u) => typeof u !== 'string' || !ID_RE_V2.test(u)) || new Set(up).size !== up.length)) {
    errors.push(fieldValue('/upgrades', up, 'distinct upgrade ids', 'the open upgrades the project has had'));
  }
  if (errors.length > 0) return fail(errors);
  const upgrades = Array.isArray(up) && up.length > 0 ? [...(up as string[])].sort() : undefined;
  return {
    ok: true,
    normalized: { schemaVersion: PROJECT_SCHEMA_VERSION, engineVersion: ev as string, id: id as string, name: name as string, createdAt: at as string, ...(upgrades !== undefined ? { upgrades } : {}) },
  };
}

/** A whole v4 project in memory. */
export interface ProjectV4 {
  manifest: ProjectManifestV2;
  content: ContentCatalogV4;
  /** In a stable order (scene id, ascending). */
  scenes: SceneV4[];
}

function sceneError(sceneId: string, e: ModelErrorV3): ModelErrorV3 {
  return { ...e, document: 'scene', sceneId } as ModelErrorV3;
}

function projectError(path: string, code: ModelErrorV3['code'], message: string, expected: string, extra: Partial<ModelErrorV3> = {}, found?: unknown): ModelErrorV3 {
  const e = { code, path, message, expected, ...extra } as ModelErrorV3;
  return found === undefined ? e : withFound(e, found);
}

/**
 * The cross-document v4 rules over already-validated documents. Errors carry
 * `document` and, for scene errors, `sceneId`.
 *
 * A scene's own part of each rule is kept with the scene and the content
 * sections it read (documents are immutable values): a command that edits
 * one scene, or content the scenes do not name, composes the others from
 * what they gave before. The errors come in the same order either way.
 */
export function composeV4(
  scenes: readonly SceneV4[],
  content: ContentCatalogV4,
  errors: ModelErrorV3[],
  /** The project revision (the highest file revision); asset versions must not be newer. */
  projectRevision: number = Number.MAX_SAFE_INTEGER,
): void {
  const sceneIds = new Set<string>();
  for (const s of scenes) {
    if (sceneIds.has(s.sceneId)) errors.push(projectError('/sceneId', 'id_duplicate', 'two scene files use the same scene id', 'unique scene ids', { document: 'scene', sceneId: s.sceneId } as never, s.sceneId));
    sceneIds.add(s.sceneId);
  }

  // Entity ids are unique across the project.
  errors.push(...entityIdErrors(scenes));
  // An entity and its scene by id (made when a rule needs it: spawns named across scenes).
  let byId: Map<string, { entity: SceneEntityV3; sceneId: string }> | null = null;
  const entityById = (id: string): { entity: SceneEntityV3; sceneId: string } | undefined => {
    if (byId === null) {
      byId = new Map();
      // Assembled: a spawn may be a part of a linked copy (a spawn-point prefab).
      for (const s of scenes) for (const e of sceneObjectsAssembled(s.entities as unknown as AssemblyEntity[], (content.prefabs ?? []) as never)) if (!byId.has(e.id)) byId.set(e.id, { entity: e as unknown as SceneEntityV3, sceneId: s.sceneId });
    }
    return byId.get(id);
  };

  // The scene index and the scene files match one to one.
  const indexed = new Set(content.scenes.map((e) => e.sceneId));
  for (const s of scenes) {
    if (!indexed.has(s.sceneId)) errors.push(projectError('/scenes', 'reference_missing', `scene file "${s.sceneId}" is not in the scene index`, 'every scene file listed in content.scenes', { document: 'content', reason: 'scene' } as never, s.sceneId));
  }
  content.scenes.forEach((e, i) => {
    if (!sceneIds.has(e.sceneId)) errors.push(projectError(`/scenes/${i}/sceneId`, 'reference_missing', `the scene index lists "${e.sceneId}" but there is no scene file for it`, 'a scene file per index entry', { document: 'content', reason: 'scene' } as never, e.sceneId));
  });

  // The start set.
  const start = new Set(content.startScenes);
  content.startScenes.forEach((id, i) => {
    if (!sceneIds.has(id)) errors.push(projectError(`/startScenes/${i}`, 'reference_missing', 'a start scene names no scene of the project', 'an existing scene id', { document: 'content', reason: 'scene' } as never, id));
  });
  // Lights belong to scenes — any light kind may sit in any scene (each scene's own limits:
  // one directional, one ambient, one hemisphere). Where the player and the cameras are is
  // checked when the game starts (play-checks.ts), not per edit.
  // The shell's listed scenes are scenes of the project, each spawn a player spawn in its scene.
  const shell = (content as { shell?: { scenes?: { scene: string; spawn?: string }[] } }).shell;
  if (shell?.scenes !== undefined) {
    shell.scenes.forEach((entry, i) => {
      const p = `/shell/scenes/${i}`;
      if (!sceneIds.has(entry.scene)) errors.push(projectError(`${p}/scene`, 'reference_missing', 'a listed scene names an unknown scene', 'a sceneId of this project', { document: 'content' } as never, entry.scene));
      if (entry.spawn !== undefined) {
        const spawn = entityById(entry.spawn);
        if (spawn === undefined || spawn.entity.components.playerSpawn === undefined || spawn.sceneId !== entry.scene) {
          errors.push(projectError(`${p}/spawn`, 'reference_missing', 'a listed scene starts at a player spawn in that scene', 'a playerSpawn entity id in the scene', { document: 'content' } as never, entry.spawn));
        }
      }
    });
  }

  // Each scene's references to project content, rule by rule (in this order over all scenes).
  const refs = scenes.map((s) => sceneReferenceRules(s, content));
  for (let rule = 0; rule < SCENE_REFERENCE_RULES; rule++) for (const r of refs) errors.push(...r[rule]!);

  // A prefab's gameplay components name project things too.
  errors.push(...prefabReferenceRules(content));

  // triggers' scene transitions (the scenes exist; the spawn is a player spawn the character can reach).
  for (const s of scenes) {
    for (const t of sceneTransitionsOf(s)) {
      const at = `/entities/${t.index}/components/trigger/sceneTransition`;
      if (!sceneIds.has(t.transition.scene)) errors.push(sceneError(s.sceneId, withFound({ code: 'reference_missing', path: `${at}/scene`, reason: 'scene', message: 'a scene transition names no scene of the project', expected: 'an existing scene id' }, t.transition.scene)));
      (t.transition.unload ?? []).forEach((id, j) => {
        if (!sceneIds.has(id)) errors.push(sceneError(s.sceneId, withFound({ code: 'reference_missing', path: `${at}/unload/${j}`, reason: 'scene', message: 'a scene transition unloads no scene of the project', expected: 'an existing scene id' }, id)));
      });
      if (t.transition.spawn !== undefined) {
        const hit = entityById(t.transition.spawn);
        const reachable = hit !== undefined && (hit.sceneId === s.sceneId || hit.sceneId === t.transition.scene);
        if (hit === undefined || hit.entity.components.playerSpawn === undefined || !reachable) {
          errors.push(sceneError(s.sceneId, withFound({ code: 'reference_missing', path: `${at}/spawn`, reason: 'spawn', message: 'a scene transition\'s spawn must be a player spawn in the scene it loads (or its own)', expected: 'a playerSpawn entity id' }, t.transition.spawn)));
        }
      }
    }
  }

  // Per-scene references against the content block, and the block's own rules once.
  for (const s of scenes) composeSceneV4(s, content, errors, projectRevision);
  composeContentChecks({ ...content, game: null }, errors, projectRevision);

  // A prefab's collider follows the physics rules too.
  errors.push(...prefabPhysicsRules(content));
}

/**
 * Entity ids used twice across the project's scenes. The last answer is kept
 * with the scenes it was for and a count of every id (scenes are immutable
 * values, kept by identity like the other per-scene rules here): a command that changes no scene (a content edit) does not walk
 * every entity again, and one that changes a few scenes of a project without
 * duplicates recounts only those scenes' ids.
 */
let lastEntityIds: { readonly scenes: readonly SceneV4[]; readonly counts: Map<string, number>; readonly errors: readonly ModelErrorV3[] } | null = null;
/** How many changed scenes are recounted instead of walking every scene again. */
const ENTITY_ID_RECOUNT_SCENES = 8;
function entityIdErrors(scenes: readonly SceneV4[]): readonly ModelErrorV3[] {
  const last = lastEntityIds;
  if (last !== null && last.scenes.length === scenes.length) {
    const changed: number[] = [];
    for (let i = 0; i < scenes.length && changed.length <= ENTITY_ID_RECOUNT_SCENES; i += 1) if (last.scenes[i] !== scenes[i]) changed.push(i);
    if (changed.length === 0) return last.errors;
    if (last.errors.length === 0 && changed.length <= ENTITY_ID_RECOUNT_SCENES) {
      lastEntityIds = null;
      const counts = last.counts;
      let duplicate = false;
      for (const i of changed) for (const e of last.scenes[i]!.entities) counts.set(e.id, (counts.get(e.id) ?? 1) - 1);
      for (const i of changed) {
        for (const e of scenes[i]!.entities) {
          const n = (counts.get(e.id) ?? 0) + 1;
          counts.set(e.id, n);
          if (n > 1) duplicate = true;
        }
      }
      if (!duplicate) {
        for (const i of changed) for (const e of last.scenes[i]!.entities) if (counts.get(e.id) === 0) counts.delete(e.id);
        lastEntityIds = { scenes: [...scenes], counts, errors: [] };
        return lastEntityIds.errors;
      }
    }
  }
  const errors: ModelErrorV3[] = [];
  const owner = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const s of scenes) {
    s.entities.forEach((e, i) => {
      counts.set(e.id, (counts.get(e.id) ?? 0) + 1);
      const first = owner.get(e.id);
      if (first !== undefined) {
        errors.push(sceneError(s.sceneId, withFound({ code: 'id_duplicate', path: `/entities/${i}/id`, message: `entity id is already used in scene "${first}" (ids are unique across the project)`, expected: 'a project-unique entity id' }, e.id)));
      } else owner.set(e.id, s.sceneId);
    });
  }
  lastEntityIds = { scenes: [...scenes], counts, errors };
  return errors;
}

/** How many rules `sceneReferenceRules` checks (its result holds one error list per rule). */
const SCENE_REFERENCE_RULES = 6;
const IMPACT_SOUND_RULE = "a physics body's impact sound is an audio asset of this project";
const referenceRules = new WeakMap<SceneV4, { key: readonly unknown[]; byRule: readonly ModelErrorV3[][] }>();

/**
 * One scene's references to project content, one error list per rule: a
 * light's cookie, an audio source's clip and a physics body's impact sound, a
 * pickup's cue, an animator's controller, a material mapping, material
 * parameter overrides, an effect.
 * Kept with the scene and the asset, animator, material and effect lists.
 */
export function sceneReferenceRules(s: SceneV4, content: ContentCatalogV4): readonly ModelErrorV3[][] {
  // A material mapping reads the material ids; only an override reads a material's parameters, only an effect component the effects.
  const uses = sceneUses(s);
  const key = [content.assets, animatorIds(content), spriteAnimatorIds(content), materialIdsOf(content), spriteSheetIds(content), uses.params ? content.materials : null, uses.effects ? content.effects : null];
  const hit = referenceRules.get(s);
  if (hit !== undefined && hit.key.every((v, i) => v === key[i])) return hit.byRule;
  const byRule: ModelErrorV3[][] = Array.from({ length: SCENE_REFERENCE_RULES }, () => []);
  const [sounds, pickups, animators, mappings, params, effects] = byRule as [ModelErrorV3[], ModelErrorV3[], ModelErrorV3[], ModelErrorV3[], ModelErrorV3[], ModelErrorV3[]];
  // An audio source plays an audio asset of this project.
  // A cookie is one plain texture (a texture array is read by graph materials only).
  const soundKinds = plainAssetKinds(content);
  const controllerIds = animatorIds(content);
  const spriteAnimators = spriteAnimatorIds(content);
  const materialIds = materialIdsOf(content);
  const sheetIds = spriteSheetIds(content);
  s.entities.forEach((e, i) => {
    // A light's cookie is a texture asset of this project.
    const cookie = (e.components as { light?: { cookie?: string } }).light?.cookie;
    if (cookie !== undefined && soundKinds.get(cookie) !== 'texture') {
      sounds.push(sceneError(s.sceneId, withFound({ code: 'asset_reference_missing', path: `/entities/${i}/components/light/cookie`, message: 'a light\'s cookie is a texture asset of this project', expected: 'a texture assetId' }, cookie)));
    }
    const src = (e.components as { audioSource?: { assetId: string } }).audioSource;
    if (src !== undefined && soundKinds.get(src.assetId) !== 'audio') {
      sounds.push(sceneError(s.sceneId, withFound({ code: 'asset_reference_missing', path: `/entities/${i}/components/audioSource/assetId`, message: 'an audio source plays an audio asset of this project', expected: 'an audio assetId' }, src.assetId)));
    }
    const knock = (e.components as { physicsBody?: { impactSound?: string } }).physicsBody?.impactSound;
    if (knock !== undefined && soundKinds.get(knock) !== 'audio') {
      sounds.push(sceneError(s.sceneId, withFound({ code: 'asset_reference_missing', path: `/entities/${i}/components/physicsBody/impactSound`, message: IMPACT_SOUND_RULE, expected: 'an audio assetId' }, knock)));
    }
    // A pickup's collect sound is an audio asset of this project.
    const cue = (e.components as { pickup?: { cue?: string } }).pickup?.cue;
    if (cue !== undefined && soundKinds.get(cue) !== 'audio') {
      pickups.push(sceneError(s.sceneId, withFound({ code: 'asset_reference_missing', path: `/entities/${i}/components/pickup/cue`, message: 'a pickup cue plays an audio asset of this project', expected: 'an audio assetId' }, cue)));
    }
    // An animator names a controller of this project.
    const a = e.components.animator;
    if (a !== undefined && !controllerIds.has(a.controller)) {
      animators.push(sceneError(s.sceneId, withFound({ code: 'reference_missing', path: `/entities/${i}/components/animator/controller`, message: 'the animator names no controller of this project', expected: 'a controllerId in content.animators' }, a.controller)));
    }
    // Its controller plays what the object shows.
    const misfit = a !== undefined && controllerIds.has(a.controller) ? animatorMisfit(e.components, spriteAnimators) : null;
    if (misfit !== null) animators.push(sceneError(s.sceneId, withFound({ code: 'component_conflict', path: `/entities/${i}/components/animator/controller`, message: misfit, expected: ANIMATOR_FITS }, a!.controller)));
    // A sprite shows a sheet of this project.
    const sprite = e.components.sprite;
    if (sprite !== undefined && !sheetIds.has(sprite.sheet)) {
      animators.push(sceneError(s.sceneId, withFound({ code: 'reference_missing', path: `/entities/${i}/components/sprite/sheet`, message: SPRITE_SHEET_GONE, expected: 'a sheetId in content.spriteSheets' }, sprite.sheet)));
    }
    // An object's material mapping names project materials.
    const mapping = e.components.materials;
    if (mapping !== undefined) {
      for (const [slot, id] of Object.entries(mapping)) {
        if (!materialIds.has(id)) {
          mappings.push(sceneError(s.sceneId, withFound({ code: 'reference_missing', path: `/entities/${i}/components/materials/${slot}`, message: 'the material mapping names no material of this project', expected: 'a materialId in content.materials' }, id)));
        }
      }
    }
    // A decal names a decal material of the project.
    const decal = e.components.decal;
    if (decal !== undefined) {
      const m = (content.materials ?? []).find((x) => x.materialId === decal.material);
      const root = m === undefined ? undefined : resolveMaterial(content.materials ?? [], m.materialId);
      if (m === undefined) mappings.push(sceneError(s.sceneId, withFound({ code: 'reference_missing', path: `/entities/${i}/components/decal/material`, message: 'the decal names no material of this project', expected: 'a decal materialId in content.materials' }, decal.material)));
      else if (root?.shader !== 'decal') mappings.push(sceneError(s.sceneId, withFound({ code: 'field_value', path: `/entities/${i}/components/decal/material`, message: `a decal draws with a decal material ("${m.name}" is ${root?.shader ?? 'a broken instance'})`, expected: 'a material whose shader is decal' }, decal.material)));
    }
    // A world's sea and water table are of a liquid: a voxel material of the project whose use is liquid.
    const vw = e.components.voxelWorld;
    for (const k of ['sea', 'waterTable'] as const) {
      const w = vw?.[k];
      if (w === undefined) continue;
      const use = voxelUseOf(content.materials ?? [], w.material);
      if (use !== 'liquid') mappings.push(sceneError(s.sceneId, withFound({ code: use === null ? 'reference_missing' : 'field_value', path: `/entities/${i}/components/voxelWorld/${k}/material`, message: use === null ? `no material of this project has voxel id ${w.material}` : `the ${k === 'sea' ? 'sea' : 'water table'} is a liquid (voxel id ${w.material} is a ${use} material)`, expected: 'the voxel id of a material whose voxel use is liquid' }, w.material)));
    }
    // Overrides name public parameters of the project's graph materials.
    const o = e.components.materialParams;
    if (o !== undefined) {
      for (const x of materialOverrideErrors(o, content.materials ?? [])) {
        params.push(sceneError(s.sceneId, withFound({ code: x.code as never, path: `/entities/${i}/components/materialParams${x.path}`, message: x.message, expected: 'a public parameter of a graph material, with a value that fits it' }, x.found)));
      }
    }
    // An effect component names a project effect and overrides only its public parameters.
    const fx = e.components.effect;
    if (fx !== undefined) {
      for (const x of effectComponentErrors(fx, content.effects ?? [])) {
        effects.push(sceneError(s.sceneId, withFound({ code: x.code as never, path: `/entities/${i}/components/effect${x.path}`, message: x.message, expected: 'an effect of this project and its public parameters' }, x.found)));
      }
    }
  });
  referenceRules.set(s, { key, byRule });
  return byRule;
}

/** The voxel use of the material holding a voxel id, its instance chain folded in (null: no material holds it). */
function voxelUseOf(materials: readonly BindableMaterial[], id: number): string | null {
  for (const v of resolvedVoxelParts(materials).values()) if (v.id === id) return v.use ?? null;
  return null;
}

/** Whether a scene has material parameter overrides or effect components (kept with the scene). */
const usesOf = new WeakMap<SceneV4, { params: boolean; effects: boolean }>();
function sceneUses(s: SceneV4): { params: boolean; effects: boolean } {
  let out = usesOf.get(s);
  if (out === undefined) {
    // A decal reads its material's shader, as an override reads its material's parameters.
    // A voxel world's sea and water table read their liquid's voxel use.
    const water = (e: SceneEntityV3): boolean => e.components.voxelWorld?.sea !== undefined || e.components.voxelWorld?.waterTable !== undefined;
    out = { params: s.entities.some((e) => e.components.materialParams !== undefined || e.components.decal !== undefined || water(e)), effects: s.entities.some((e) => e.components.effect !== undefined) };
    usesOf.set(s, out);
  }
  return out;
}

/** A scene's triggers that load scenes (kept with the scene). */
const transitionsOf = new WeakMap<SceneV4, readonly { index: number; transition: { scene: string; spawn?: string; unload?: string[] } }[]>();
function sceneTransitionsOf(s: SceneV4): readonly { index: number; transition: { scene: string; spawn?: string; unload?: string[] } }[] {
  let out = transitionsOf.get(s);
  if (out === undefined) {
    const list: { index: number; transition: { scene: string; spawn?: string; unload?: string[] } }[] = [];
    s.entities.forEach((e, i) => {
      const t = (e.components as { trigger?: { sceneTransition?: { scene: string; spawn?: string; unload?: string[] } } }).trigger?.sceneTransition;
      if (t !== undefined) list.push({ index: i, transition: t });
    });
    out = list;
    transitionsOf.set(s, out);
  }
  return out;
}

/** Asset kinds by id as a plain-texture reference sees them (a texture array is its own kind). */
function plainAssetKinds(content: ContentCatalogV4): ReadonlyMap<string, string | undefined> {
  const arrays = arrayTextureIds(content as unknown as Record<string, unknown>);
  return derivedOf(content.assets, 'plain-kinds-v4', () => new Map((content.assets as { assetId: string; kind?: string }[]).map((a) => [a.assetId, arrays.has(a.assetId) ? TEXTURE_ARRAY_KIND : a.kind])));
}

function animatorIds(content: ContentCatalogV4): ReadonlySet<string> {
  return internIds('animators', content.animators, (c) => c.controllerId);
}

/** The controllers that play a sprite's animations (the others play a model's clips). */
function spriteAnimatorIds(content: ContentCatalogV4): ReadonlySet<string> {
  return internIds('sprite-animators', content.animators, (c) => (animatorFamily(c) === 'sprite' ? c.controllerId : null));
}

/** Why an object's animator does not fit what the object shows (null: it does, or the object shows nothing it could play). */
function animatorMisfit(c: { readonly animator?: { readonly controller: string }; readonly model?: unknown; readonly sprite?: unknown }, spriteAnimators: ReadonlySet<string>): string | null {
  if (c.animator === undefined) return null;
  const forSprites = spriteAnimators.has(c.animator.controller);
  if (forSprites && c.model !== undefined) return "this controller plays a sprite's animations, and the object shows a model";
  if (!forSprites && c.sprite !== undefined) return "this controller plays a model's clips, and the object shows a sprite";
  return null;
}
const ANIMATOR_FITS = "a controller whose states play what the object shows: a sprite's animations or a model's clips";

/** Why a sprite is refused whose sheet is not in the project. */
const SPRITE_SHEET_GONE = 'the sprite names no sprite sheet of this project';

function spriteSheetIds(content: ContentCatalogV4): ReadonlySet<string> {
  return internIds('sprite-sheets', content.spriteSheets, (s) => s.sheetId);
}

function materialIdsOf(content: ContentCatalogV4): ReadonlySet<string> {
  return internIds('materials', content.materials, (m) => m.materialId);
}

/**
 * A list's ids as one set object for as long as the ids stay the same: a
 * record edited in place keeps the set, so what was checked against the ids
 * alone is not checked again.
 */
const lastIds = new Map<string, ReadonlySet<string>>();
const EMPTY_IDS: ReadonlySet<string> = new Set();
function internIds<T>(role: string, list: readonly T[] | undefined, idOf: (r: T) => string | null): ReadonlySet<string> {
  if (list === undefined || list.length === 0) return EMPTY_IDS;
  return derivedOf(list, `interned-ids:${role}`, () => {
    const ids = new Set(list.map(idOf).filter((id) => id !== null));
    const last = lastIds.get(role);
    if (last !== undefined && last.size === ids.size && [...ids].every((id) => last.has(id))) return last;
    lastIds.set(role, ids);
    return ids;
  });
}

const prefabRefRules = new WeakMap<object, { key: readonly unknown[]; errors: readonly ModelErrorV3[] }>();

/** A prefab's gameplay components name project things (kept with the prefab, asset, animator, material and effect lists). */
function prefabReferenceRules(content: ContentCatalogV4): readonly ModelErrorV3[] {
  const prefabs = content.prefabs ?? [];
  const uses = derivedOf(prefabs, 'uses', () => ({ params: prefabs.some((d) => d.entities.some((e) => e.components.materialParams !== undefined || e.components.decal !== undefined)), effects: prefabs.some((d) => d.entities.some((e) => e.components.effect !== undefined)) }));
  const key = [content.assets, animatorIds(content), spriteAnimatorIds(content), materialIdsOf(content), spriteSheetIds(content), uses.params ? content.materials : null, uses.effects ? content.effects : null];
  const hit = prefabRefRules.get(prefabs);
  if (hit !== undefined && hit.key.every((v, i) => v === key[i])) return hit.errors;
  const errors: ModelErrorV3[] = [];
  const soundKinds = plainAssetKinds(content);
  const controllerIds = animatorIds(content);
  const spriteAnimators = spriteAnimatorIds(content);
  const materialIds = materialIdsOf(content);
  const sheetIds = spriteSheetIds(content);
  prefabs.forEach((d, di) => {
    d.entities.forEach((e, ei) => {
      const p = `/prefabs/${di}/entities/${ei}/components`;
      const c = e.components;
      const bad = (path: string, code: string, message: string, expected: string, found: unknown): void => {
        errors.push(projectError(`${p}/${path}`, code as ModelErrorV3['code'], message, expected, { document: 'content' } as never, found));
      };
      if (c.animator !== undefined && !controllerIds.has(c.animator.controller)) bad('animator/controller', 'reference_missing', 'the animator names no controller of this project', 'a controllerId in content.animators', c.animator.controller);
      const misfit = c.animator !== undefined && controllerIds.has(c.animator.controller) ? animatorMisfit(c, spriteAnimators) : null;
      if (misfit !== null) bad('animator/controller', 'component_conflict', misfit, ANIMATOR_FITS, c.animator!.controller);
      if (c.sprite !== undefined && !sheetIds.has(c.sprite.sheet)) bad('sprite/sheet', 'reference_missing', SPRITE_SHEET_GONE, 'a sheetId in content.spriteSheets', c.sprite.sheet);
      for (const [slot, id] of Object.entries(c.materials ?? {})) if (!materialIds.has(id)) bad(`materials/${slot}`, 'reference_missing', 'the material mapping names no material of this project', 'a materialId in content.materials', id);
      if (c.materialParams !== undefined) for (const x of materialOverrideErrors(c.materialParams, content.materials ?? [])) bad(`materialParams${x.path}`, x.code, x.message, 'a public parameter of a graph material, with a value that fits it', x.found);
      if (c.effect !== undefined) for (const x of effectComponentErrors(c.effect, content.effects ?? [])) bad(`effect${x.path}`, x.code, x.message, 'an effect of this project and its public parameters', x.found);
      // A decal names a decal material of the project (as on a scene entity).
      if (c.decal !== undefined) {
        const m = (content.materials ?? []).find((x) => x.materialId === c.decal!.material);
        const root = m === undefined ? undefined : resolveMaterial(content.materials ?? [], m.materialId);
        if (m === undefined) bad('decal/material', 'reference_missing', 'the decal names no material of this project', 'a decal materialId in content.materials', c.decal.material);
        else if (root?.shader !== 'decal') bad('decal/material', 'field_value', `a decal draws with a decal material ("${m.name}" is ${root?.shader ?? 'a broken instance'})`, 'a material whose shader is decal', c.decal.material);
      }
      if (c.audioSource !== undefined && soundKinds.get(c.audioSource.assetId) !== 'audio') bad('audioSource/assetId', 'asset_reference_missing', 'an audio source plays an audio asset of this project', 'an audio assetId', c.audioSource.assetId);
      if (c.physicsBody?.impactSound !== undefined && soundKinds.get(c.physicsBody.impactSound) !== 'audio') bad('physicsBody/impactSound', 'asset_reference_missing', IMPACT_SOUND_RULE, 'an audio assetId', c.physicsBody.impactSound);
      // A prefab's slots are its copies' defaults: parts of its own model.
      if (c.parts !== undefined && c.model !== undefined) for (const x of partSlotErrors(c.parts, c.model.asset.assetId, assetsById(content), p + '/parts')) errors.push({ ...x, document: 'content' });
    });
  });
  prefabRefRules.set(prefabs, { key, errors });
  return errors;
}

const prefabPhysics = new WeakMap<object, { key: readonly unknown[]; errors: readonly ModelErrorV3[] }>();

/** A prefab's collider follows the physics rules; a copy's behavior group is one of the project's (kept with the prefab list and those settings). */
function prefabPhysicsRules(content: ContentCatalogV4): readonly ModelErrorV3[] {
  const prefabs = content.prefabs ?? [];
  const key = [content.settings, content.collisionLayers, content.behaviorGroups];
  const hit = prefabPhysics.get(prefabs);
  if (hit !== undefined && hit.key.every((v, i) => v === key[i])) return hit.errors;
  const errors: ModelErrorV3[] = [];
  prefabs.forEach((d, di) => {
    d.entities.forEach((e, ei) => {
      const local: ModelErrorV3[] = [];
      physicsBodyErrors(e.components as unknown as Record<string, unknown>, `/prefabs/${di}/entities/${ei}`, local, `/prefabs/${di}/entities/${ei}/components`, content.collisionLayers ?? []);
      behaviorGroupErrors(e.components as unknown as Record<string, unknown>, `/prefabs/${di}/entities/${ei}`, content.behaviorGroups ?? [], local as never);
      for (const x of local) errors.push({ ...x, document: 'content' } as ModelErrorV3);
    });
  });
  prefabPhysics.set(prefabs, { key, errors });
  return errors;
}

/**
 * The rules of one physics-bearing entity (scene entity or prefab entity;
 * `path` is the entity's pointer): a collider takes any rotation and the
 * scale its shape can take, the controller stays upright at unit scale, a
 * collider's layers are the project's, and a mesh never moves. A flat shape
 * (a box without `hz`, a polygon) takes its solid form, given the collider's
 * `depth`.
 */
export function physicsBodyErrors(comps: Record<string, unknown>, path: string, errors: ModelErrorV3[], rotationBase: string = path, collisionLayers: readonly string[] = []): void {
  const collider = comps['collider'] as { shape?: { type?: string; hz?: number } } | undefined;
  const hasController = comps['controller'] !== undefined;
  if (collider === undefined && !hasController) return;
  physicsScaleErrors(comps, rotationBase, hasController, errors);
  physicsRotationErrors(comps, rotationBase, hasController, errors);
  if (collider === undefined) return;
  const shape = collider.shape as { type?: string } | undefined;
  // Each primitive of a compound follows the rules a collider of that shape does.
  const parts = colliderShapeParts(shape);
  const shapePath = `${path}/components/collider/shape`;
  const partPath = (i: number): string => (shape?.type === 'compound' ? `${shapePath}/shapes/${i}` : shapePath);
  // Each collision layer must be the implicit "default" or one the project names.
  const layers = (collider as { layers?: unknown }).layers;
  if (Array.isArray(layers)) {
    layers.forEach((name, i) => {
      if (typeof name === 'string' && name !== 'default' && !collisionLayers.includes(name)) errors.push(withFound({ code: 'reference_missing', path: `${path}/components/collider/layers/${i}`, message: `the collision layer "${name}" is not one of the project's layers`, expected: `default or one of: ${collisionLayers.join(', ') || '(none named)'}` } as ModelErrorV3, name));
    });
  }
  if (comps['physicsBody'] !== undefined) {
    const problem = physicsBodyShapeProblem(collider, parts.map((p) => p['type']));
    if (problem !== null) errors.push({ code: problem.field === 'shape' ? 'collider_shape_invalid' : 'component_conflict', path: `${path}/components/collider/${problem.field}`, message: problem.message, expected: problem.field === 'shape' ? '"box" | "sphere" | "capsule" | "cylinder" | "convex"' : 'oneWay absent' } as ModelErrorV3);
  }
  parts.forEach((p, i) => {
    const type = p['type'];
    if (type === 'mesh' && (comps['mover'] !== undefined || comps['controller'] !== undefined)) {
      // A triangle mesh has no inside: it is level geometry that never moves.
      errors.push(withFound({ code: 'collider_shape_invalid', path: `${partPath(i)}/type`, message: 'a mesh collider is static level geometry; a moving collider (a mover) uses box, sphere, capsule or convex', expected: '"box" | "sphere" | "capsule" | "convex"' } as ModelErrorV3, 'mesh'));
    }
  });
}

/**
 * The rules one v4 scene must meet against the project content block: the
 * v3 per-scene cross-block rules (assets, cues, tags, behaviors, prefabs —
 * v3's game rules are replaced by the project-level ones in `composeV4`) and
 * instance-set assets. The command layer runs this on the scene an edit
 * touches; `composeV4` runs it for every scene.
 */
export function composeSceneV4(s: SceneV4, content: ContentCatalogV4, errors: ModelErrorV3[], projectRevision: number = Number.MAX_SAFE_INTEGER): void {
  // A scene composed before against the same content sections gives the same answer (documents are immutable values).
  // A scene with block layers reads the materials too (a block type's material).
  const key = [...SCENE_RULE_SECTIONS.map((k) => (content as unknown as Record<string, unknown>)[k]), s.blocks !== undefined ? content.materials : null];
  const hit = composedScenes.get(s);
  if (hit !== undefined && hit.key.length === key.length && hit.key.every((v, i) => v === key[i])) {
    errors.push(...hit.errors);
    return;
  }
  const own: ModelErrorV3[] = [];
  composeSceneRules(s, content, own, projectRevision);
  composedScenes.set(s, { key, errors: own });
  errors.push(...own);
}

/**
 * The content sections the per-scene rules read (asset kinds and records,
 * prefab definitions, behavior declarations, tags, the settings, collision layers and behavior groups): a scene is
 * composed again
 * only when one of them changed.
 */
const SCENE_RULE_SECTIONS = ['assets', 'prefabs', 'behaviors', 'tags', 'settings', 'collisionLayers', 'behaviorGroups'] as const;
const composedScenes = new WeakMap<SceneV4, { key: readonly unknown[]; errors: readonly ModelErrorV3[] }>();

function composeSceneRules(s: SceneV4, content: ContentCatalogV4, errors: ModelErrorV3[], projectRevision: number): void {
  const assetById = assetsById(content);
  const local: ModelErrorV3[] = [];
  // The v3 rules compare published revisions with the scene's revision; in
  // v4 the project revision (shared by all files) is the bound.
  const asV3 = { ...s, schemaVersion: 3, revision: projectRevision } as unknown as SceneV3;
  composeV3(asV3, { ...content, game: null }, local, false);
  for (const e of local) errors.push(e.document === 'content' ? e : sceneError(s.sceneId, e));
  // The physics rules of each body.
  s.entities.forEach((e, i) => {
    const local3: ModelErrorV3[] = [];
    physicsBodyErrors(e.components as unknown as Record<string, unknown>, `/entities/${i}`, local3, `/entities/${i}`, content.collisionLayers ?? []);
    // An entity's behavior group is one of the project's.
    behaviorGroupErrors(e.components as unknown as Record<string, unknown>, `/entities/${i}`, content.behaviorGroups ?? [], local3 as never);
    for (const x of local3) errors.push(sceneError(s.sceneId, x));
  });
  prefabCopyCountErrors(s, content, errors);
  // The scene's sky images and grading LUT are plain texture assets of the project.
  if (s.environment !== undefined) {
    const sky = s.environment.sky;
    const refs: [string, string][] = [];
    if (sky?.texture !== undefined) refs.push(['/environment/sky/texture', sky.texture]);
    (sky?.cube ?? []).forEach((id, i) => refs.push([`/environment/sky/cube/${i}`, id]));
    const lut = s.environment.post?.grading?.lut;
    if (lut !== undefined) refs.push(['/environment/post/grading/lut', lut]);
    for (const [path, id] of refs) {
      const record = assetById.get(id);
      if (record === undefined || record.kind !== 'texture' || arrayTextureIds(content).has(id)) {
        errors.push(sceneError(s.sceneId, withFound({ code: 'asset_reference_missing', path, message: 'this environment image must name a (plain) texture asset of this project', expected: 'a texture assetId' }, id)));
      }
    }
  }
  s.entities.forEach((e, i) => {
    // The models scatter rules place.
    // A model's (a retired system's scatter is kept as stored, not read).
    for (const comp of ['model'] as const) {
      ((e.components as Record<string, { scatter?: ScatterRule[] } | undefined>)[comp]?.scatter ?? []).forEach((r, k) => {
        const record = assetById.get(r.asset.assetId);
        const path = `/entities/${i}/components/${comp}/scatter/${k}/asset/assetId`;
        if (record === undefined) errors.push(sceneError(s.sceneId, withFound({ code: 'asset_reference_missing', path, message: 'a scatter rule names no asset of the catalog', expected: 'an existing model assetId' }, r.asset.assetId)));
        else if (record.kind !== 'model') errors.push(sceneError(s.sceneId, withFound({ code: 'asset_kind_mismatch', path, reason: 'model', message: 'a scatter rule places a model', expected: '"model"' }, record.kind)));
      });
    }
    // The models a spline repeats along it.
    (e.components.spline?.pieces ?? []).forEach((p, k) => {
      const record = assetById.get(p.asset.assetId);
      const path = `/entities/${i}/components/spline/pieces/${k}/asset/assetId`;
      if (record === undefined) errors.push(sceneError(s.sceneId, withFound({ code: 'asset_reference_missing', path, message: 'a spline\'s pieces name no asset of the catalog', expected: 'an existing model assetId' }, p.asset.assetId)));
      else if (record.kind !== 'model') errors.push(sceneError(s.sceneId, withFound({ code: 'asset_kind_mismatch', path, reason: 'model', message: 'a spline repeats a model', expected: '"model"' }, record.kind)));
    });
    // Every part an object wears is a part of its model (the rig).
    const rig = e.components.model?.asset.assetId;
    if (e.components.parts !== undefined && rig !== undefined) for (const x of partSlotErrors(e.components.parts, rig, assetById, `/entities/${i}/components/parts`)) errors.push(sceneError(s.sceneId, x));
    const inst = e.components.instances;
    if (inst === undefined) return;
    const record = assetById.get(inst.asset.assetId);
    if (record === undefined) {
      errors.push(sceneError(s.sceneId, withFound({ code: 'asset_reference_missing', path: `/entities/${i}/components/instances/asset/assetId`, message: 'an instance set names no asset of the catalog', expected: 'an existing model assetId' }, inst.asset.assetId)));
    } else if (record.kind !== 'model') {
      errors.push(sceneError(s.sceneId, withFound({ code: 'asset_kind_mismatch', path: `/entities/${i}/components/instances/asset/assetId`, reason: 'model', message: 'an instance set places a model', expected: '"model"' }, record.kind)));
    }
  });
}

/**
 * The scene's counted limits (player spawns, lights, fog volumes, collider
 * points) hold for its linked copies' parts too: a prefab may carry them, and
 * a stored copy is only its link. Assembled only when some prefab carries a
 * counted component.
 */
function prefabCopyCountErrors(s: SceneV4, content: ContentCatalogV4, errors: ModelErrorV3[]): void {
  const prefabs = content.prefabs ?? [];
  const counted = derivedOf(prefabs, 'counted-parts', () => prefabs.some((d) => d.entities.some((e) => {
    const c = countsOfComponents(e.components as unknown as Record<string, unknown>);
    return c.spawns + c.directional + c.ambient + c.hemisphere + c.fogVolumes + c.points3d > 0;
  })));
  if (!counted || !s.entities.some((e) => isPrefabLink((e.components as { prefab?: unknown }).prefab))) return;
  const countErrors = (entities: readonly { components: unknown }[]): ModelErrorV3[] => {
    const counts: EntityV3Counts = { ...EMPTY_COUNTS };
    for (const e of entities) {
      const c = countsOfComponents(e.components as Record<string, unknown>);
      for (const k of Object.keys(counts) as (keyof EntityV3Counts)[]) counts[k] += c[k];
    }
    const out: ModelErrorV3[] = [];
    sceneCountErrors(counts, 4, false, out);
    return out;
  };
  // The scene's own objects over a limit are the scene's error already.
  const own = new Set(countErrors(s.entities).map((x) => x.message));
  for (const x of countErrors(sceneObjectsAssembled(s.entities as unknown as AssemblyEntity[], prefabs as never))) {
    if (!own.has(x.message)) errors.push(sceneError(s.sceneId, { ...x, message: `${x.message} (its prefab copies' parts counted)` }));
  }
}

/**
 * Validate a whole v4 project (manifest v2, content v4, the scene files).
 * Each document's own rules first; the cross-document rules only when all
 * documents are valid on their own.
 */
export function validateProjectV4(
  manifest: unknown,
  content: unknown,
  scenes: readonly unknown[],
  projectRevision: number = Number.MAX_SAFE_INTEGER,
): ModelResultV3<ProjectV4> {
  const errors: ModelErrorV3[] = [];
  const m = validateManifestV2Project(manifest);
  if (!m.ok) errors.push(...m.errors.map((e) => ({ ...e, document: 'manifest' as const })));
  const c = validateContentV4(content);
  if (!c.ok) errors.push(...c.errors.map((e) => ({ ...e, document: 'content' as const })));
  const parsed: SceneV4[] = [];
  scenes.forEach((doc, i) => {
    const r = validateSceneV4(doc);
    const sid = isPlainObject(doc) && typeof doc['sceneId'] === 'string' ? (doc['sceneId'] as string) : `#${i}`;
    if (!r.ok) errors.push(...r.errors.map((e) => sceneError(sid, e)));
    else parsed.push(r.normalized);
  });
  if (errors.length > 0) return fail(errors);
  const project: ProjectV4 = {
    manifest: (m as { normalized: ProjectManifestV2 }).normalized,
    content: (c as { normalized: ContentCatalogV4 }).normalized,
    scenes: [...parsed].sort((a, b) => (a.sceneId < b.sceneId ? -1 : a.sceneId > b.sceneId ? 1 : 0)),
  };
  composeV4(project.scenes, project.content, errors, projectRevision);
  if (errors.length > 0) return fail(errors);
  return { ok: true, normalized: project };
}

// ---- migration v3 → v4 -------------------------------------------------------

/** The display name the migration gives the one v3 scene (in the scene index). */
export const MIGRATED_SCENE_NAME = 'Main';

export interface MigrationV4Result {
  project: ProjectV4;
  /** What the migration changed beyond the layout (shown to the owner / logged). */
  notes: string[];
}

function nextId(taken: Set<string>, prefix: string): string {
  // The assigned ids' width (at least six digits).
  const id = nextFreeEntityIdOf(taken, prefix);
  if (id === undefined) throw new Error(`no free ${prefix} id`);
  return id;
}

/**
 * Pure v3 → v4: the one v3 scene becomes scene v4 (same id, name "Main") and
 * the content block gains `startScenes: [that scene]`. A non-null v3 game
 * block does not validate, so `content.game` is always null here; v4 content
 * has no `game`. Retry records are not carried over (the upgrade is a
 * history boundary).
 */
export function migrateProjectV3ToV4(manifest: M1Manifest, scene: SceneV3, content: ContentCatalogV3, steps: readonly Schema8Step[] = SCHEMA_8_STEPS): MigrationV4Result {
  const notes: string[] = [];
  const entities: SceneEntityV3[] = JSON.parse(JSON.stringify(scene.entities)) as SceneEntityV3[];
  const sceneV4: SceneV4 = {
    schemaVersion: 4,
    sceneId: scene.sceneId,
    revision: scene.revision,
    entities,
  };
  const { game: _game, ...rest } = JSON.parse(JSON.stringify(content)) as ContentCatalogV3;
  const contentV4: ContentCatalogV4 = {
    ...rest,
    scenes: [{ sceneId: scene.sceneId, name: MIGRATED_SCENE_NAME }],
    startScenes: [scene.sceneId],
  };

  const manifestV2: ProjectManifestV2 = {
    schemaVersion: PROJECT_SCHEMA_VERSION,
    engineVersion: manifest.engineVersion,
    id: manifest.id,
    name: manifest.name,
    createdAt: manifest.createdAt,
    // Every recorded step of 8 is behind it (the ones not given were not needed).
    upgrades: [...RECORDED_SCHEMA_8_STEPS].sort(),
  };
  // A v3 scene holds the scene camera: it becomes a shot, as the open upgrades a 6 (one shape for new and upgraded projects).
  const model = upgradeSceneModel(contentV4, [sceneV4]);
  // Its prefab copies are plain, as a 7's: they become linked.
  const linked = upgradeToSchema8(model.content, model.scenes, steps);
  notes.push(...linked.notes);
  return { project: { manifest: manifestV2, content: linked.content as ContentCatalogV4, scenes: linked.scenes as SceneV4[] }, notes };
}

function assetsById(content: ContentCatalogV4): ReadonlyMap<string, AssetRecordV3> {
  return derivedOf(content.assets, 'by-id', () => new Map(content.assets.map((a) => [a.assetId, a])));
}

/** A slot names a part of the rig `rig`: a model asset whose `partFor` is it. */
function partSlotErrors(parts: PartsComponent, rig: string, assetById: ReadonlyMap<string, AssetRecordV3>, path: string): ModelErrorV3[] {
  const out: ModelErrorV3[] = [];
  for (const [slot, { asset }] of Object.entries(parts.slots)) {
    if (asset === null) continue;
    const record = assetById.get(asset);
    const at = `${path}/slots/${pointerSegment(slot)}/asset`;
    if (record === undefined || record.kind !== 'model') out.push(withFound({ code: 'asset_reference_missing', path: at, message: 'a slot wears a model asset of this project', expected: 'a model assetId' }, asset));
    else if (record.partFor !== rig) out.push(withFound({ code: 'reference_missing', path: at, message: `the slot names "${asset}", which is not a part of this object's model "${rig}" (its Part for${record.partFor !== undefined ? ` is "${record.partFor}"` : ' is not set'})`, expected: `a model asset whose partFor is "${rig}"` }, asset));
  }
  return out;
}
