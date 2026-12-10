/**
 * A bench that names a tier sets it on the project for its run and puts the project's own value back: through the
 * project's commands over HTTP on a real backend, read back from the project's file on disk. A project already at
 * the tier is not written (its revision and its content file unchanged).
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createTestBackend, testTempBase } from '@thirdlight/backend/testing';
import type { Backend } from '@thirdlight/backend/services';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commandEnvelope } from '../../tests/support/commands';
import { projectEnvironment, setBenchTier } from './bench-tier';

const ORIGIN = 'http://127.0.0.1:8561';
const PROJECT = 'benchtier';
const TOKEN = 'bench-tier-token';

let root = '';
let backend: Backend;
let teardown: () => Promise<void>;
let projectDir = '';

const post = async (body: Record<string, unknown>): Promise<Record<string, unknown>> => {
  const r = await fetch(`http://127.0.0.1:${backend.portAuthoring}/api/v1/projects/${PROJECT}/commands`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return (await r.json()) as Record<string, unknown>;
};
const revision = async (): Promise<number> => (await post({ op: 'queryProject', projectId: PROJECT, args: {} }))['revision'] as number;
const sent: string[] = [];
const command = async (op: string, args: Record<string, unknown>): Promise<void> => {
  sent.push(op);
  const r = await post(commandEnvelope(op, PROJECT, await revision(), args, 'bench-tier-test'));
  if (r['ok'] !== true) throw new Error(`${op}: ${JSON.stringify(r).slice(0, 300)}`);
};

beforeAll(async () => {
  root = mkdtempSync(join(testTempBase(), 'tl-bench-tier-'));
  const tb = await createTestBackend({ dataRoot: join(root, 'data'), authoringOrigin: ORIGIN, previewOrigin: 'http://127.0.0.1:8562', authoringOrigins: [ORIGIN], tokens: [{ token: TOKEN, scope: `authoring:${PROJECT}` }] });
  backend = tb.backend;
  teardown = tb.teardown;
  expect(backend._test.service.createProject(PROJECT, 'Bench tier').ok).toBe(true);
  projectDir = join(root, 'data', 'projects', PROJECT);
  // The project's own tier is medium, with its levels and presets as made.
  const env = projectEnvironment(projectDir) ?? {};
  await command('setEnvironment', { environment: { ...env, quality: 'medium' } });
  sent.length = 0;
});

afterAll(async () => {
  await teardown?.();
  rmSync(root, { recursive: true, force: true });
});

describe("a bench's tier", () => {
  it('is set on the project for the run, its levels and presets kept, and the project\'s own tier put back after', async () => {
    const before = projectEnvironment(projectDir)!;
    expect(before['quality']).toBe('medium');
    const { had, restore } = await setBenchTier(projectDir, 'low', command);
    expect(had).toBe('medium');
    const during = projectEnvironment(projectDir)!;
    expect(during['quality']).toBe('low');
    expect({ ...during, quality: 'medium' }).toEqual(before);
    await restore();
    expect(projectEnvironment(projectDir)).toEqual(before);
    expect(sent).toEqual(['setEnvironment', 'setEnvironment']);
  });

  it('writes nothing to a project already at the tier', async () => {
    sent.length = 0;
    await command('setEnvironment', { environment: { ...projectEnvironment(projectDir)!, quality: 'low' } });
    sent.length = 0;
    const rev = await revision();
    const file = readFileSync(join(projectDir, 'content.json'), 'utf8');
    const { had, restore } = await setBenchTier(projectDir, 'low', command);
    await restore();
    expect(had).toBe('low');
    expect(sent).toEqual([]);
    expect(await revision()).toBe(rev);
    expect(readFileSync(join(projectDir, 'content.json'), 'utf8')).toBe(file);
  });
});
