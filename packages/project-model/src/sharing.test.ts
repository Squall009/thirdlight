/**
 * What an online game keeps the same for everybody: which objects are shared
 * without being told to be, what the `sharing` component changes, and that an
 * object is shared with everything below it.
 */
import { describe, expect, it } from 'vitest';
import type { ModelErrorV2 } from './errors';
import { sharing } from './sharing-descriptor';
import { canonicalSharing, SHARED_KINDS, sharedObjects, sharingOf, validateSharingComponent, type SharingObject } from './sharing';
import { SELF_MOVING_COMPONENTS } from './self-moving';
import { V4_REGISTRY } from './scene-v3';

const problems = (v: unknown): string[] => {
  const errors: ModelErrorV2[] = [];
  validateSharingComponent(v, '', errors);
  return errors.map((e) => `${e.code} ${e.path}`);
};
const o = (id: string, components: Record<string, unknown> = {}, parentId?: string): SharingObject => ({ id, components, ...(parentId !== undefined ? { parentId } : {}) });
const shared = (...objects: SharingObject[]): Record<string, string> => Object.fromEntries([...sharedObjects(objects)].map(([id, s]) => [id, `${s.root}:${s.by}`]));

describe('the sharing component', () => {
  it('takes who decides the object, or nothing (the server)', () => {
    expect(problems({})).toEqual([]);
    for (const by of ['server', 'player', 'none']) expect(problems({ by }), by).toEqual([]);
    expect(problems({ by: 'client' })).toEqual(['field_value /by']);
    expect(problems({ by: 'server', rate: 3 })).toEqual(['field_unexpected /rate']);
    expect(problems('server')).toEqual(['field_type ']);
    expect(canonicalSharing({ by: 'none' })).toEqual({ by: 'none' });
    expect(canonicalSharing({})).toEqual({});
    expect(sharing.name).toBe('sharing');
  });

  it('every kind that is shared without it is a component a scene has', () => {
    for (const k of Object.keys(SHARED_KINDS)) expect(V4_REGISTRY, k).toContain(k);
  });

  it('what moves by itself is shared, but for what every machine works out from something else', () => {
    const left = Object.keys(SELF_MOVING_COMPONENTS).filter((k) => SELF_MOVING_COMPONENTS[k] && SHARED_KINDS[k] === undefined);
    // A model turns to where it goes, a camera is one player's, a socket and the view carry what hangs on them, a networked transform follows a server of the game's own.
    expect(left.sort()).toEqual(['faceMovement', 'netTransform', 'socketAttach', 'viewAttach', 'virtualCamera']);
  });
});

describe('sharedObjects', () => {
  it('shares what the game turns on, and leaves the rest to each machine', () => {
    expect(shared(o('lift', { mover: {} }), o('hero', { controller: {}, health: {} }), o('tree', { model: {} }), o('zone', { trigger: {} }), o('boss', { health: {}, behavior: {} }))).toEqual({ lift: 'lift:server', hero: 'hero:player', boss: 'boss:server' });
  });

  it('an object goes with the shared one it is below, however deep, in any order', () => {
    expect(shared(o('hat', {}, 'head'), o('head', { model: {} }, 'hero'), o('hero', { controller: {} }), o('shell', { collectible: {} }, 'hero'))).toEqual({ hat: 'hero:player', head: 'hero:player', hero: 'hero:player', shell: 'hero:player' });
  });

  it('an object below one that is not shared stands for itself', () => {
    expect(shared(o('level'), o('door', { mover: {} }, 'level'), o('handle', {}, 'door'), o('wall', {}, 'level'))).toEqual({ door: 'door:server', handle: 'door:server' });
  });

  it('the component decides over both: what the object is, and what it is below', () => {
    expect(
      shared(
        o('ghost', { mover: {}, sharing: { by: 'none' } }),
        o('puzzle', { behavior: {}, sharing: {} }),
        o('piece', {}, 'puzzle'),
        o('hero', { controller: {} }),
        o('lamp', { sharing: { by: 'none' } }, 'hero'),
        o('bulb', {}, 'lamp'),
        o('gun', { sharing: { by: 'server' } }, 'hero'),
        o('barrel', {}, 'gun'),
      ),
    ).toEqual({ puzzle: 'puzzle:server', piece: 'puzzle:server', hero: 'hero:player', gun: 'gun:server', barrel: 'gun:server' });
    expect(sharingOf({ sharing: { by: 'none' }, controller: {} })).toBe('none');
  });

  it('a parent that is not among them, or a chain that comes back to itself, ends there', () => {
    expect(shared(o('a', { mover: {} }, 'elsewhere'))).toEqual({ a: 'a:server' });
    expect(shared(o('a', {}, 'b'), o('b', {}, 'a'))).toEqual({});
  });
});
