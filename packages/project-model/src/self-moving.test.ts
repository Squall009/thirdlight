import { describe, expect, it } from 'vitest';

import { V4_REGISTRY } from './scene-v3';
import { MAY_BE_MOVED_COMPONENTS, movesByItself, SELF_MOVING_COMPONENTS, standsAsPlaced, unclassifiedComponentKinds } from './self-moving';
import { V3_REGISTRY } from './types-v3';

describe('components that move their entity by themselves', () => {
  it('classifies every component kind a scene may carry, and no kind that is not one', () => {
    const registered = new Set<string>([...V3_REGISTRY, ...V4_REGISTRY]);
    expect(unclassifiedComponentKinds(registered)).toEqual([]);
    expect(Object.keys(SELF_MOVING_COMPONENTS).filter((k) => !registered.has(k))).toEqual([]);
  });

  it('an unclassified kind fails the check', () => {
    expect(unclassifiedComponentKinds([...V4_REGISTRY, 'jetpack'])).toEqual(['jetpack']);
  });

  it('the engine-posed kinds move an entity; a collider, a script or a model alone do not', () => {
    for (const k of ['mover', 'patrol', 'controller', 'socketAttach', 'viewAttach', 'netTransform', 'gravity', 'physicsBody', 'characterBody', 'walker']) expect(movesByItself({ transform: {}, [k]: {} })).toBe(true);
    expect(movesByItself({ transform: {}, collider: {}, behavior: {}, model: {}, instances: {} })).toBe(false);
    expect(movesByItself(undefined)).toBe(false);
  });
});

describe('components that leave their entity where its scene placed it', () => {
  it('names only kinds the table knows, that do not move it by themselves', () => {
    expect(MAY_BE_MOVED_COMPONENTS.filter((k) => SELF_MOVING_COMPONENTS[k] !== false)).toEqual([]);
  });

  it('a model with its collider, materials and lights stands; one a system, a script or an animation has hold of, or of an unknown kind, does not', () => {
    expect(standsAsPlaced({ transform: {}, model: {}, collider: {}, materials: {}, light: {}, decal: {}, instances: {}, prefab: {}, folder: {} })).toBe(true);
    expect(standsAsPlaced(undefined)).toBe(true);
    expect(standsAsPlaced({ transform: {}, mover: undefined })).toBe(true);
    for (const k of ['mover', 'physicsBody', 'behavior', 'animator', 'modelAnimation', 'netObject', 'jetpack']) expect(standsAsPlaced({ transform: {}, model: {}, [k]: {} }), k).toBe(false);
  });
});
