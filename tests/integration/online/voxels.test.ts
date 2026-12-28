/**
 * A voxel world everybody digs and builds in: real games with the real
 * worlds (region files on disk, streamed and derived by worker threads, their
 * bodies in the physics), each with only what is near its own player loaded.
 * What one player changes is so for everybody: for who stands beside it, for
 * who comes there later, and for who joins the game afterwards and stands on
 * what was built.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import type { VoxelWorldConnection, VoxelWorldPorts } from '@thirdlight/runtime';
import { chunkGrid, createWorldStore, SHAPE_FULL, VOXEL_ROLE, WorkerPool } from '@thirdlight/voxel';

import { RegionSet } from '../../../tools/voxel-bench/regions';
import { flatGround, putVoxel } from '../../../tools/voxel-bench/scenes';
import { MAT } from '../../../tools/voxel-bench/world-kit';
import { bundleWorker, DiskRegions, nodePoolWorker, REPO, TEST_WORLD_ID } from '../../../tools/voxel-bench/stream-node';
import { box, FRIEND, Party, STAND_Y, T, type Any, type Machine } from './kit';

const grid = chunkGrid(32);
let dir = '';
let workerFile = '';
let files: DiskRegions;

/** Ground at 0 m, 24 m wide and 120 m long: more than twice what a machine loads round its player. A pool in it, x −14 – −8 m and z −4 – 4 m, with water from −2.5 m to −0.5 m. */
beforeAll(async () => {
  const out = join(REPO, 'dist', 'voxel-bench');
  mkdirSync(out, { recursive: true });
  dir = mkdtempSync(join(out, 'online-'));
  workerFile = await bundleWorker('stream-worker-node', join(out, `online-worker-${process.pid}.mjs`));
  const s = createWorldStore(grid);
  flatGround(s, -32, -28, -24, 24, 6, 0);
  flatGround(s, -16, 208, -24, 24, 6, 0);
  for (const [from, to] of [[-24, -8], [8, 24]] as const) flatGround(s, -28, -16, from, to, 6, 0);
  flatGround(s, -28, -16, -8, 8, 1, -5);
  for (let x = -28; x < -16; x += 1) for (let z = -8; z < 8; z += 1) for (let y = -5; y < -1; y += 1) putVoxel(s, x, y, z, MAT.water, VOXEL_ROLE.liquid, SHAPE_FULL);
  for (const [file, bytes] of new RegionSet(s, 'stacked', 512, TEST_WORLD_ID, 0).allFiles()) writeFileSync(join(dir, file), bytes);
  files = new DiskRegions(dir);
}, 120_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(workerFile, { force: true });
});

const SETTINGS = { gravity_y: -20, run_speed: 8, jump_velocity: 8, max_fall_speed: -20, max_slope_climb_deg: 45, min_slope_slide_deg: 30 };
const START = { id: 'spawn-1', components: { transform: T([0, STAND_Y, 0]), playerSpawn: {} } };
/** The top of the floors they build, over the ground. */
const FLOOR = 3.5;
const WORLD = { id: 'world-1', components: { transform: T([0, 0, 0]), voxelWorld: { world: 'ground', ring: { loadRadius: 32, loadHeight: 32 }, collision: { radius: 16, height: 16 } } } };
/** On every character: it digs the ground beside it, builds a floor over the place it is at (the start, or the far end), and goes to the far end, there up on the floor. */
const DIGGER = {
  ...FRIEND,
  entities: [{ localId: 'root', components: { transform: T([0, 0, 0]), controller: {}, behavior: { behaviorId: 'digger', values: {} } } }],
};
const digger = {
  owns: [],
  text: `export default { instantiate() { return {}; }, step(state, ctx) {
    if (ctx.phase !== 'intent') return;
    const [x, , z] = ctx.world.transform(ctx.entityId).position;
    if (ctx.input.pressed('fire')) ctx.voxels.dig({ center: [x, 0, z - 3], radius: 1.2 });
    if (ctx.input.pressed('jump')) ctx.character.place([80, x < 40 ? ${STAND_Y} : ${FLOOR + STAND_Y}, z]);
    const over = x < 40 ? 0 : 80;
    if (ctx.input.pressed('interact')) ctx.voxels.set({ min: [over - 3, ${FLOOR - 0.5}, -3], max: [over + 3, ${FLOOR}, 3] }, { material: ${MAT.stone}, role: ${VOXEL_ROLE.wall} });
  } };\n`,
};

function voxelPorts(): VoxelWorldPorts {
  return {
    materials: [],
    open: async (): Promise<VoxelWorldConnection> => ({ grid, worldId: TEST_WORLD_ID, source: files.source(grid, 'stacked', 512), pool: new WorkerPool({ size: 1, create: () => nodePoolWorker(workerFile), timeoutMs: 30_000, maxQueued: 256 }) }),
  };
}

let party: Party | null = null;
afterEach(async () => {
  await party?.end();
  party = null;
});
const nothingWrong = (...machines: Machine[]): void => {
  for (const m of machines) expect([m.errors(), m.problems]).toEqual([[], []]);
};
const slotOf = (m: Machine): number => m.rt.players.view().find((p: Any) => p.local).slot;
const own = (m: Machine): number[] => m.at(m.character(slotOf(m))!)!;
/** The material at a point (null: not loaded there; 0: air). */
const at = (m: Machine, p: readonly number[]): number | null => m.rt.entities.voxels.api.get(p[0], p[1], p[2])?.material ?? null;

/** Run until something is so: the workers that read and build the world take their own time. */
async function until(what: string, is: () => boolean): Promise<void> {
  for (let i = 0; i < 600; i += 1) {
    if (is()) return;
    await party!.run(0.05);
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`it never happened: ${what}`);
}

async function tap(m: Machine, action: string): Promise<void> {
  m.hold = { [action]: { v: 1, p: 'pressed' } };
  await party!.run(1 / 120);
  m.hold = {};
}

describe('a voxel world everybody changes', () => {
  it('is dug and built in by one player for all, near and far, and for who joins later', async () => {
    party = await Party.of({ entities: [WORLD, START], settings: SETTINGS, content: { players: { max: 4, character: 'friend' }, prefabs: [DIGGER] }, scripts: { digger } });
    const more = { voxelPorts: voxelPorts() };
    const server = await party.serve({}, more);
    const ann = await party.player('ann', more);
    const bob = await party.player('bob', more);
    await party.gather(ann, bob);
    // Beside each other: what Ann digs and builds is there for Bob.
    const hole = [own(ann)[0]!, -0.3, own(ann)[2]! - 3];
    const floor = [0, FLOOR - 0.25, 0];
    await until('the ground is there', () => [server, ann, bob].every((m) => (at(m, hole) ?? 0) > 0));
    await tap(ann, 'fire');
    await tap(ann, 'interact');
    expect([at(ann, hole), at(ann, floor)]).toEqual([0, MAT.stone]);
    await until('everybody has both', () => [server, bob].every((m) => at(m, hole) === 0 && at(m, floor) === MAT.stone));

    // Bob goes where Ann has nothing loaded, digs and builds there.
    await tap(bob, 'jump');
    await until('Bob is far away', () => own(bob)[0]! > 72 && at(bob, [own(bob)[0]!, -0.3, own(bob)[2]! - 3]) !== null);
    const far = [[own(bob)[0]!, -0.3, own(bob)[2]! - 3], [80, FLOOR - 0.25, 0]] as const;
    // While a world's changes are on their way nobody stands or falls there: Bob stays up in the air until they are in.
    bob.rt.entities.voxels.awaitChanges('ground', true);
    await tap(bob, 'jump');
    await party.run(0.5);
    expect(own(bob)[1]).toBeCloseTo(FLOOR + STAND_Y, 2);
    bob.rt.entities.voxels.awaitChanges('ground', false);
    await until('Bob is down again', () => Math.abs(own(bob)[1]! - STAND_Y) < 0.05);
    await tap(bob, 'fire');
    await tap(bob, 'interact');
    await until('the server has both', () => at(server, far[0]) === 0 && at(server, far[1]) === MAT.stone);
    expect(far.map((p) => at(ann, p))).toEqual([null, null]);
    // Ann comes there too.
    await tap(ann, 'jump');
    await until('Ann has both', () => at(ann, far[0]) === 0 && at(ann, far[1]) === MAT.stone);

    // Cyd joins when all of it is done, beside Ann, who is up on the floor: it holds them from the first moment.
    await tap(ann, 'jump');
    await until('Ann is on the floor', () => Math.abs(own(ann)[1]! - FLOOR - STAND_Y) < 0.05);
    const cyd = await party.player('cyd', more);
    await until('Cyd has the ground as it was made', () => at(cyd, floor) === 0);
    cyd.rt.online.join({ address: 'here' });
    const missing = (): string[] => cyd.rt.entities.voxels.waitsFor(new Set([WORLD.id]), { reports: 0, nearSettled: true }, true);
    await until('Cyd waits for the changes', () => missing().some((m) => m.includes('its changes from the server')));
    await until('Cyd is in', () => cyd.state === 'in' && typeof cyd.character(slotOf(cyd)) === 'string');
    const heights: number[] = [];
    await until('Cyd has both, and stood there a while', () => {
      heights.push(own(cyd)[1]!);
      return at(cyd, far[0]) === 0 && at(cyd, far[1]) === MAT.stone && heights.length > 40;
    });
    expect(missing()).toEqual([]);
    expect(Math.min(...heights)).toBeGreaterThan(FLOOR + STAND_Y - 0.1);
    nothingWrong(server, ann, bob, cyd);
  }, 120_000);

  it('is hit once by everybody, whoever hits, and its rubble lies in the same place for all', async () => {
    const material = (materialId: string, voxel: object): object => ({ materialId, name: materialId, shader: 'standard', params: {}, textures: {}, voxel });
    const materials = [
      material('stone', { id: MAT.stone, use: 'construction', damage: { looks: [{ material: 'broken', from: 8 }], rubble: { material: 'gravel', share: 1 } } }),
      material('broken', { id: MAT.brick, use: 'construction' }),
      material('gravel', { id: MAT.gravel, use: 'terrain' }),
    ];
    /** Hits the wall that `builder` puts up, and says what it was answered. */
    const hitter = {
      owns: [],
      text: `export default { instantiate() { return {}; }, step(state, ctx) {
        if (ctx.phase !== 'intent') return;
        if (ctx.input.pressed('fire')) ctx.ui.set('answer', JSON.stringify(ctx.voxels.damage({ at: [0.25, 1.25, -2.75] }, { amount: 4 })));
        if (ctx.input.pressed('interact')) ctx.ui.set('answer', JSON.stringify(ctx.voxels.damage({ at: [0.25, 1.25, -2.75] }, { amount: -1 })));
      } };\n`,
    };
    const builder = {
      owns: [],
      text: `export default { instantiate() { return {}; }, step(state, ctx) {
        if (!state.built) state.built = ctx.voxels.set({ min: [-2, 0, -3], max: [2, 3, -2.5] }, { material: ${MAT.stone}, role: ${VOXEL_ROLE.wall} }).ok;
      } };\n`,
    };
    party = await Party.of({
      entities: [WORLD, START, { id: 'builder', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'builder', values: {} } } }],
      settings: SETTINGS,
      content: { players: { max: 4, character: 'friend' }, materials, prefabs: [{ ...DIGGER, entities: [{ localId: 'root', components: { transform: T([0, 0, 0]), controller: {}, behavior: { behaviorId: 'hitter', values: {} } } }] }] },
      scripts: { hitter, builder },
    });
    const more = { voxelPorts: voxelPorts() };
    const server = await party.serve({}, more);
    const ann = await party.player('ann', more);
    const bob = await party.player('bob', more);
    const all = [server, ann, bob];
    await party.gather(ann, bob);
    const answered = (m: Machine): unknown => JSON.parse(String(m.rt.uiView().players?.find((p: Any) => p.slot === slotOf(m))?.model['answer'] ?? m.rt.uiView().model['answer']));
    const shape = (m: Machine, p: readonly number[]): number | null => m.rt.entities.voxels.api.get(p[0], p[1], p[2])?.shape ?? null;
    const target = [0.25, 1.25, -2.75];
    const beside = [0.75, 1.25, -2.75];
    await until('the wall stands', () => all.every((m) => shape(m, target) === SHAPE_FULL && shape(m, beside) === SHAPE_FULL));
    // One after the other, and each hit takes its amount once: on the machine that asked for it too.
    for (const [who, left] of [[ann, 11], [bob, 7], [ann, 3]] as const) {
      await tap(who, 'fire');
      await until(`it is at ${left} for everybody`, () => all.every((m) => shape(m, target) === left));
      await party.run(0.3);
      expect(all.map((m) => shape(m, target))).toEqual([left, left, left]);
    }
    expect(answered(ann)).toEqual({ ok: true, edit: 0, cells: 0, damaged: 0, broken: 0 });
    // What is no hit is said so at once, and nobody else hears of it.
    await tap(bob, 'interact');
    expect(answered(bob)).toMatchObject({ ok: false, reason: 'invalid' });

    // The last one breaks it: the hole, its rim and its rubble are the same cells for all.
    await tap(bob, 'fire');
    await until('it is gone for everybody', () => all.every((m) => at(m, target) === 0 && shape(m, beside) === 8));
    const lies = (m: Machine): string => {
      const out: string[] = [];
      for (let x = -4; x < 4; x += 0.5) for (let y = -1; y < 2; y += 0.5) for (let z = -5; z < 0; z += 0.5) {
        const v = m.rt.entities.voxels.api.get(x + 0.25, y + 0.25, z + 0.25);
        if (v?.material === MAT.gravel) out.push(`${x},${y},${z}=${v.shape}`);
      }
      return out.join(' ');
    };
    await until('the rubble lies for everybody', () => all.every((m) => lies(m) !== ''));
    expect([lies(ann), lies(bob)]).toEqual([lies(server), lies(server)]);
    nothingWrong(...all);
  }, 120_000);

  it('has water that things fall into with a splash and float in for everybody, lower with somebody on them', async () => {
    const sailor = {
      owns: [],
      text: `export default { instantiate() { return {}; }, step(state, ctx) {
        if (ctx.phase !== 'intent') return;
        if (ctx.input.pressed('fire')) ctx.body.setVelocity('raft', [0, -1, 0]);
        if (ctx.input.pressed('interact')) {
          const [x, y, z] = ctx.world.transform('raft').position;
          ctx.character.place([x, y + ${0.2 + STAND_Y}, z]);
        }
      } };\n`,
    };
    // On an object that every machine has for itself.
    const ears = {
      owns: [],
      text: `export default { instantiate() { return { heard: [] }; }, step(state, ctx) {
        for (const e of ctx.water.events()) if (e.entity === 'raft') { state.heard.push(e.type + (e.speed < -2 ? ' fast' : ' slowly')); ctx.ui.set('heard', state.heard.join()); }
      } };\n`,
    };
    party = await Party.of({
      entities: [
        WORLD,
        START,
        box('raft', [-11, 1.5, 0], [0.6, 0.2, 0.6], { physicsBody: { density: 300, startAsleep: true } }),
        { id: 'ears', components: { transform: T([0, -5, 0]), behavior: { behaviorId: 'ears', values: {} } } },
      ],
      settings: SETTINGS,
      content: { players: { max: 4, character: 'friend' }, materials: [{ materialId: 'water', name: 'Water', shader: 'standard', params: {}, textures: {}, voxel: { id: MAT.water, use: 'liquid', fluid: { waves: { amplitude: 0.1 } } }, physical: { density: 1000 } }], prefabs: [{ ...DIGGER, entities: [{ localId: 'root', components: { transform: T([0, 0, 0]), controller: {}, behavior: { behaviorId: 'sailor', values: {} } } }] }] },
      scripts: { sailor, ears },
    });
    const more = { voxelPorts: voxelPorts() };
    const server = await party.serve({}, more);
    // The server's game has run for a while when they start theirs.
    await party.run(1.7);
    const ann = await party.player('ann', more);
    const bob = await party.player('bob', more);
    const all = [server, ann, bob];
    await party.gather(ann, bob);
    await until('the pool is there', () => all.every((m) => at(m, [-11, -1, 0]) === MAT.water));
    // A body over ground whose collision is still to come waits for it, and takes no push.
    await until('the raft can be moved', () => all.every((m) => !m.rt.chars.suspension.has('raft')));
    await party.run(0.5);
    expect(all.map((m) => m.at('raft')![1])).toEqual([1.5, 1.5, 1.5]);
    const drifts = (m: Machine): string[] => m.rt.entities.voxels.floating.adrift.map((a: Any) => a.id);
    await tap(ann, 'fire');
    await until('it floats for everybody', () => all.every((m) => drifts(m).join() === 'raft'));
    await party.run(4);
    for (const m of all) expect(m.rt.uiView().model['heard']).toBe('fluidEnter fast');
    // Its height over the waves there, which are the same on every machine, whenever its game began.
    const over = (m: Machine): number => {
      const [x, y, z] = m.at('raft')! as [number, number, number];
      return y - m.rt.entities.voxels.water.api.at(x, y - 0.5, z).surfaceY;
    };
    const heights: number[] = [];
    const alone: number[] = [];
    for (let i = 0; i < 20; i += 1) {
      await party.run(0.1);
      heights.push(server.at('raft')![1]!);
      alone.push(...all.map(over));
    }
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.05);
    expect(Math.max(...alone) - Math.min(...alone)).toBeLessThan(0.02);

    // Bob steps on it: it carries him along on every screen, lower in the water.
    await tap(bob, 'interact');
    await party.run(1.5);
    const him = server.character(slotOf(bob))!;
    const deck = (m: Machine): number[] => m.at(him)!.map((v, i) => v - m.at('raft')![i]!);
    const stood = deck(bob);
    expect(stood[1]).toBeCloseTo(0.2 + STAND_Y, 1);
    for (let i = 0; i < 10; i += 1) {
      await party.run(0.1);
      for (const m of all) deck(m).forEach((v, k) => expect(Math.abs(v - stood[k]!)).toBeLessThan(0.1));
      for (const m of all) expect(over(m)).toBeLessThan(Math.min(...alone) - 0.03);
    }
    nothingWrong(...all);
  }, 120_000);
});
