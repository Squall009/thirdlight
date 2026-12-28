import { describe, expect, it } from 'vitest';
import { LIGHTING_TIER_SETTINGS } from '@thirdlight/project-model';

import type { EnvironmentRenderer } from './environment';
import { LodTuning } from './lod-switch';
import { createQualityControl, qualityFromUrl, type QualityProjectLike } from './quality-control';
import { createRenderControl } from './render-control';

function harness(project: QualityProjectLike | null, o: { pinned?: string; lod?: { bias?: number; hysteresis?: number }; render?: Parameters<typeof createRenderControl>[0] } = {}) {
  const renderControl = createRenderControl(o.render ?? {});
  const lodTuning = new LodTuning();
  if (o.lod !== undefined) lodTuning.set(o.lod);
  const limits: { shadowMapSize: number | null; staticShadowTurnDeg?: number }[] = [];
  const caps: number[] = [];
  let programs = 0;
  let changes = 0;
  const envQuality: (string | null)[] = [];
  const surface: { mib: number; ms: number; rays: number; reach: number }[] = [];
  const at = (): { mib: number; ms: number; rays: number; reach: number } => {
    const last = surface[surface.length - 1];
    const next = { mib: last?.mib ?? 0, ms: last?.ms ?? 0, rays: last?.rays ?? 0, reach: last?.reach ?? 0 };
    surface.push(next);
    return next;
  };
  const env = { setQuality: (level: { id: string } | null) => envQuality.push(level?.id ?? null) } as unknown as EnvironmentRenderer;
  const q = createQualityControl(
    {
      renderControl,
      lodTuning,
      setLightLimits: (l) => void limits.push({ ...l }),
      programsChanged: () => void (programs += 1),
      setPixelRatioCap: (cap) => void caps.push(cap),
      environment: () => env,
      setSurfaceCacheMiB: (mib) => void (at().mib = mib),
      setSurfaceLightMs: (ms) => void (at().ms = ms),
      setSurfaceDetail: (rays, reach) => void Object.assign(at(), { rays, reach }),
      changed: () => void (changes += 1),
    },
    { project, ...(o.lod !== undefined ? { lod: o.lod } : {}), pinned: o.pinned ?? null },
  );
  return { q, renderControl, lodTuning, limits, caps, envQuality, surface: () => surface[surface.length - 1], programs: () => programs, changes: () => changes };
}

const LEVELS: QualityProjectLike = {
  quality: 'mid',
  qualityLevels: [
    { id: 'potato', renderScale: 0.5, ambientOcclusion: 'off', msaa: 0, shadowMapSize: 512, lodBias: 0.5, pixelRatio: 1 },
    { id: 'mid', ambientOcclusion: 'ssao' },
    { id: 'ultra', ambientOcclusion: 'gtao', shadowMapSize: 4096, pixelRatio: 2, dynamicResolution: true },
  ],
};

describe('quality control', () => {
  it('asks for the programs only when a level changes what they are built with: never for a shadow map size, a render scale or a budget', () => {
    const h = harness({
      quality: 'a',
      qualityLevels: [
        { id: 'a', lighting: 'medium', shadowMapSize: 2048, renderScale: 0.75, pixelRatio: 1, lodBias: 1, surfaceCacheMiB: 32 },
        // The same programs: a larger shadow map, another scale under 1, pixel ratio, LOD bias and budget.
        { id: 'b', lighting: 'medium', shadowMapSize: 4096, renderScale: 0.5, pixelRatio: 2, lodBias: 2, surfaceCacheMiB: 64 },
        // Another lighting tier (its lights and light kinds), and another AO kind (a post stage).
        { id: 'c', lighting: 'high', shadowMapSize: 4096, renderScale: 0.5 },
        { id: 'd', lighting: 'high', shadowMapSize: 4096, renderScale: 0.5, ambientOcclusion: 'gtao' },
      ],
    });
    expect(h.programs()).toBe(0);
    h.q.choose('b');
    expect([h.programs(), h.limits[h.limits.length - 1]!.shadowMapSize]).toEqual([0, 4096]);
    h.q.choose('a');
    expect(h.programs()).toBe(0);
    h.q.choose('c');
    expect(h.programs()).toBe(1);
    h.q.choose('d');
    expect(h.programs()).toBe(2);
    // The same level again: nothing.
    h.q.choose('d');
    expect(h.programs()).toBe(2);
  });

  it('a project without levels draws as before: the engine\'s high level changes no renderer setting', () => {
    const h = harness(null, { render: { ambientOcclusion: 'gtao', renderScale: 0.75 }, lod: { bias: 2 } });
    expect(h.q.level().id).toBe('high');
    expect(h.q.needsEnvironment()).toBe(false);
    expect(h.renderControl.diagnostics()).toMatchObject({ ambientOcclusion: 'gtao', renderScale: 0.75, dynamicResolution: false });
    expect(h.lodTuning.bias).toBe(2);
    expect(h.limits).toEqual([{ shadowMapSize: null, staticShadowTurnDeg: LIGHTING_TIER_SETTINGS.high.staticShadowTurnDeg }]);
    expect(h.programs()).toBe(0);
    expect(h.caps).toEqual([]);
    expect(h.q.diagnostics()).toMatchObject({ level: 'high', levels: ['low', 'medium', 'high'], source: 'highest', pixelRatioCap: 1, shadowMapSize: null, lodBias: 2 });
    // The engine's low level draws without MSAA: through the environment renderer.
    expect(h.q.choose('low')).toBe(true);
    expect(h.q.needsEnvironment()).toBe(true);
    expect(h.envQuality[h.envQuality.length - 1]).toBe('low');
    // The low tier's sun turn reaches the key light's cached map: a coarser step than the high tier's.
    expect(h.limits[h.limits.length - 1]!.staticShadowTurnDeg).toBe(LIGHTING_TIER_SETTINGS.low.staticShadowTurnDeg);
    expect(LIGHTING_TIER_SETTINGS.low.staticShadowTurnDeg).toBeGreaterThan(LIGHTING_TIER_SETTINGS.high.staticShadowTurnDeg);
  });

  it('applies a project level\'s renderer settings over the project\'s, under a player\'s fields and the page\'s flags', () => {
    const h = harness(LEVELS, { render: { ambientOcclusion: 'gtao', renderScale: 0.9, pinned: { dynamicResolution: false } }, lod: { bias: 1.5, hysteresis: 0.2 } });
    expect(h.q.level().id).toBe('mid');
    expect(h.q.diagnostics().source).toBe('project');
    // mid: its AO kind over the project's; the project's scale (the level sets none).
    expect(h.renderControl.diagnostics()).toMatchObject({ ambientOcclusion: 'ssao', renderScale: 0.9 });
    expect(h.q.choose('potato')).toBe(true);
    expect(h.renderControl.diagnostics()).toMatchObject({ ambientOcclusion: 'off', renderScale: 0.5 });
    expect(h.lodTuning.bias).toBe(0.5);
    expect(h.lodTuning.hysteresis).toBe(0.2);
    expect(h.limits[h.limits.length - 1]).toEqual({ shadowMapSize: 512, staticShadowTurnDeg: LIGHTING_TIER_SETTINGS.medium.staticShadowTurnDeg });
    // Its AO, MSAA and upscale stage differ from mid's: one ask for the programs.
    expect(h.programs()).toBe(1);
    // A player's field lays over the level.
    h.q.customize({ renderScale: 0.75 });
    expect(h.renderControl.diagnostics().renderScale).toBe(0.75);
    // ultra: dynamic resolution, but the page pins it off.
    expect(h.q.choose('ultra')).toBe(true);
    expect(h.renderControl.diagnostics()).toMatchObject({ ambientOcclusion: 'gtao', renderScale: 0.75, dynamicResolution: false });
    expect(h.caps).toEqual([2]);
    expect(h.lodTuning.bias).toBe(1.5);
    expect(h.q.diagnostics()).toMatchObject({ level: 'ultra', source: 'chosen', pixelRatioCap: 2, shadowMapSize: 4096, lodBias: 1.5 });
    // An unknown level changes nothing.
    const changes = h.changes();
    expect(h.q.choose('nope')).toBe(false);
    expect(h.q.level().id).toBe('ultra');
    expect(h.changes()).toBe(changes);
    // The same level again applies nothing.
    expect(h.q.choose('ultra')).toBe(true);
    expect(h.changes()).toBe(changes);
  });

  it('the page\'s ?quality= pins the level over a choice; a project edit that drops the chosen level falls back to the highest', () => {
    expect(qualityFromUrl('?quality=potato&x=1')).toBe('potato');
    expect(qualityFromUrl('?x=1')).toBeNull();
    const h = harness(LEVELS, { pinned: 'potato' });
    expect(h.q.level().id).toBe('potato');
    expect(h.q.choose('ultra')).toBe(true);
    expect(h.q.level().id).toBe('potato');
    expect(h.q.diagnostics().source).toBe('page');
    const g = harness(LEVELS);
    g.q.choose('potato');
    g.q.setProject({ qualityLevels: [{ id: 'a' }, { id: 'b', renderScale: 0.8 }] });
    expect(g.q.level().id).toBe('b');
    expect(g.renderControl.diagnostics().renderScale).toBe(0.8);
    // The project's LOD bias changes under a level without its own bias.
    g.q.setProjectLod({ bias: 3 });
    expect(g.lodTuning.bias).toBe(3);
  });

  it('the engine\'s high level, or a project\'s copy of it, lowers a look with post effects a little; the project\'s own setting wins', () => {
    const drawn = (project: QualityProjectLike | null, render: Parameters<typeof createRenderControl>[0], post: boolean): unknown => {
      const h = harness(project, { render });
      h.q.choose('high');
      h.renderControl.apply({ looksPost: () => post, setRender: () => undefined } as unknown as EnvironmentRenderer);
      return h.renderControl.diagnostics().dynamicResolution;
    };
    expect(drawn(null, {}, true)).toBe(true);
    expect(drawn(null, {}, false)).toBe(false);
    expect(drawn(null, { dynamicResolution: false }, true)).toBe(false);
    expect(drawn({ qualityLevels: [{ id: 'low' }, { id: 'high', lighting: 'high', lodBias: 2 }] }, {}, true)).toBe(true);
    expect(drawn({ qualityLevels: [{ id: 'low' }, { id: 'high', lighting: 'high', dynamicResolution: false }] }, {}, true)).toBe(false);
  });

  it('a fixed-scale view (the editor\'s Scene view) draws at full resolution whatever the level says', () => {
    const h = harness(LEVELS, { render: { fixedScale: true } });
    h.q.choose('potato');
    expect(h.renderControl.diagnostics()).toMatchObject({ ambientOcclusion: 'off', renderScale: 1, dynamicResolution: false });
    h.q.choose('ultra');
    expect(h.renderControl.diagnostics()).toMatchObject({ renderScale: 1, dynamicResolution: false });
  });

  it('says the level stays once somebody named it or the device is known, not while it is only the highest for now', () => {
    const intel = { api: 'webgpu' as const, vendor: 'intel', architecture: 'gen-12lp' };
    const h = harness(null);
    expect(h.q.settled()).toBe(false);
    h.q.setDevice(intel);
    expect(h.q.settled()).toBe(true);
    // Named by the page, the project or the player, it is the same whatever the device turns out to be.
    const named = [harness(null, { pinned: 'low' }), harness(LEVELS), harness(null)];
    named[2]!.q.choose('medium');
    for (const { q } of named) {
      expect(q.settled()).toBe(true);
      const level = q.level().id;
      q.setDevice(intel);
      expect(q.level().id).toBe(level);
    }
    // A name the levels do not have picks nothing.
    expect(harness(null, { pinned: 'ultra' }).q.settled()).toBe(false);
  });

  it('the device picks the level when nobody chose one: its tier\'s lighting reaches the surface cache, the level\'s scale the render control', () => {
    const apple = { api: 'webgpu' as const, vendor: 'apple', architecture: 'metal-3' };
    const h = harness(null);
    // Before the renderer is up: the highest, as before.
    expect(h.q.level().id).toBe('high');
    expect(h.surface()).toEqual({ mib: 128, ms: 3, rays: 2, reach: 2 });
    h.q.setDevice(apple);
    expect(h.q.diagnostics()).toMatchObject({ level: 'medium', source: 'device', tier: 'medium', surfaceCacheMiB: 64, surfaceLightMs: 1.5, device: { tier: 'medium', gpu: 'integrated' } });
    expect(h.surface()).toEqual({ mib: 64, ms: 1.5, rays: 1, reach: 1 });
    expect(h.renderControl.diagnostics()).toMatchObject({ renderScale: 0.667, dynamicResolution: true });
    // The engine level's scale is a default: a project's own render_scale and dynamic_resolution stay its own.
    const own = harness(null, { render: { renderScale: 0.5, dynamicResolution: false } });
    own.q.setDevice(apple);
    expect(own.renderControl.diagnostics()).toMatchObject({ renderScale: 0.5, dynamicResolution: false });
    expect(h.envQuality.at(-1)).toBe('medium');
    // The same device again (a renderer made again after a lost device) changes nothing.
    const changes = h.changes();
    h.q.setDevice(apple);
    expect(h.changes()).toBe(changes);
    // The floor GPU (Intel's integrated graphics, this host's Iris Xe) starts at low.
    const floor = harness(null);
    floor.q.setDevice({ api: 'webgpu', vendor: 'intel', architecture: 'gen-12lp' });
    expect(floor.q.diagnostics()).toMatchObject({ level: 'low', source: 'device', tier: 'low', device: { tier: 'low', gpu: 'intel-integrated' } });
    // A player's choice wins over the device.
    expect(h.q.choose('high')).toBe(true);
    expect(h.q.diagnostics()).toMatchObject({ level: 'high', source: 'chosen', tier: 'high' });
    // A project's starting level wins over the device; WebGL 2 is low, its tier low whatever the level.
    const p = harness({ quality: 'high' });
    p.q.setDevice(apple);
    expect(p.q.diagnostics()).toMatchObject({ level: 'high', source: 'project' });
    const gl = harness(null);
    gl.q.setDevice({ api: 'webgl2' });
    expect(gl.q.diagnostics()).toMatchObject({ level: 'low', source: 'device', tier: 'low' });
    expect(gl.surface()).toMatchObject({ ms: 0, mib: 32 });
    gl.q.choose('high');
    expect(gl.q.tier()).toBe('low');
    // A project whose levels name no tier: the device still chooses (the default tier), the lowest on WebGL 2.
    const untiered = harness({ qualityLevels: [{ id: 'a' }, { id: 'b' }] });
    untiered.q.setDevice({ api: 'webgpu', vendor: 'nvidia' });
    expect(untiered.q.diagnostics()).toMatchObject({ level: 'b', source: 'device', tier: 'medium' });
    const untieredGl = harness({ qualityLevels: [{ id: 'a' }, { id: 'b' }] });
    untieredGl.q.setDevice({ api: 'webgl2' });
    expect(untieredGl.q.diagnostics()).toMatchObject({ level: 'a', source: 'device', tier: 'low' });
    // A `?quality=` (or a project's level) the levels lack is passed over for the device's choice, not the highest.
    const typo = harness(null, { pinned: 'ultra' });
    typo.q.setDevice(apple);
    expect(typo.q.diagnostics()).toMatchObject({ level: 'medium', source: 'device' });
    const gone = harness({ quality: 'gone' });
    gone.q.setDevice(apple);
    expect(gone.q.diagnostics()).toMatchObject({ level: 'medium', source: 'device' });
  });

  it("draws a player's own choices over the level they picked, and the level again once they are gone", () => {
    const h = harness(null, { render: { ambientOcclusion: 'gtao' } });
    h.q.choose('low');
    const low = h.q.level();
    const [programs, changes] = [h.programs(), h.changes()];
    // A larger shadow map and a further render scale build no program.
    h.q.customize({ shadows: 4096, renderScale: 0.85 });
    expect(h.programs()).toBe(programs);
    expect(h.changes()).toBe(changes + 1);
    expect(h.q.level()).toMatchObject({ id: 'low', lighting: 'low', shadowMapSize: 4096 });
    expect(h.q.level()).toBe(h.q.level());
    expect(h.limits.at(-1)!.shadowMapSize).toBe(4096);
    expect(h.renderControl.diagnostics()).toMatchObject({ renderScale: 0.85, dynamicResolution: true });
    // One the level does not hold is drawn as well.
    h.q.customize({ shadows: 4096, renderScale: 0.6 });
    expect(h.renderControl.diagnostics().renderScale).toBe(0.6);
    // Bounced light, reflections and an effect are programs, asked for once.
    h.q.customize({ indirectLight: true, reflections: 'medium', bloom: true, ambientOcclusion: 'ssao', frameRateCap: null, water: 'high', textureMemory: 2 });
    expect(h.programs()).toBe(programs + 1);
    expect(h.surface()).toMatchObject({ ms: LIGHTING_TIER_SETTINGS.medium.surfaceLightMs, mib: LIGHTING_TIER_SETTINGS.low.surfaceCacheMiB });
    expect(h.renderControl.diagnostics()).toMatchObject({ ambientOcclusion: 'ssao', renderScale: 0.667 });
    expect([h.q.tier(), h.q.tier('water'), h.q.tier('fog'), h.q.level().frameRateCap]).toEqual(['low', 'high', 'low', undefined]);
    expect(h.q.diagnostics()).toMatchObject({ level: 'low', source: 'chosen', choices: { bloom: true } });
    // Another level under the same choices, then the level alone.
    h.q.choose('high');
    expect(h.q.level()).toMatchObject({ id: 'high', reflections: 'medium', water: 'high' });
    h.q.choose('low');
    h.q.customize({});
    expect(h.q.level()).toBe(low);
    expect(h.renderControl.diagnostics()).toMatchObject({ ambientOcclusion: 'gtao', renderScale: 0.667 });
    expect(h.limits.at(-1)!.shadowMapSize).toBe(2048);
  });

  it('says which level a game starts at here, whichever a player picked since', () => {
    const h = harness(null);
    expect(h.q.starting()).toBe('high');
    h.q.setDevice({ api: 'webgpu', vendor: 'intel', architecture: 'gen-12lp' });
    h.q.choose('high');
    expect([h.q.level().id, h.q.starting()]).toEqual(['high', 'low']);
    // The choices are drawn also before anything named a level.
    const early = harness(null);
    early.q.customize({ antialias: 'none' });
    expect([early.q.needsEnvironment(), early.envQuality.at(-1)]).toEqual([true, 'high']);
    expect(harness(LEVELS).q.starting()).toBe('mid');
  });
});
