/**
 * What the tests about Thirdlight Studio do in a project, the way its owner
 * and Studio's connector do: files put in its folder, receipts beside them,
 * commands and the Studio routes over HTTP.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { StudioMade, StudioOpened, StudioRecipe, StudioUpdateReport, StudioView } from '@thirdlight/protocol';

import { sha256 } from './studio-stand-in';
import { api, mkRequestId, type TestBackend } from './test-helpers';

/** The demo project a test backend starts with. */
export const STUDIO_TEST_PROJECT = 'demo-0001';

type Asset = { assetId: string; currentVersion: number; versions: { version: number; sourcePath?: string; sourceDigest: string; convertedFrom?: { sourcePath?: string } }[] };

/** The body of an answer that must be a yes. */
function done<T>(r: { status: number; json: unknown }): T {
  if (r.status !== 200) throw new Error(`${r.status} ${JSON.stringify(r.json).slice(0, 600)}`);
  return r.json as T;
}

export function studioProject(tb: Pick<TestBackend, 'root' | 'authUrl' | 'adminToken' | 'backend'>) {
  const file = (rel: string): string => join(tb.root, 'data', 'projects', STUDIO_TEST_PROJECT, ...rel.split('/'));
  const put = (rel: string, bytes: Uint8Array | string): void => {
    mkdirSync(join(file(rel), '..'), { recursive: true });
    writeFileSync(file(rel), bytes);
  };
  const digestAt = (rel: string): string | null => (existsSync(file(rel)) ? sha256(readFileSync(file(rel))) : null);
  /** A delivery as Studio's connector leaves it: files, and the receipt that says what they are (`about`: what it is made by, as JSON). */
  const deliver = (name: string, files: Record<string, Uint8Array>, about = '"kind": "asset", "made_with": "old", "recipe": {"kind": "crate", "scale": 1.0}'): void => {
    for (const [f, bytes] of Object.entries(files)) put(`art/${f}`, bytes);
    const listed = Object.entries(files).map(([f, b]) => ({ name: f, bytes: b.length, sha256: sha256(b) }));
    put(`art/${name}.studio.json`, `{"format": "studio-receipt/1", "delivered": "2026-01-01T10:00:00+0000", "name": "${name}", ${about}, "files": ${JSON.stringify(listed)}}\n`);
  };

  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: unknown }> => api(`${tb.authUrl}/api/v1/${path}`, { method, token: tb.adminToken, origin: null, ...(body !== undefined ? { body } : {}) });
  const ofProject = (method: string, path: string, body?: unknown) => call(method, `projects/${STUDIO_TEST_PROJECT}/studio${path}`, body);
  const view = async (): Promise<StudioView | null> => ((await ofProject('GET', '')).json as { studio: StudioView | null }).studio;
  const look = async (): Promise<StudioView> => {
    const r = await ofProject('POST', '/look', { wait: 60 });
    return done<{ studio: StudioView }>(r).studio;
  };
  const update = async (names: string[], anyway?: string[]): Promise<StudioUpdateReport> => {
    const at = (list: string[]): string[] => list.map((n) => `art/${n}.studio.json`);
    const r = await ofProject('POST', '/update', { paths: at(names), ...(anyway !== undefined ? { anyway: at(anyway) } : {}) });
    return done<{ update: StudioUpdateReport }>(r).update;
  };
  /** An asset opened to be changed, and what is asked of it then. */
  const open = async (name: string): Promise<StudioOpened> => done<{ opened: StudioOpened }>(await ofProject('POST', '/open', { path: `art/${name}.studio.json` })).opened;
  const make = async (name: string, recipe: StudioRecipe): Promise<StudioMade> => done<{ made: StudioMade }>(await ofProject('POST', '/make', { path: `art/${name}.studio.json`, recipe })).made;
  const change = async (name: string, body: { recipe: StudioRecipe; version: number | null; keep?: string; anyway?: boolean }): Promise<StudioUpdateReport> =>
    done<{ update: StudioUpdateReport }>(await ofProject('POST', '/change', { path: `art/${name}.studio.json`, ...body })).update;
  const read = () => {
    const r = tb.backend._test.service.readCapturedV3(STUDIO_TEST_PROJECT);
    if (!r.ok) throw new Error(r.error.code);
    return r.read as unknown as { revision: number; content: { assets: Asset[]; materials?: Record<string, unknown>[]; voxelKits?: Record<string, unknown>[] } };
  };
  const command = async (op: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> => {
    const r = await call('POST', `projects/${STUDIO_TEST_PROJECT}/commands`, { op, projectId: STUDIO_TEST_PROJECT, expectedRevision: read().revision, requestId: mkRequestId(), origin: { kind: 'mcp', clientId: 'studio-test' }, args });
    return done<Record<string, unknown>>(r);
  };
  /** Each asset's version and the digest of its file. */
  const assets = (): Record<string, [version: number, file: string | null]> => Object.fromEntries(read().content.assets.map((a) => {
    const v = a.versions.find((x) => x.version === a.currentVersion)!;
    return [a.assetId, [a.currentVersion, digestAt((v.convertedFrom?.sourcePath ?? v.sourcePath)!)]];
  }));

  return { file, put, digestAt, deliver, call, ofProject, view, look, update, open, make, change, read, command, assets };
}
export type StudioProject = ReturnType<typeof studioProject>;
