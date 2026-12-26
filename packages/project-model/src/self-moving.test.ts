import { describe, expect, it } from 'vitest';

import { V4_REGISTRY } from './scene-v3';
import { movesByItself, SELF_MOVING_COMPONENTS, unclassifiedComponentKinds } from './self-moving';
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
