/**
 * A project's leftovers over HTTP, on a real server and its disk:
 *
 * - counted and deleted for the owner alone; what the scene and undo need is
 *   not among them, and nothing goes before the owner asked once;
 * - from then on every start does it after its first file check, by itself;
 * - a backup from before brings its copies back, and the project made of it
 *   asks again;
 * - what is kept of a model's file is enough for its next update to put new
 *   pictures in the old ones' places.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { checker, quadGlb } from './glb-fixtures';
import { ageFiles, api, mkRequestId, startBackend, type TestBackend } from './test-helpers';
import { testTempBase } from './testing';

const REPO = resolve(import.meta.dirname, '..', '..', '..');
const PID = 'demo-0001';
const LEFTOVERS = `admin/projects/${PID}/leftovers`;
const NONE = { files: 0, bytes: 0 };

const undo: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const f of undo.splice(0).reverse()) await f();
});

/** One data root, and a server on it that can be started again. */
class Host {
  readonly root = mkdtempSync(join(testTempBase(), 'tl-leftovers-'));
  private tb: TestBackend | undefined;

  constructor() {
    undo.push(async () => {
      await this.tb?.teardown();
      rmSync(this.root, { recursive: true, force: true });
    });
  }

  async start(): Promise<void> {
    await this.tb?.teardown();
    this.tb = await startBackend({ dataRoot: join(this.root, 'data'), backups: { dir: join(this.root, 'backups'), everyMinutes: 60 } });
  }

  readonly dir = (projectId = PID): string => join(this.root, 'data', 'projects', projectId);
  readonly copies = (projectId = PID): string[] => readdirSync(join(this.dir(projectId), 'sources', 'sha256')).sort();

  async call(path: string, method = 'GET', body?: unknown, token?: string): Promise<{ status: number; json: any }> {
    return api(`${this.tb!.authUrl}/api/v1/${path}`, { method, body, token: token ?? this.tb!.adminToken, origin: null });
  }
  /** As somebody who may edit the project and no more. */
  asEditor(path: string, method: string): Promise<{ status: number; json: any }> {
    return this.call(path, method, undefined, this.tb!.authToken);
  }

  async command(op: string, args: Record<string, unknown>): Promise<any> {
    const r = this.tb!.backend._test.service.readCapturedV3(PID);
    if (!r.ok) throw new Error(r.error.code);
    const done = await this.call(`projects/${PID}/commands`, 'POST', { op, projectId: PID, expectedRevision: r.read.revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'leftovers-test' }, args });
    expect(done.status, JSON.stringify(done.json).slice(0, 600)).toBe(200);
    return done.json;
  }

  /** `n` crates in a row, as a scatter stroke leaves them: a new buffer that the object names. */
  async crates(entityId: string, n: number): Promise<string> {
    const transforms = Array.from({ length: n }, (_, i) => [i, 0, 0, 0, 0, 0, 1, 1, 1, 1]).flat();
    const { digest } = (await this.call(`projects/${PID}/content/buffers`, 'POST', { transforms })).json as { digest: string };
    await this.command('setComponent', { entityId, component: 'instances', value: { asset: { assetId: 'crate' }, buffer: digest, count: n } });
    return digest;
  }

  /** What an editor asks for once it is connected. */
  async checkFiles(): Promise<void> {
    expect((await this.call(`projects/${PID}/content/files/check`, 'POST', {})).status).toBe(200);
  }
}

describe('leftovers over HTTP', () => {
  it('are counted and deleted for the owner, go by themselves from then on, and a backup from before still has them', async () => {
    const host = new Host();
    await host.start();
    mkdirSync(join(host.dir(), 'assets'), { recursive: true });
    copyFileSync(join(REPO, 'fixtures', 'm2', 'assets', 'tiny-v1.glb'), join(host.dir(), 'assets', 'crate.glb'));
    await host.command('importAssets', { folder: 'assets' });
    const pile = (await host.command('createEntity', { sceneId: 'scene-main', kind: 'group', name: 'Pile' })).createdId as string;
    const [first, second, third] = [await host.crates(pile, 1), await host.crates(pile, 2), await host.crates(pile, 3)];
    /** Ten numbers of four bytes a crate. */
    const size = (n: number): number => n * 10 * 4;
    ageFiles(host.dir());

    // Undo needs the first two.
    expect((await host.call(LEFTOVERS)).json).toEqual({ ok: true, projectId: PID, agreedAt: null, stored: NONE, converted: NONE, pictures: { ...NONE, items: [] } });
    const backup = (await host.call(`admin/projects/${PID}/backups`, 'POST')).json.backups[0].id as string;

    // Started again nothing can be undone. The owner is told of them, and until they asked nothing goes.
    await host.start();
    await host.checkFiles();
    for (const method of ['GET', 'POST']) expect((await host.asEditor(LEFTOVERS, method)).status, method).toBe(401);
    expect((await host.call(LEFTOVERS)).json).toMatchObject({ agreedAt: null, stored: { files: 2, bytes: size(1) + size(2) } });
    expect(host.copies()).toEqual([first, second, third].sort());
    expect((await host.call(LEFTOVERS, 'DELETE')).status).toBe(405);
    expect((await host.call('admin/projects/nothing/leftovers')).status).toBe(404);

    expect(await host.call(LEFTOVERS, 'POST')).toEqual({ status: 200, json: { ok: true, projectId: PID, removed: { stored: { files: 2, bytes: size(1) + size(2) }, converted: NONE } } });
    expect(host.copies()).toEqual([third]);
    expect((await host.call(LEFTOVERS)).json).toMatchObject({ agreedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string, stored: NONE });

    // Work goes on: a stroke, undone, drawn again.
    const fourth = await host.crates(pile, 4);
    ageFiles(host.dir());
    await host.command('undo', {});
    await host.checkFiles();
    await host.command('redo', {});
    expect(host.copies()).toEqual([third, fourth].sort());

    // The next start's first check takes what the last session left.
    await host.start();
    await host.checkFiles();
    await expect.poll(() => host.copies()).toEqual([fourth]);
    expect((await host.call(`projects/${PID}/content/buffers/${fourth}`)).status).toBe(200);

    const copy = await host.call(`admin/projects/${PID}/backups/restore`, 'POST', { backup, name: 'Before' });
    expect(copy.status, JSON.stringify(copy.json)).toBe(201);
    const copyId = copy.json.projectId as string;
    ageFiles(host.dir(copyId));
    expect((await host.call(`admin/projects/${copyId}/leftovers`)).json).toMatchObject({ agreedAt: null, stored: { files: 2 } });
    expect(host.copies(copyId)).toEqual([first, second, third].sort());
    expect(existsSync(join(host.dir(copyId), '.thirdlight', 'leftovers.json'))).toBe(false);
  }, 60_000);

  it("deleted, a model's next update still puts new pictures in the old ones' places", async () => {
    const host = new Host();
    await host.start();
    mkdirSync(join(host.dir(), 'assets'), { recursive: true });
    const save = (n: number): void => writeFileSync(join(host.dir(), 'assets', 'crate.glb'), quadGlb({ base: checker(64, [n, 90, 40], [20, n, 200]) }, 'crate'));
    save(1);
    await host.command('importAssets', { folder: 'assets' });
    save(2);
    await host.command('updateAssets', {});
    ageFiles(host.dir());
    await host.start();
    expect((await host.call(LEFTOVERS, 'POST')).json.removed.converted.files).toBeGreaterThan(0);
    save(3);
    await host.command('updateAssets', {});
    expect(readdirSync(join(host.dir(), 'assets', 'crate_textures')).sort()).toEqual(['albedo.png', 'albedo.png.tlasset']);
  }, 60_000);
});
