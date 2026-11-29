/**
 * The bench stand's rule-grown woods, placed on staging before the cover run and taken out after it
 * (`node tools/voxel-bench/run.mjs stand-woods place|remove`): a tree model made by code with `_COL` parts (the
 * dense test tree) imported into `assets/bench-woods/` with its two stamp materials, a dressing whose one large
 * species is that tree, an instance of the town's grass naming it, and one paint of a patch of the stand's lot with
 * that instance; the large-plant set grows its trees there, stamped into the overlay and drawn as stored copies, never
 * scene objects. Picture L27 shows them beside the stand's hand-placed trees.
 *
 * **Why apart from the cover run**: a change of what the worlds' materials grow makes every plant tile of every world
 * again, so naming the dressing on the 8 km town makes its tiles again for minutes, more than a picture run's
 * steps may wait. `place` waits for it in a call of its own; `remove` paints the patch back to grass and deletes
 * what `place` made (a table with no large species writes no tile job), each a command of its own, newest first. The
 * far cache is read at the end of each so the backend builds what changed before it is stopped.
 *
 * Engine-owned test data for pictures, not a product feature.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

import { stampMaterialRecord } from '@thirdlight/project-model';

import { STAND_WOODS, standWoodsPaint } from './bench-stand';
import { testTreeGlb } from './prop-stamp-models';
import { MAT } from './world-kit';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1]! : fallback;
};

async function main(): Promise<void> {
  const what = process.argv[2];
  if (what !== 'place' && what !== 'remove') throw new Error('stand-woods place|remove [--origin URL] [--token-file FILE] [--project ID] [--world NAME] [--project-dir DIR]');
  const origin = arg('origin', 'http://127.0.0.1:4180');
  const token = readFileSync(arg('token-file', join(homedir(), 'thirdlight-staging-p45', 'owner-token')), 'utf8').trim();
  const project = arg('project', 'voxel-slice');
  const world = arg('world', 'far');
  const projectDir = arg('project-dir', join(homedir(), 'thirdlight-staging-p45', 'projects', project));
  const t0 = performance.now();
  const say = (s: string): void => console.log(`stand woods (${((performance.now() - t0) / 1000).toFixed(0)} s): ${s}`);
  // Over node:http: naming the dressing waits for every tile of the world (no response headers until it is done).
  const call = (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> =>
    new Promise((ok, fail) => {
      const data = body === undefined ? undefined : JSON.stringify(body);
      const req = request(`${origin}/api/v1/projects/${project}/${path}`, { method, headers: { authorization: `Bearer ${token}`, origin, 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text += d));
        res.on('end', () => {
          try {
            ok(JSON.parse(text) as Record<string, unknown>);
          } catch {
            ok({ status: res.statusCode, text: text.slice(0, 200) });
          }
        });
      });
      req.on('error', fail);
      if (data !== undefined) req.write(data);
      req.end();
    });
  const revision = async (): Promise<number> => (await call('POST', 'commands', { op: 'queryProject', projectId: project, args: {} }))['revision'] as number;
  const command = async (op: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const r = await call('POST', 'commands', { op, projectId: project, requestId: `req-${randomBytes(16).toString('hex')}`, ...(op === 'editVoxels' ? {} : { expectedRevision: await revision() }), origin: { kind: 'mcp', clientId: 'voxel-bench-stand-woods' }, args });
    if (r['ok'] !== true && (r['error'] as { code?: string } | undefined)?.code !== 'no_change') throw new Error(`${op}: ${JSON.stringify(r).slice(0, 400)}`);
    return r;
  };
  const W = STAND_WOODS;
  /** The assets imported from the woods' folder (their ids), read page by page. */
  const woodsAssets = async (): Promise<string[]> => {
    const out: string[] = [];
    for (let offset = 0; ; offset += 100) {
      const r = await call('POST', 'commands', { op: 'queryAssets', projectId: project, args: { limit: 100, offset } });
      const page = r['assets'] as Array<{ assetId: string; sourcePath?: string }> | undefined;
      if (page === undefined) throw new Error(`queryAssets: ${JSON.stringify(r).slice(0, 300)}`);
      for (const a of page) if (a.sourcePath?.startsWith(`${W.folder}/`) === true) out.push(a.assetId);
      if (page.length < 100) return out;
    }
  };
  const folder = join(projectDir, ...W.folder.split('/'));
  if (what === 'place') {
    if (existsSync(folder)) throw new Error(`${W.folder} is there already: run remove first`);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, W.file), testTreeGlb({ kind: 'dense' }));
    await command('importAssets', { folder: W.folder });
    const tree = (await woodsAssets())[0];
    if (tree === undefined) throw new Error('the woods tree has no asset after its import');
    for (const m of W.stamp) await command('setMaterial', { material: stampMaterialRecord(m.materialId, m.name, m.id, m.colour) });
    await command('setAssetOptions', { assetId: tree, voxelStamp: { solid: W.stamp[0]!.id, cover: W.stamp[1]!.id } });
    await command('setDressing', { dressing: { dressingFormat: 1, dressingId: W.dressing, name: 'Bench woods', species: [{ model: tree, ...W.species, scale: [...W.species.scale] }] } });
    say(`tree ${tree} imported, its stamp materials and the dressing set; naming it on the town's grass (every tile made again)`);
    const m = await command('setMaterial', { material: { materialId: W.material.materialId, name: W.material.name, shader: 'standard', params: {}, textures: {}, instanceOf: W.material.instanceOf, voxel: { id: W.material.id, dressing: W.dressing } } });
    const table = ((m['plants'] as Array<{ tiles: number; ms: number }> | undefined) ?? [])[0];
    say(`the material named: ${table?.tiles ?? 0} tiles made again in ${Math.round(table?.ms ?? 0)} ms`);
    const r = await command('editVoxels', { world, command: standWoodsPaint(W.material.id) });
    const grown = ((r['plants'] as Array<{ plants: number; written: string[] }> | undefined) ?? [])[0];
    say(`patch painted: ${grown?.plants ?? 0} plants in the world, tiles written ${JSON.stringify(grown?.written ?? [])}`);
  } else {
    await command('editVoxels', { world, command: standWoodsPaint(MAT.grass) });
    await command('deleteMaterial', { materialId: W.material.materialId });
    await command('deleteDressing', { dressingId: W.dressing });
    for (const id of await woodsAssets()) await command('deleteAsset', { assetId: id });
    for (const m of [...W.stamp].reverse()) await command('deleteMaterial', { materialId: m.materialId });
    rmSync(folder, { recursive: true, force: true });
    say('taken out');
  }
  // The far cache read once, so the backend builds what changed before it is stopped.
  await call('GET', `voxels/${world}/far`);
  say('done');
}

void main().catch((e: unknown) => {
  console.error(`stand woods: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
