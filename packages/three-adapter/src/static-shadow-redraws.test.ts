/**
 * What draws the key light's cached static shadow map again, counted: a moving sun by its quality tier's turn step
 * (the schedule the cached node keeps), and stamped models fading between their model and their cells through a real
 * render graph, fader, batcher and static-change feed (the stamped cut decides the fades; the mask is a stand-in
 * answering one level for every chunk, as in stamped-band.test.ts). Counts of draws and regroups, never time.
 */
import * as THREE from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { DEFAULT_QUALITY_LEVELS, levelLighting, resolveVoxelWorld } from '@thirdlight/project-model';

import { BATCH_KEY, createAutoBatcher } from './batching';
import { checkStaticCasters, StaticMapSchedule } from './cached-shadow-schedule';
import type { SceneAdapterModels } from './models';
import { PartFades } from './part-fades';
import { RenderGraph } from './render-graph';
import { DrawnCasters, STATIC_CASTER_KEY, StaticShadowRevision, type StaticChangeSource } from './shadow-casters';
import { applyStampedCut, StampedDrawCut, type VoxelDrawnLevels } from './stamped-draw-cut';
import { STATIC_KEY } from './static-merge';
import { eyeAt } from './view-eyes';

const LEVEL = (id: string) => DEFAULT_QUALITY_LEVELS.find((l) => l.id === id)!;
const LOW = LEVEL('low');

/** Redraws of a static map whose camera stands still while the sun turns `degPerFrame` a frame for `frames` frames. */
function sunRedraws(turnDegrees: number, degPerFrame: number, frames: number): { draws: number; turns: number; steps: number } {
  const schedule = new StaticMapSchedule(turnDegrees);
  const point = new THREE.Vector3(12, 3, -40);
  const dir = new THREE.Vector3();
  let draws = 0;
  for (let i = 0; i <= frames; i += 1) {
    // The sun's path in one plane: successive directions are exactly `degPerFrame` apart.
    const a = THREE.MathUtils.degToRad(30 + i * degPerFrame);
    dir.set(Math.cos(a), -Math.sin(a), 0);
    schedule.follow(point, dir, 8);
    if (schedule.pending) {
      draws += 1;
      schedule.drawn();
    }
  }
  const by = schedule.drawsBy();
  // The first placing is a turn from no direction at all: only the later ones are the sun's.
  return { draws, turns: by.turn - 1, steps: by.step };
}

describe('the static shadow map under a moving sun', () => {
  it('is drawn again once per tier turn step: every third frame of a fast day at low and medium, every second at high', () => {
    // A two-minute day at 30 Hz: 3° a second, 0.1° a frame, for 10 s.
    const perFrame = 0.1;
    const frames = 300;
    const counts = new Map<string, number>();
    for (const id of ['low', 'medium', 'high']) {
      const turn = levelLighting(LEVEL(id)).staticShadowTurnDeg;
      const r = sunRedraws(turn, perFrame, frames);
      // The first draw (the map has none yet), then one a turn of more than the step.
      expect(r.draws).toBe(r.turns + 1);
      // A still camera: the map's region never steps (a turn moves the frame and counts as the turn).
      expect(r.steps).toBe(0);
      counts.set(id, r.turns);
    }
    expect(counts.get('low')).toBe(frames / 3);
    expect(counts.get('medium')).toBe(frames / 3);
    // Its step is this day's turn a frame: at least that one frame passes between two redraws.
    expect(counts.get('high')).toBeGreaterThan(frames / 3);
    expect(counts.get('high')).toBeLessThan(frames);
  });

  it('a still sun draws it once; a new turn step takes effect at once, from the direction it was drawn along', () => {
    expect(sunRedraws(levelLighting(LOW).staticShadowTurnDeg, 0, 100)).toEqual({ draws: 1, turns: 0, steps: 0 });
    const s = new StaticMapSchedule(0.25);
    const p = new THREE.Vector3();
    const at = (deg: number): THREE.Vector3 => new THREE.Vector3(Math.cos(THREE.MathUtils.degToRad(deg)), -Math.sin(THREE.MathUtils.degToRad(deg)), 0);
    s.follow(p, at(40), 8);
    s.drawn();
    s.follow(p, at(40.1), 8);
    expect(s.pending).toBe(false);
    // The tier changes to a finer step: the 0.1° already turned is past it.
    s.setTurnDegrees(0.05);
    s.follow(p, at(40.1), 8);
    expect(s.pending).toBe(true);
    s.drawn();
    expect(s.drawsBy()).toEqual({ turn: 2, step: 0, stepAlong: 0, shift: 0, patch: 0, added: 0, change: 0, other: 1, missed: 0, within: 0, anywhere: 0, look: 0, withinBy: {} });
  });
});

const WORLD = { world: 'w' };
const FADE_S = resolveVoxelWorld(WORLD, LOW).draw.fadeS;
const MODELS = { assets: [{ assetId: 'tree', version: 1, sourceDigest: 'a'.repeat(64), stamped: true }], animation: [] } as unknown as SceneAdapterModels;

/**
 * `n` stamped static models of one mesh (one instanced batch) about 100 m off a camera at the origin, casting or not,
 * and a frame that runs the stamped cut, the graph, the batcher and the cached node's static check in the adapter's
 * order: what each frame cost in regroups and static map draws.
 */
function fadeBench(n: number, casts: boolean) {
  const scene = new THREE.Scene();
  const graph = new RenderGraph(scene, () => false);
  const fades = new PartFades();
  scene.add(fades.group);
  graph.setFader(fades);
  const revision = new StaticShadowRevision();
  const report = (where: THREE.Object3D | null): void => (where === null ? revision.bump() : revision.touched(where));
  graph.onStaticChange(report);
  const batcher = createAutoBatcher(scene, { park: (o, on) => graph.park(o, on), staticChanged: report });
  graph.setMembership(batcher);
  const cut = new StampedDrawCut();
  graph.addEntity('world', null);
  cut.realized({ id: 'world', components: { voxelWorld: WORLD } }, 'main');
  const geometry = new THREE.BoxGeometry(1, 20, 1).translate(0, 10, 0);
  const material = new THREE.MeshStandardMaterial();
  for (let i = 0; i < n; i += 1) {
    const id = `tree${i}`;
    graph.addEntity(id, null);
    graph.world.setLocal(id, [100, 0, i * 3], [0, 0, 0, 1], [1, 1, 1]);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.userData[BATCH_KEY] = true;
    mesh.userData[STATIC_KEY] = 'main';
    mesh.castShadow = casts;
    graph.nodeFor(id)!.add(mesh);
    cut.realized({ id, static: true, components: { model: { asset: { assetId: 'tree' } } } }, 'main');
  }
  graph.update();
  const level = { now: 1 as number | null, levels: null as unknown as VoxelDrawnLevels };
  level.levels = { at: (w) => (w === 'w' ? level.now : undefined), version: () => 0 };
  const camera = new THREE.PerspectiveCamera();
  camera.position.set(0, 1.7, 0);
  camera.updateMatrixWorld();
  // The cached node's check: a change anywhere, or one reported within the map's reach (everything here).
  const schedule = new StaticMapSchedule(levelLighting(LOW).staticShadowTurnDeg);
  let drawnAt = -1;
  const frame = (nowS: number): { regroups: number; draws: number; fading: number } => {
    applyStampedCut(cut, graph, MODELS, LOW, eyeAt(0, 1.7, 0), level.levels, nowS);
    graph.update();
    graph.updateLods(camera);
    batcher.update(camera);
    if (revision.drain(() => true)) schedule.due('within');
    if (revision.value !== drawnAt) schedule.due('anywhere');
    let draws = 0;
    if (schedule.pending) {
      draws = 1;
      schedule.drawn();
      drawnAt = revision.value;
    }
    return { regroups: batcher.diagnostics().regroups, draws, fading: fades.drawn };
  };
  return { level, frame, batcher };
}

describe('stamped models fading and the static shadow map', () => {
  it('models whose fades start or end in one frame cost one regroup and one draw; a fade under way costs none', () => {
    const n = 8;
    const b = fadeBench(n, true);
    b.frame(10);
    expect(b.batcher.diagnostics().groups).toBe(1);
    expect(b.frame(11)).toEqual({ regroups: 0, draws: 0, fading: 0 });
    // Their chunks go to the far field: whole at the flip, then every one thins out (out of its batch, its copy drawn).
    b.level.now = null;
    expect(b.frame(20)).toEqual({ regroups: 0, draws: 0, fading: 0 });
    expect(b.frame(20 + FADE_S / 2)).toEqual({ regroups: 1, draws: 1, fading: n });
    expect(b.frame(20 + (FADE_S * 3) / 4)).toEqual({ regroups: 0, draws: 0, fading: n });
    // Gone: the copies go, nothing the map holds changed.
    expect(b.frame(20 + FADE_S + 0.01)).toEqual({ regroups: 0, draws: 0, fading: 0 });
    // The cells give way: they thin in as copies (no caster yet), and come back whole together.
    b.level.now = 1;
    expect(b.frame(40)).toEqual({ regroups: 0, draws: 0, fading: 0 });
    expect(b.frame(40 + FADE_S / 2)).toEqual({ regroups: 0, draws: 0, fading: n });
    expect(b.frame(40 + FADE_S + 0.01)).toEqual({ regroups: 1, draws: 1, fading: 0 });
    expect(b.frame(41 + FADE_S)).toEqual({ regroups: 0, draws: 0, fading: 0 });
  });

  it('models that cast no shadow fade in and out without a draw of the static map', () => {
    const n = 8;
    const b = fadeBench(n, false);
    b.frame(10);
    expect(b.frame(11).draws).toBe(0);
    b.level.now = null;
    b.frame(20);
    // Their batch is regrouped (the copies draw them now), the map is not drawn.
    expect(b.frame(20 + FADE_S / 2)).toEqual({ regroups: 1, draws: 0, fading: n });
    expect(b.frame(20 + FADE_S + 0.01).draws).toBe(0);
    b.level.now = 1;
    b.frame(40);
    expect(b.frame(40 + FADE_S + 0.01)).toEqual({ regroups: 1, draws: 0, fading: 0 });
  });
});

/**
 * A field of static casters under a fixed sun, the camera turning in place, its static map checked each frame in the
 * cached node's order (reported changes drained against the map's reach, then the casters checked, then drawn).
 * What this proves is the bookkeeping of a caster change's parts, not why a game's map is drawn again.
 */
describe('the static map redraws counted by part', () => {
  it('counts each part of a caster change apart, a frame with two parts once under change, and a held miss under none', () => {
    const schedule = new StaticMapSchedule(levelLighting(LOW).staticShadowTurnDeg);
    const revision = new StaticShadowRevision();
    const drawnWith = new DrawnCasters();
    const geometry = new THREE.BoxGeometry(1, 2, 1);
    const field = Array.from({ length: 12 }, (_, i) => {
      const m = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
      m.userData[STATIC_CASTER_KEY] = true;
      m.position.set((i % 4) * 5, 1, Math.floor(i / 4) * 5);
      m.updateMatrixWorld();
      return m;
    });
    // The map's reach: 40 m round the field (a sphere's centre within it).
    const reach = (s: THREE.Sphere): boolean => s.center.length() < 40;
    const sun = new THREE.Vector3(0.4, -1, 0.3).normalize();
    const point = new THREE.Vector3(7, 0, 5);
    // Drawn at the revision it starts from (the node's first draw is its `other`).
    let drawnAt = revision.value;
    let draws = 0;
    const frame = (missed: boolean): void => {
      // Turning in place: the followed point and the sun stay; neither a step nor a turn.
      schedule.follow(point, sun, 8);
      const hits = new Set<StaticChangeSource>();
      if (revision.drain(reach, hits)) schedule.dueWithin(hits);
      checkStaticCasters(schedule, revision, drawnAt, missed, drawnWith, { membersOf: () => null });
      if (!schedule.pending) return;
      draws += 1;
      drawnWith.clear();
      for (const m of field) drawnWith.add(m);
      drawnAt = revision.value;
      schedule.drawn();
    };
    const zero = { turn: 0, step: 0, stepAlong: 0, shift: 0, patch: 0, added: 0, change: 0, other: 0, missed: 0, within: 0, anywhere: 0, look: 0, withinBy: {} };
    // The first frame places and draws it (a turn from no direction, and the map's first draw).
    frame(false);
    expect(schedule.drawsBy()).toEqual({ ...zero, turn: 1, other: 1 });
    for (let i = 0; i < 36; i += 1) frame(false);
    expect(draws).toBe(1);
    // The dynamic pass met a static caster the map lacks.
    frame(true);
    // A held caster's material changed in place.
    field[3]!.material.needsUpdate = true;
    frame(false);
    // A change anywhere; then one reported within reach; one outside it draws nothing.
    revision.bump();
    frame(false);
    revision.touched(field[5]!);
    frame(false);
    const far = new THREE.Mesh(geometry);
    far.position.set(500, 0, 500);
    far.updateMatrixWorld();
    revision.touched(far);
    frame(false);
    expect(schedule.drawsBy()).toEqual({ ...zero, turn: 1, other: 1, change: 4, missed: 1, look: 1, anywhere: 1, within: 1, withinBy: { mesh: 1 } });
    // Two parts in one frame: each counted, the change once.
    revision.bump();
    frame(true);
    expect(schedule.drawsBy()).toEqual({ ...zero, turn: 1, other: 1, change: 5, missed: 2, look: 1, anywhere: 2, within: 1, withinBy: { mesh: 1 } });
    // While a hold is in force a miss draws nothing; when it goes, what it held is drawn once (reported within reach).
    revision.hold(true);
    revision.touched(field[0]!);
    frame(true);
    frame(true);
    revision.hold(false);
    frame(false);
    expect(schedule.drawsBy()).toEqual({ ...zero, turn: 1, other: 1, change: 6, missed: 2, look: 1, anywhere: 2, within: 2, withinBy: { mesh: 2 } });
    expect(draws).toBe(7);
  });
});
