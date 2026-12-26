/**
 * Making a runtime: the configuration and snapshot validated, the module
 * set resolved and checked (phases, ownership, exclusions, the physics
 * port), the initial simulation state built and one instance created per
 * module, then the runtime instance (`runtime.ts`) made of the result.
 */
import { resolveGameplaySettings, viewLensOf, type EntityV3 } from '@thirdlight/project-model';

import type { AnimatorControllerLike } from './animator';
import { BehaviorHostError, createTagQuery } from './behavior';
import { ColliderSystem } from './collider-system';
import type { RuntimeError } from './errors';
import type { BehaviorLogLevel } from './intents';
import { WHAT_HOLDS, type PhysicsPort3D } from './ports';
import { validatePhaseList } from './registry';
import { engineTimingSteps, RuntimeInstance, type BehaviorLogSink } from './runtime';
import { cloneTransform, messageOf, type ModuleEntry } from './runtime-sim';
import { fail, parseConfig, PHYSICS_PORT_REASON } from './runtime-config';
import { controllersAtStart, startingPlayers } from './player-roster';
import { deepFreeze, validateRuntimeSnapshot } from './snapshot';
import { isUndrawnBody } from './voxel-world-host';
import { SIM_REGISTRY_BRAND, type Character3DQueries, type GameplaySettings, type ModuleConfig, type Runtime, type RuntimeSnapshot, type SimEntityData, type SimulationModule, type SimulationModuleSpec, type SimulationPhase, type SimulationPhaseModule, type TransformState } from './types';

/** The character controllers' world queries over a physics port (`first`: the character the port was made with, which it knows without an id; undefined: it was made with none of its own). */
function characterQueries(port: PhysicsPort3D, first: string | undefined): Character3DQueries {
  const of = (id: string | undefined): string | undefined => (id === first ? undefined : id);
  return {
    raycast: (origin, direction, maxDistance, passes) => port.raycast?.(origin, direction, maxDistance, { ...WHAT_HOLDS, ...(passes !== undefined ? { accept: (id) => !isUndrawnBody(id) && !passes(id) } : {}) }) ?? null,
    clearance: (origin, characterId) => port.characterClearance?.(origin, of(characterId)) ?? null,
    sweep: (origin, delta, characterId) => port.characterSweep?.(origin, delta, of(characterId)) ?? 1,
  };
}

/**
 * Create a runtime instance. Validates the snapshot
 * (deep-freezing it on success), resolves the selected modules, validates
 * the M2 phase/ownership/exclusion rules, builds the initial mutable state
 * (`prev = curr = snapshot transforms`, stepIndex 0, simTime 0), and creates
 * one module instance per selection entry. No loop, timer, listener, or
 * renderer is installed at instantiate.
 */
export function instantiateRuntime(
  config: unknown,
): { ok: true; runtime: Runtime } | { ok: false; error: RuntimeError } {
  const parsed = parseConfig(config);
  if ('error' in parsed) return { ok: false, error: parsed.error };
  const { snapshot, registry, modules, actions, physics3d, voxels, net, settings, clock, clockLabel, driverKind, hz, onFrame, variables, projectSettings, startMode, system, canQuit, roster, online } = parsed.cfg;

  const snap = validateRuntimeSnapshot(snapshot);
  if ('error' in snap) return { ok: false, error: snap.error };
  // A start mode names one of the project's modes (ignored without modes).
  if (startMode !== undefined && snap.modes !== undefined && !snap.modes.modes.some((m) => m.modeId === startMode)) {
    return { ok: false, error: fail('config_invalid', `config field "startMode": the project has no game mode "${startMode}"`, { reason: 'reference', path: '/startMode' }) };
  }
  if (online !== undefined && snap.players === null) {
    return { ok: false, error: fail('config_invalid', 'config field "online": the project has no player settings (content.players)', { reason: 'reference', path: '/online' }) };
  }
  const { scene, sceneVersion, snapshotId, revision } = snap;
  // The scene catalog (v4 only; null: one fixed scene).
  const sceneRows = snap.scenes;

  // Resolve the selection: unknown or duplicate
  // module ID ⇒ config_invalid; stepping order is the REGISTRATION order.
  const registered = registry[SIM_REGISTRY_BRAND];
  if (new Set(modules).size !== modules.length) {
    return {
      ok: false,
      error: fail('config_invalid', 'config field "modules" contains a duplicate module ID', {
        reason: 'duplicate_module',
        path: '/modules',
      }),
    };
  }
  const selection = new Set(modules);
  const selected: SimulationModuleSpec[] = [];
  for (const spec of registered.values()) {
    if (selection.has(spec.id)) selected.push(spec);
  }
  for (const id of selection) {
    if (!registered.has(id)) {
      return {
        ok: false,
        error: fail('config_invalid', `unknown module id "${id}" (not present in the registry)`, {
          reason: 'unknown_module',
          path: '/modules',
        }),
      };
    }
  }

  // Validate every declared phase list (non-empty, unique, canonical).
  for (const spec of selected) {
    if (spec.phases === undefined) continue;
    const check = validatePhaseList(spec.phases);
    if (!check.ok) {
      return {
        ok: false,
        error: fail('config_invalid', `module "${spec.id}": ${check.message}`, {
          reason: 'module_phases',
          path: '/modules',
        }),
      };
    }
  }

  // An online game is stepped in full, whatever its modules: what the other machines tell is part of every step.
  const isM2 = online !== undefined || selected.some((s) => s.phases !== undefined);
  // Deep-freeze the snapshot (normative) — the input is
  // never written to; all mutable data is in the simulation state.
  // For a v3 scene, modules see the scene with folders and
  // inactive entities resolved away (the input stays frozen as well).
  const inputSnapshot = deepFreeze(snapshot as RuntimeSnapshot);
  const frozenSnapshot = deepFreeze({ ...inputSnapshot, scene } as RuntimeSnapshot);

  // Resolve + deep-freeze the gameplay settings.
  const settingsResult = resolveSettings(settings);
  if ('error' in settingsResult) return { ok: false, error: settingsResult.error };
  const resolvedSettings = deepFreeze(settingsResult.settings);

  // M2 module-set validation — before any instance is
  // created and before any port method is called.
  if (isM2) {
    // A module without phases owns no transform in a phased set (ownership is declared per phase), so
    // every write it made would fail the run: the set is refused up front instead.
    const unphased = selected.find((s) => s.phases === undefined);
    if (unphased !== undefined) {
      return { ok: false, error: fail('config_invalid', `module "${unphased.id}" declares no phases and cannot join modules that do`, { reason: 'module_phases' }) };
    }
    const selectedIds = new Set(selected.map((s) => s.id));
    for (const spec of selected) {
      for (const excluded of spec.excludes ?? []) {
        if (selectedIds.has(excluded)) {
          return {
            ok: false,
            error: fail('module_combination_unsupported', `modules "${spec.id}" and "${excluded}" cannot coexist`, {
              reason: `${spec.id}+${excluded}`,
              detail: `${spec.id}+${excluded}`,
            }),
          };
        }
      }
    }
    const needsPort = selected.some((s) => s.requiresPhysicsPort === true);
    if (needsPort && physics3d === undefined) {
      return {
        ok: false,
        error: fail('config_invalid', 'the selected module set requires an injected physics port', {
          reason: PHYSICS_PORT_REASON,
          path: '/physics',
        }),
      };
    }
  }

  // Build the initial mutable state: prev = curr = the
  // snapshot transforms (both deep copies — the snapshot is never aliased).
  const order = scene.entities.map((e) => e.id);
  const entities = new Map<string, SimEntityData>();
  const prev = new Map<string, TransformState>();
  const curr = new Map<string, TransformState>();
  const colliderEntityIds = new Set<string>();
  // Who is in the game, and which player controllers with them (the others wait for their player).
  const first = roster ?? startingPlayers(snap.players);
  const { inGame: controllerEntityIds, waiting } = controllersAtStart(scene.entities, snap.players, first);
  const isController = new Set([...controllerEntityIds, ...waiting]);
  for (const e of scene.entities) {
    const t = e.components.transform;
    const components = e.components;
    const data: SimEntityData = { id: e.id, parentId: e.parentId ?? null, transform: cloneTransform(t) };
    if (e.name !== undefined) data.name = e.name;
    data.componentKinds = Object.freeze(Object.keys(components));
    const box = components.box;
    if (box) data.box = { size: [box.size[0], box.size[1], box.size[2]], material: { color: box.material.color } };
    const v2 = components as { collider?: unknown; controller?: unknown };
    if (v2.collider !== undefined) {
      data.hasCollider = true;
      colliderEntityIds.add(e.id);
    }
    if (v2.controller !== undefined) data.hasController = true;
    entities.set(e.id, data);
    prev.set(e.id, cloneTransform(t));
    curr.set(e.id, cloneTransform(t));
  }

  // The view's lens while no virtual camera sets its own (the project's camera settings).
  const viewLens = viewLensOf(resolvedSettings);

  // One module instance per selection entry (created at instantiate). The
  // behavior-log sink routes a behavior's accepted `ctx.log` entries into the
  // runtime's own bounded diagnostics ring; the holder
  // is bound to the RuntimeInstance once it exists (no log can be emitted
  // before the first step).
  const logSink: BehaviorLogSink = { handler: null };
  // One tag index for every script, following loads, unloads, spawns and destroys.
  const liveTags = createTagQuery(frozenSnapshot);
  const configFor = (specId: string): ModuleConfig => ({
    fixedStepHz: hz,
    settings: resolvedSettings,
    sceneVersion,
    behaviorLog: (level: BehaviorLogLevel, message: string, at?: { file: string; line: number; column: number }) => logSink.handler?.(specId, level, message, at),
    scriptStopped: (stop) => logSink.stopped?.(specId, stop),
    tags: liveTags,
    // The character controllers' read-only world queries.
    ...(physics3d !== undefined ? { character3D: characterQueries(physics3d, snap.players === null ? controllerEntityIds[0] : undefined) } : {}),
  });
  const entries: ModuleEntry[] = [];
  const disposeCreated = (): void => {
    for (const entry of entries) {
      const d = entry.instance.dispose;
      if (typeof d === 'function') {
        try {
          d.call(entry.instance);
        } catch {
          /* a failing module dispose must not break instantiation */
        }
      }
    }
  };
  for (const spec of selected) {
    let instance: SimulationModule | SimulationPhaseModule;
    try {
      instance = spec.create(frozenSnapshot, configFor(spec.id));
    } catch (e) {
      disposeCreated();
      // A behavior host create() failure carries its own contract code
      // (`config_invalid` prepare/instantiate/property, `transform_owner_forbidden`
      // ownership) instead of the generic `module_create`.
      if (e instanceof BehaviorHostError) {
        return {
          ok: false,
          error: fail(e.code, `module "${spec.id}" create() failed: ${messageOf(e)}`, {
            reason: e.reason,
            moduleId: spec.id,
            ...(e.detail !== undefined ? { detail: e.detail } : {}),
          }),
        };
      }
      return {
        ok: false,
        error: fail('config_invalid', `module "${spec.id}" create() threw: ${messageOf(e)}`, {
          reason: 'module_create',
        }),
      };
    }
    if (typeof instance?.step !== 'function') {
      disposeCreated();
      return {
        ok: false,
        error: fail('config_invalid', `module "${spec.id}" create() did not return { step }`, {
          reason: 'module_step',
        }),
      };
    }
    const phased = spec.phases !== undefined;
    const phases: readonly SimulationPhase[] = phased ? (spec.phases as readonly SimulationPhase[]) : ['transform'];
    if (phased) {
      const owners = (instance as SimulationPhaseModule).transformOwners;
      if (!Array.isArray(owners) || owners.some((o) => typeof o !== 'string')) {
        disposeCreated();
        return {
          ok: false,
          error: fail('config_invalid', `module "${spec.id}" must declare string transformOwners at create`, {
            reason: 'module_owners',
          }),
        };
      }
    }
    entries.push({ id: spec.id, phases, phased, instance, owners: [] });
  }

  // Transform ownership (declared at create), duplicate-writer
  // and forbidden-entity rejection. A failure disposes every created
  // instance — no runtime instance is created and no port method is called.
  if (isM2) {
    // First pass: collect owners, then detect duplicate claims and missing
    // entities (the error table's order).
    const ownerByEntity = new Map<string, string>();
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const spec = selected[i]!;
      const owners = entry.phased ? (entry.instance as SimulationPhaseModule).transformOwners : [];
      entry.owners = owners;
      for (const entityId of owners) {
        // An owner in a scene that is not loaded is checked when it loads.
        if (!entities.has(entityId) && sceneRows === null) {
          disposeCreated();
          return {
            ok: false,
            error: fail('transform_owner_conflict', `module "${entry.id}" claims missing entity "${entityId}"`, {
              reason: entityId,
              moduleId: entry.id,
            }),
          };
        }
        const other = ownerByEntity.get(entityId);
        if (other !== undefined && other !== entry.id) {
          disposeCreated();
          return {
            ok: false,
            error: fail('transform_owner_conflict', `entity "${entityId}" is claimed by "${other}" and "${entry.id}"`, {
              reason: entityId,
              moduleId: entry.id,
            }),
          };
        }
        ownerByEntity.set(entityId, entry.id);
      }
    }
    // Second pass: physics-entity protections.
    for (const entry of entries) {
      const moves = entry.phases.includes('controller');
      for (const entityId of entry.owners) {
        // A transform-phase module (a script) may drive a collider that no mover
        // moves — the runtime poses it as a kinematic body (ColliderSystem).
        const drivable = ColliderSystem.drivable(scene.entities.find((x) => x.id === entityId)?.components);
        if ((colliderEntityIds.has(entityId) || isController.has(entityId)) && !moves && !drivable) {
          disposeCreated();
          return {
            ok: false,
            error: fail('transform_owner_forbidden', `module "${entry.id}" claims physics entity "${entityId}" without the controller phase`, {
              reason: 'physics_entity',
              moduleId: entry.id,
              detail: 'physics_entity',
            }),
          };
        }
      }
    }
  }

  // The start scenes as batches (members listed by the host;
  // unlisted entities belong to the first start scene).
  const startBatches: { sceneId: string; entities: EntityV3[] }[] = [];
  if (sceneRows !== null) {
    const starts = sceneRows.filter((r) => r.start);
    const sceneOfEntity = new Map<string, string>();
    for (const row of starts) for (const id of row.entityIds ?? []) sceneOfEntity.set(id, row.sceneId);
    const bySceneId = new Map<string, EntityV3[]>(starts.map((r) => [r.sceneId, []]));
    for (const e of scene.entities) {
      bySceneId.get(sceneOfEntity.get(e.id) ?? starts[0]!.sceneId)!.push(e as unknown as EntityV3);
    }
    for (const row of starts) startBatches.push({ sceneId: row.sceneId, entities: bySceneId.get(row.sceneId)! });
  }

  const rt = new RuntimeInstance({
    snapshotId,
    revision,
    hz,
    clock,
    clockLabel,
    driverKind,
    onFrame,
    modules: selected.map((s) => s.id),
    entries,
    isM2,
    timing: engineTimingSteps(hz),
    actions,
    ...(physics3d !== undefined ? { physics3d } : {}),
    ...(voxels !== undefined ? { voxels } : {}),
    ...(net !== undefined ? { net } : {}),
    settings: resolvedSettings,
    controllerEntityIds,
    players: snap.players,
    roster: first,
    ...(online !== undefined ? { online } : {}),
    order,
    entities,
    viewLens,
    prev,
    curr,
    logSink,
    sceneRows,
    startBatches,
    liveTags,
    // The tag index 3D queries filter by.
    queryTags: liveTags,
    animatorControllers: snap.animators as unknown as readonly AnimatorControllerLike[],
    spriteSheets: snap.sprites,
    initialEntities: scene.entities as unknown as readonly EntityV3[],
    prefabs: snap.prefabs,
    modelBounds: snap.modelBounds,
    audioDurations: snap.audioDurations,
    ...(snap.rigs !== undefined ? { rigs: snap.rigs } : {}),
    ...(snap.modelColliders !== undefined ? { modelColliders: snap.modelColliders } : {}),
    ...(variables !== undefined ? { variables } : {}),
    ...(snap.materialCatalog !== undefined ? { materialCatalog: snap.materialCatalog } : {}),
    ...(snap.materialIds !== undefined ? { materialIds: snap.materialIds } : {}),
    ...(snap.partRigs !== undefined ? { partRigs: snap.partRigs } : {}),
    ...(snap.effectParameters !== undefined ? { effectParameters: snap.effectParameters } : {}),
    ...(snap.saveSchema !== undefined ? { saveSchema: snap.saveSchema } : {}),
    ...(projectSettings !== undefined ? { projectSettings } : {}),
    environmentPresets: snap.environmentPresets ?? [],
    uiDocuments: snap.uiDocuments,
    ...(snap.dialogue !== undefined ? { dialogue: snap.dialogue } : {}),
    ...(snap.modes !== undefined ? { modes: snap.modes } : {}),
    ...(startMode !== undefined ? { startMode } : {}),
    system,
    canQuit,
    ...(snap.timelines !== undefined ? { timelines: snap.timelines } : {}),
    ...(snap.eventCues !== undefined ? { eventCues: snap.eventCues } : {}),
    ...(snap.sceneList !== undefined ? { sceneList: snap.sceneList } : {}),
  });
  return { ok: true, runtime: rt };
}

function resolveSettings(input: unknown): { settings: GameplaySettings } | { error: RuntimeError } {
  // project-model owns the settings registry and validation; the runtime
  // consumes the resolved, frozen object.
  const content = input === undefined ? {} : input;
  const result = resolveGameplaySettings(content);
  if (!result.ok) {
    return {
      error: fail('config_invalid', 'gameplay settings are invalid', {
        reason: 'settings',
        path: '/settings',
      }),
    };
  }
  return { settings: result.normalized };
}
