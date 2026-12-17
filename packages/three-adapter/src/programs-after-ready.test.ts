/**
 * Programs built after ready: the build marks hear each node program a drawn frame builds (a precompile's are not
 * heard), and the count names each by its material and pass; only builds once the host's scenes are ready count.
 * The renderer is three's node manager reduced to what the marks wrap (a build per new cache key).
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';

import { installBuildMarks } from './node-builds';
import { PROGRAMS_AFTER_READY_LISTED, ProgramsAfterReady } from './programs-after-ready';

/** A renderer whose node manager builds once per cache key, as three's does, with its marks installed. */
function marked() {
  const nodeBuilderCache = new Map<string, object>();
  const data = new Map<object, { nodeBuilderState?: object }>();
  const nodes = {
    nodeBuilderCache,
    get(o: object) {
      if (!data.has(o)) data.set(o, {});
      return data.get(o)!;
    },
    getForRender(ro: { initialCacheKey: string }) {
      let state = nodeBuilderCache.get(ro.initialCacheKey);
      if (state === undefined) nodeBuilderCache.set(ro.initialCacheKey, (state = {}));
      this.get(ro).nodeBuilderState = state;
      return state;
    },
    getForRenderCacheKey: (ro: { initialCacheKey: string }) => ro.initialCacheKey,
    delete: (o: object) => void data.delete(o),
  };
  const pipelines = { caches: new Map(), _getRenderPipeline: () => undefined, _releasePipeline: () => undefined, _releaseProgram: () => undefined };
  const renderer = { _nodes: nodes, _pipelines: pipelines, info: { render: { frame: 0 } } };
  expect(installBuildMarks(renderer)).toBe(true);
  /** A render object of `mesh` drawn with `material` in `scene` and its pass; `ahead`: built by a precompile. */
  const draw = (mesh: THREE.Mesh, material: THREE.Material, o: { scene?: THREE.Scene; passId?: string; ahead?: boolean } = {}): void => {
    const ro = { isRenderObject: true, object: mesh, material, scene: o.scene ?? new THREE.Scene(), passId: o.passId, initialCacheKey: `${material.uuid}|${o.passId ?? ''}|${o.scene?.overrideMaterial?.uuid ?? ''}` };
    (renderer._nodes.getForRender as (ro: unknown, useAsync?: unknown) => unknown)(ro, o.ahead === true ? () => undefined : undefined);
  };
  return { renderer, draw };
}

describe('programs built after ready', () => {
  it('counts the programs drawn frames build once the scenes are ready, each named by its material and pass; precompiles and builds before ready are not', () => {
    const r = marked();
    const after = new ProgramsAfterReady();
    after.follow(r.renderer);
    const rock = new THREE.MeshStandardMaterial({ name: 'rock' });
    const glass = new THREE.MeshPhysicalMaterial({ name: 'glass', transparent: true });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(), rock);
    // Before ready: built and not counted.
    r.draw(mesh, rock);
    expect(after.reading().total).toBe(0);
    after.setReady(true);
    // A precompile's build is not a hitch; a key already built builds nothing.
    r.draw(new THREE.Mesh(mesh.geometry, glass), glass, { ahead: true });
    r.draw(mesh, rock);
    expect(after.reading().total).toBe(0);
    // A frame's colour pass, a transparent back side and a shadow map: three named builds.
    const sand = new THREE.MeshStandardMaterial({ name: 'sand' });
    const sandy = new THREE.Mesh(mesh.geometry, sand);
    r.renderer.info.render.frame = 7;
    r.draw(sandy, sand);
    const bottle = new THREE.Mesh(mesh.geometry, glass);
    r.draw(bottle, glass, { passId: 'backSide' });
    const shadowScene = new THREE.Scene();
    const shadowPass = Object.assign(new THREE.MeshBasicMaterial(), { isShadowPassMaterial: true });
    shadowScene.overrideMaterial = shadowPass;
    r.draw(sandy, shadowPass, { scene: shadowScene });
    // The three were built in one frame: one hitch.
    expect(after.reading()).toEqual({
      total: 3,
      frames: 1,
      programs: [
        { material: 'glass', pass: 'backSide', count: 1 },
        { material: 'sand', pass: 'colour', count: 1 },
        { material: 'sand', pass: 'shadow', count: 1 },
      ],
    });
    // Not ready again (a transition): not counted.
    after.setReady(false);
    const mud = new THREE.MeshStandardMaterial({ name: 'mud' });
    r.draw(new THREE.Mesh(mesh.geometry, mud), mud);
    expect(after.reading().total).toBe(3);
    // A new renderer is followed; the old one is no longer heard.
    const next = marked();
    after.setReady(true);
    after.follow(next.renderer);
    const moss = new THREE.MeshStandardMaterial({ name: 'moss' });
    r.draw(new THREE.Mesh(mesh.geometry, moss), moss);
    next.renderer.info.render.frame = 8;
    next.draw(new THREE.Mesh(mesh.geometry, moss), moss);
    expect(after.reading()).toMatchObject({ total: 4, frames: 2 });
    expect(after.reading().programs.find((p) => p.material === 'moss')).toEqual({ material: 'moss', pass: 'colour', count: 1 });
    after.dispose();
    const fern = new THREE.MeshStandardMaterial({ name: 'fern' });
    next.draw(new THREE.Mesh(mesh.geometry, fern), fern);
    expect(after.reading().total).toBe(4);
  });

  it('lists the most built first, at most the bound, the rest in the total', () => {
    const after = new ProgramsAfterReady();
    after.setReady(true);
    for (let i = 0; i < PROGRAMS_AFTER_READY_LISTED + 8; i++) after.built({ material: `m${String(i).padStart(2, '0')}`, pass: 'colour' });
    after.built({ material: 'm39', pass: 'colour' });
    const r = after.reading();
    expect(r.total).toBe(PROGRAMS_AFTER_READY_LISTED + 9);
    expect(r.programs).toHaveLength(PROGRAMS_AFTER_READY_LISTED);
    expect(r.programs[0]).toEqual({ material: 'm39', pass: 'colour', count: 2 });
  });
});
