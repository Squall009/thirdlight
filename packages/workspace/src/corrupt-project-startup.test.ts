/**
 * A damaged file blocks one project, never the service.
 *
 * - One corrupted *envelope* (valid JSON with `scene.entities` replaced by a
 *   deeply nested array) must not make `openWorkspaceService` throw
 *   `RangeError: Maximum call stack size exceeded` during the startup scan:
 *   that would abort service startup for EVERY project in the root, healthy
 *   ones included. The scan reports the project and continues.
 * - A file nested by the ten thousand is no JSON to the engine (the parser's
 *   `JSON_DEPTH_LIMIT`), so the parser says so instead of running out of
 *   stack; and whatever one project's scan may still throw is that project's
 *   answer.
 * - On-demand open on a corrupted *manifest* (the v1 `scenes[0].path`; the
 *   v4 manifest's `name`: a nested chain, valid JSON) returns the
 *   structured `project_unavailable { reason: 'manifest_invalid' }` ("the
 *   project is blocked: commands return project_unavailable … queries fail
 *   the same way"; `manifest_invalid` is a permitted
 *   `project_unavailable.reason` — "a project that exists on disk but cannot
 *   load is exactly what project_unavailable reports"), never a thrown
 *   `RangeError` from the public API.
 *
 * The model half (bounded `found`, depth ≤ 64 AND nodes ≤ 4096) is pinned in
 * packages/project-model; these tests pin the workspace surface (public APIs
 * only).
 *
 * The projects are seeded by RAW FILE WRITES (no service-created project:
 * `dispose()` leaves an ownership record that would complicate the test).
 * The on-disk shapes are the canonical fixture bytes (the storage-v4 project
 * fixtures/commands/envelope/valid/demo-0001-rev0: the corrupt envelope is
 * the scene file, the corrupt manifest field the manifest's `name`), with the
 * project id substituted; the corruption is written as JSON text (a nested
 * array as JSON text, persisted).
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';

import { JSON_DEPTH_LIMIT } from '@thirdlight/shared';
import { openWorkspaceService } from '@thirdlight/workspace';
import { defaultOps } from './write';

// Self-contained (the src test plane is typechecked against the package's
// ambient node declarations — packages/workspace/tests/ is excluded from
// the tsc program, so the shared tests/helpers.ts cannot be imported from
// here; the same convention the other workspace regression test files
// follow).
const REPO_ROOT = join(dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const FIXTURES = join(REPO_ROOT, 'fixtures', 'commands');
const SCENE_FILE = join('scenes', 'scene-main.json');

/** Disposable data root (tmpdir, like the other src tests). */
function mkRoot(tag: string): string {
  return mkdtempSync(join(tmpdir(), `tl07-gateb-${tag}-`));
}

/** A length-1 nested array, `levels` deep, as JSON TEXT (never parsed here —
 * only the service's strict byte parser materializes it). */
const nested = (levels: number): string => '['.repeat(levels) + '0' + ']'.repeat(levels);
/** Nested as deep as the parser reads beside the levels around it: valid JSON the model has to refuse. */
const DEEP = nested(JSON_DEPTH_LIMIT - 8);

/** Seed a project by raw file writes: the corpus' new v4 project
 * (fixtures/commands/envelope/valid/demo-0001-rev0: project.json,
 * content.json, scenes/scene-main.json — byte-exact shapes, project id
 * substituted), no `.thirdlight` directory. */
function seedProjectRaw(root: string, projectId: string): { dir: string } {
  const dir = join(root, 'projects', projectId);
  mkdirSync(join(dir, 'scenes'), { recursive: true });
  for (const rel of ['project.json', 'content.json', SCENE_FILE]) {
    const text = readFileSync(join(FIXTURES, 'envelope', 'valid', 'demo-0001-rev0', rel), 'utf8').replace(/"demo-0001"/g, `"${projectId}"`);
    writeFileSync(join(dir, rel), text);
  }
  return { dir };
}

/** The same valid scene file, but `scene.entities` is the nested chain
 * (written as JSON text; the file is otherwise valid). */
function corruptEnvelopeEntities(root: string, projectId: string, chain = DEEP): string {
  const dir = join(root, 'projects', projectId);
  const text = [
    '{',
    '  "storageVersion": 4,',
    '  "type": "scene",',
    `  "projectId": "${projectId}",`,
    '  "scene": {',
    '    "schemaVersion": 4,',
    '    "sceneId": "scene-main",',
    '    "revision": 0,',
    `    "entities": ${chain}`,
    '  },',
    '  "retry": { "retention": 128, "records": [] }',
    '}',
  ].join('\n') + '\n';
  writeFileSync(join(dir, SCENE_FILE), text);
  return text;
}

/** The same valid manifest, but `name` is the nested chain
 * (written as JSON text; the other project files stay healthy). */
function corruptManifestPath(root: string, projectId: string): string {
  const dir = join(root, 'projects', projectId);
  const text = [
    '{',
    '  "schemaVersion": 7,',
    '  "engineVersion": "0.1.0",',
    `  "id": "${projectId}",`,
    `  "name": ${DEEP},`,
    '  "createdAt": "2026-09-16T23:40:00Z"',
    '}',
  ].join('\n') + '\n';
  writeFileSync(join(dir, 'project.json'), text);
  return text;
}

function unavailableOf(r: { ok: false; error: { code: string; reason?: string; details?: readonly unknown[] } }): void {
  expect(r.error.code).toBe('project_unavailable');
}

describe('Gate B repair G1: one corrupt envelope must not abort startup', () => {
  it('startup scan survives deeply nested entities; the healthy project is served and mutated; the corrupt project is blocked, reported, retained', () => {
    const root = mkRoot('g1');
    try {
      // Both projects seeded by raw file writes BEFORE any service open;
      // the corrupt one starts from the same valid shape, then its
      // envelope is overwritten with the deep-chain corruption.
      seedProjectRaw(root, 'healthy-1');
      seedProjectRaw(root, 'corrupt-1');
      const corruptText = corruptEnvelopeEntities(root, 'corrupt-1');

      // The public entry must not throw (a RangeError from the startup
      // scan would leave every project unserved until the file is repaired).
      const svc = openWorkspaceService({ root });
      try {
        // The scan report marks the corrupt project per the scan contract
        // ("corrupt manifest/envelope | reported with the load codes,
        // retained, blocked until operator repair" — the load code for a
        // scene-validation failure is `scene_invalid`).
        const entry = svc.lastScan.entries.find((e) => e.projectId === 'corrupt-1');
        expect(entry?.kind).toBe('project');
        expect(entry?.loadable).toBe(false);
        expect(entry?.code).toBe('scene_invalid');
        expect(entry?.note).toContain('retained until operator repair');
        const healthy = svc.lastScan.entries.find((e) => e.projectId === 'healthy-1');
        expect(healthy?.kind).toBe('project');
        expect(healthy?.loadable).toBe(true);

        // The healthy project remains queryable …
        const q = svc.query({ op: 'queryProject', projectId: 'healthy-1' });
        expect(q.ok).toBe(true);
        if (q.ok) expect(q.revision).toBe(0);
        // … and mutable (the revision advances).
        const m = svc.runCommand({
          op: 'createEntity',
          projectId: 'healthy-1',
          expectedRevision: 0,
          requestId: 'req-30000000000000000000000000000001',
          origin: { kind: 'mcp', clientId: 'pi-harness' },
          args: { sceneId: 'scene-main', kind: 'box', name: 'Ground' },
        });
        expect(m.ok, JSON.stringify(m)).toBe(true);
        if (m.ok) expect(m.revision).toBe(1);

        // On-demand open/query/mutation on the corrupt project returns the
        // structured load block — never a throw from the public API.
        const qc = svc.query({ op: 'queryProject', projectId: 'corrupt-1' });
        expect(qc.ok).toBe(false);
        if (!qc.ok) {
          unavailableOf(qc);
          expect(qc.error.reason).toBe('scene_invalid');
          expect((qc.error.details?.length ?? 0)).toBeGreaterThan(0);
        }
        const mc = svc.runCommand({
          op: 'createEntity',
          projectId: 'corrupt-1',
          expectedRevision: 0,
          requestId: 'req-30000000000000000000000000000002',
          origin: { kind: 'mcp', clientId: 'pi-harness' },
          args: { sceneId: 'scene-main', kind: 'box', name: 'Nope' },
        });
        expect(mc.ok).toBe(false);
        if (!mc.ok) {
          unavailableOf(mc);
          expect(mc.error.reason).toBe('scene_invalid');
        }

        // The corrupt bytes are retained byte-identically (no auto-repair —
        // "never auto-repairs, auto-reverts, or
        // auto-deletes").
        expect(readFileSync(join(root, 'projects', 'corrupt-1', SCENE_FILE), 'utf8')).toBe(corruptText);
      } finally {
        svc.dispose();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Gate B repair G2: on-demand open on a corrupt manifest blocks, never throws', () => {
  it('a deeply nested manifest name ⇒ project_unavailable { reason: "manifest_invalid" } on query AND command; bytes retained', () => {
    const root = mkRoot('g2');
    try {
      seedProjectRaw(root, 'corrupt-2');
      const manText = corruptManifestPath(root, 'corrupt-2');

      // The startup scan is guarded (reported, not abortive).
      const svc = openWorkspaceService({ root });
      try {
        const entry = svc.lastScan.entries.find((e) => e.projectId === 'corrupt-2');
        expect(entry?.kind).toBe('project');
        expect(entry?.loadable).toBe(false);
        expect(entry?.code).toBe('manifest_invalid');

        // The on-demand open (query) returns the structured block.
        const q = svc.query({ op: 'queryProject', projectId: 'corrupt-2' });
        expect(q.ok).toBe(false);
        if (!q.ok) {
          unavailableOf(q);
          expect(q.error.reason).toBe('manifest_invalid');
          // The load details carry the model error at the corrupt field.
          expect(q.error.details?.some((d) => (d as { path?: string }).path === '/name')).toBe(true);
        }
        // Commands fail the same way.
        const m = svc.runCommand({
          op: 'createEntity',
          projectId: 'corrupt-2',
          expectedRevision: 0,
          requestId: 'req-40000000000000000000000000000001',
          origin: { kind: 'mcp', clientId: 'pi-harness' },
          args: { sceneId: 'scene-main', kind: 'box', name: 'Nope' },
        });
        expect(m.ok).toBe(false);
        if (!m.ok) {
          unavailableOf(m);
          expect(m.error.reason).toBe('manifest_invalid');
        }

        // Retained byte-identically (no auto-repair).
        expect(readFileSync(join(root, 'projects', 'corrupt-2', 'project.json'), 'utf8')).toBe(manText);
      } finally {
        svc.dispose();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('a damaged file is told by its name, and the other projects are served', () => {
  /** A project's error on a query, and what the scan's list says of it. */
  const told = (svc: ReturnType<typeof openWorkspaceService>, projectId: string) => {
    const q = svc.query({ op: 'queryProject', projectId });
    const e = q.ok ? null : (q.error as { code: string; reason?: string; message?: string });
    return { reason: e?.reason, message: e?.message ?? '', entry: svc.scan().entries.find((x) => x.projectId === projectId) };
  };

  it('a file nested by the ten thousand, or cut short, in any project file', () => {
    const root = mkRoot('files');
    try {
      const ids = ['deep-scene', 'cut-scene', 'cut-content', 'cut-manifest', 'healthy-1'];
      for (const id of ids) seedProjectRaw(root, id);
      corruptEnvelopeEntities(root, 'deep-scene', nested(20_000));
      const cut = (id: string, rel: string): void => {
        const p = join(root, 'projects', id, rel);
        const text = readFileSync(p, 'utf8');
        writeFileSync(p, text.slice(0, text.length >> 1));
      };
      cut('cut-scene', SCENE_FILE);
      cut('cut-content', 'content.json');
      cut('cut-manifest', 'project.json');
      const svc = openWorkspaceService({ root });
      try {
        const cases: [string, string, RegExp][] = [
          ['deep-scene', 'envelope_invalid', /scenes\/scene-main\.json: not strict JSON at line 9: nested more than 512 levels deep/],
          ['cut-scene', 'envelope_invalid', /scenes\/scene-main\.json: not strict JSON at line \d+/],
          ['cut-content', 'envelope_invalid', /content\.json: not strict JSON at line \d+/],
          ['cut-manifest', 'manifest_invalid', /project\.json: not strict JSON at line \d+/],
        ];
        for (const [id, reason, names] of cases) {
          const t = told(svc, id);
          expect([id, t.reason]).toEqual([id, reason]);
          expect(t.message).toMatch(names);
          expect(t.entry).toMatchObject({ kind: 'project', loadable: false, code: reason });
          expect(t.entry?.note).toMatch(names);
          expect(t.entry?.problem).toMatch(names);
        }
        expect(svc.query({ op: 'queryProject', projectId: 'healthy-1' }).ok).toBe(true);
      } finally {
        svc.dispose();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('a project whose scan throws is reported, and the start goes on', () => {
    const root = mkRoot('throws');
    try {
      for (const id of ['broken-1', 'healthy-1']) seedProjectRaw(root, id);
      const refuse = (p: string): void => {
        if (p.includes('broken-1') && p.endsWith('scenes')) throw new Error('EACCES: permission denied');
      };
      const ops = { ...defaultOps, listDir: (p: string) => (refuse(p), defaultOps.listDir(p)) };
      const svc = openWorkspaceService({ root, ops });
      try {
        const entry = svc.lastScan.entries.find((e) => e.projectId === 'broken-1');
        expect(entry).toMatchObject({ kind: 'project', loadable: false, code: 'envelope_invalid' });
        expect(entry?.note).toContain('EACCES: permission denied');
        expect(svc.query({ op: 'queryProject', projectId: 'healthy-1' }).ok).toBe(true);
      } finally {
        svc.dispose();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
