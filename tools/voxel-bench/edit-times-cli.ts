/**
 * Edit-time costs on staging's town, over HTTP against the running staging backend
 * (`node tools/voxel-bench/run.mjs edit-times [--source bench-town-forest] [--rounds 20] [--grow-density D] [--grow-far no]`):
 * the town (or a cached bench world) is copied with hard links beside it as a project of its own, the commands are
 * timed on the copy, and the copy is left for the caller to delete once staging is stopped (`--copy` names it).
 *
 * - **plain**: a `setTransform` of a plain group, `--rounds` times (what every command pays).
 * - **stroke**: a 2 × 2 m paint of the ground at `--at x,z` (the plants' follow-up of a stroke), the far field read
 *   after it (its follow-up), its undo, the far field again.
 * - **grow**: a dressing with one sparse large species named by the town's grass (a large species on a widely used
 *   material), the far field after it, its undo and the dressing's, the far field after each.
 *
 * Every number is the wall clock of one HTTP answer (recorded, never asserted); a step's plant tiles are made after
 * it answers and waited for (the bench API's `withPlantsSettled`): `plants` gives the answer's time and the tiles'.
 * Engine-owned test data.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { commandEnvelope } from '../../tests/support/commands';
import { linkCopyProject } from './bench-world';
import { benchApi } from './flight-camera';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
};

const ms = (t0: number): number => Number((performance.now() - t0).toFixed(1));

async function main(): Promise<void> {
  const origin = arg('origin', 'http://127.0.0.1:4180');
  const root = arg('root', join(homedir(), 'thirdlight-staging-p45'));
  const token = readFileSync(join(root, 'owner-token'), 'utf8').trim();
  const source = arg('source', 'bench-town-forest');
  const copy = arg('copy', `edit-times-${source}`);
  const world = arg('world', 'far');
  const rounds = Number(arg('rounds', '20'));
  const parts = arg('parts', 'plain,stroke,grow').split(',');
  const at = arg('at', '0,-850').split(',').map(Number) as [number, number];
  const density = Number(arg('grow-density', '0.0005'));
  // The far follow-up of a town-wide grow ran past 35 min: `--grow-far no` leaves its reads out.
  const growFar = arg('grow-far', 'yes') !== 'no';
  const out = arg('out', '');
  const projects = join(root, 'projects');
  const made = linkCopyProject(join(projects, source), join(projects, copy), copy, `Edit times (${source})`);
  console.log(`edit-times: ${copy} copied from ${source} (${made.linked} linked, ${made.copied} written)`);
  const b = benchApi({ origin, token, project: copy, clientId: 'voxel-bench-edit-times' });
  const raw = async (op: string, args: Record<string, unknown>): Promise<{ ms: number; json: Record<string, unknown> }> => {
    const rev = op === 'editVoxels' ? undefined : await b.revision();
    const t0 = performance.now();
    const r = await b.api('commands', commandEnvelope(op, copy, rev, args, 'voxel-bench-edit-times'));
    return { ms: ms(t0), json: r.json };
  };
  const must = async (op: string, args: Record<string, unknown>): Promise<{ ms: number; json: Record<string, unknown> }> => {
    const r = await raw(op, args);
    if (r.json['ok'] !== true) throw new Error(`${op}: ${JSON.stringify(r.json).slice(0, 500)}`);
    return r;
  };
  const far = async (): Promise<number> => {
    const t0 = performance.now();
    await b.api(`voxels/${world}/far`, {}, 'GET');
    return ms(t0);
  };
  // The step answers before its plant tiles: its answer's time, and the wall clock from the answer to the tiles landing.
  const plantsOf = (j: Record<string, unknown>): unknown => ({ answerMs: j['answerMs'] ?? null, tilesMs: j['plantsMs'] ?? null, worlds: ((j['plants'] as Array<Record<string, unknown>> | undefined) ?? []).map((p) => ({ tiles: p['tiles'], written: (p['written'] as unknown[] | undefined)?.length ?? 0, plants: p['plants'], ms: Math.round(Number(p['ms'])) })) });
  const facts: Record<string, unknown> = { source, copy, rounds, at, density };
  // The far cache read once first: what the copy's open builds is not in a command's time.
  facts['farOpen'] = await far();
  if (parts.includes('plain')) {
    const made = await must('createEntity', { sceneId: 'scene-main', parentId: null, kind: 'group', name: 'Edit-time probe', transform: { position: [0, 0, 0] } });
    const id = String(made.json['createdId']);
    const times: number[] = [];
    for (let i = 0; i < rounds; i++) times.push((await must('setTransform', { entityId: id, transform: { position: [i % 2 === 0 ? 1 : 2, 0, 0] } })).ms);
    const sorted = [...times].sort((a, c) => a - c);
    facts['plain'] = { create: made.ms, median: sorted[Math.floor(sorted.length / 2)], min: sorted[0], max: sorted[sorted.length - 1] };
    console.log(`edit-times: plain ${JSON.stringify(facts['plain'])}`);
  }
  if (parts.includes('stroke')) {
    const h = await b.api('commands', { op: 'queryVoxels', projectId: copy, args: { world, heights: { min: at, max: at, step: 1 } } });
    const top = ((h.json['heights'] as { heights?: Array<number | null> } | undefined)?.heights ?? [])[0];
    if (typeof top !== 'number') throw new Error(`no ground at ${at.join(',')}: ${JSON.stringify(h.json).slice(0, 300)}`);
    const c = (v: number): number => Math.floor(v / 0.5 + 1e-9);
    const y = c(top) - 1;
    const command = { v: 3, grid: 0, kind: 'fill', min: [c(at[0]), y, c(at[1])], max: [c(at[0]) + 3, y, c(at[1]) + 3], mode: 'paint', voxel: { material: 2, wetness: 0 } };
    const s = await must('editVoxels', { world, command });
    const f1 = await far();
    const u = await must('undo', {});
    const f2 = await far();
    facts['stroke'] = { ms: s.ms, plants: plantsOf(s.json), far: f1, undo: u.ms, undoPlants: plantsOf(u.json), farAfterUndo: f2 };
    console.log(`edit-times: stroke ${JSON.stringify(facts['stroke'])}`);
  }
  if (parts.includes('grow')) {
    const grass = (JSON.parse(readFileSync(join(projects, copy, 'assets', 'materials', 'voxel-grass.material.json'), 'utf8')) as { data: Record<string, unknown> }).data;
    const dressing = { dressingFormat: 1, dressingId: 'edit-times-woods', name: 'Edit times woods', species: [{ model: 'basic-tree', class: 'large', density, spacing: 20, scale: [0.8, 1.2], seed: 5, conditions: { slope: { max: 25 }, sky: true, waterDepth: { max: 0 } } }] };
    const d = await must('setDressing', { dressing });
    const g = await must('setMaterial', { material: { ...grass, voxel: { ...(grass['voxel'] as Record<string, unknown>), dressing: dressing.dressingId } } });
    const f1 = growFar ? await far() : null;
    const u = await must('undo', {});
    const f2 = growFar ? await far() : null;
    const u2 = await must('undo', {});
    facts['grow'] = { dressing: d.ms, ms: g.ms, plants: plantsOf(g.json), props: g.json['props'] ?? null, far: f1, undo: u.ms, undoPlants: plantsOf(u.json), farAfterUndo: f2, undoDressing: u2.ms };
    console.log(`edit-times: grow ${JSON.stringify(facts['grow'])}`);
  }
  if (out !== '') writeFileSync(out, `${JSON.stringify(facts, null, 1)}\n`);
  console.log('edit-times: done (the copy stays: delete it once staging is stopped)');
}

void main().catch((e: unknown) => {
  console.error(`edit times: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
