/**
 * A project a newer version saved, opened by this one: it is refused at the
 * first new thing in it, and the project list and the answer to a command say
 * that a newer version saved it, not that a file is damaged or to be repaired.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { openWorkspaceService } from '@thirdlight/workspace';

const FIXTURE = join(dirname(new URL(import.meta.url).pathname), '..', '..', '..', 'fixtures', 'commands', 'envelope', 'valid', 'demo-0001-rev0');
const SCENE = 'scenes/scene-main.json';
const root = mkdtempSync(join(tmpdir(), 'tl-newer-project-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Doc = any;
const file = (id: string, rel: string): string => join(root, 'projects', id, rel);
function edit(id: string, rel: string, change: (doc: Doc) => void): void {
  const doc = JSON.parse(readFileSync(file(id, rel), 'utf8')) as Doc;
  change(doc);
  writeFileSync(file(id, rel), JSON.stringify(doc, null, 2));
}
/** The fixture's project under another id, by raw file writes. */
function seed(id: string): void {
  mkdirSync(file(id, 'scenes'), { recursive: true });
  for (const rel of ['project.json', 'content.json', SCENE]) writeFileSync(file(id, rel), readFileSync(join(FIXTURE, rel), 'utf8').replace(/"demo-0001"/g, `"${id}"`));
}

/** What the list says of the project, and what a query answers. */
function told(id: string): { entry: Record<string, unknown> | undefined; hint: string | undefined } {
  const svc = openWorkspaceService({ root });
  try {
    const q = svc.query({ op: 'queryProject', projectId: id });
    return { entry: svc.scan().entries.find((e) => e.projectId === id) as Record<string, unknown> | undefined, hint: q.ok ? undefined : (q.error as { hint?: string }).hint };
  } finally {
    svc.dispose();
  }
}

describe('a project a newer version saved', () => {
  const components = (doc: Doc): Doc => doc.scene.entities[1].components;
  const NEWER: Array<[what: string, rel: string, change: (doc: Doc) => void, unknown: string]> = [
    ['a new component', SCENE, (d) => void (components(d).climbable = { kind: 'ledge' }), '"climbable"'],
    ['a new field of a component', SCENE, (d) => void (components(d).light.flicker = 0.5), '"flicker"'],
    ['a new choice of a field', SCENE, (d) => void (d.scene.environment.sky.mode = 'clouds'), '"clouds"'],
    ['a new key of a scene file', SCENE, (d) => void (d.crowds = []), '"crowds"'],
    ['a new part of the content', 'content.json', (d) => void (d.content.flocks = []), '"flocks"'],
    ['a new setting', 'content.json', (d) => void (d.content.settings.crowd_budget = 100), '"crowd_budget"'],
    ['a newer project format', 'project.json', (d) => void (d.schemaVersion = 9), 'project format 9'],
    ['a newer storage format', 'content.json', (d) => void (d.storageVersion = 6), 'storage format 6'],
  ];
  it.each(NEWER)('%s', (what, rel, change, unknown) => {
    const id = what.replace(/ /g, '-');
    seed(id);
    edit(id, rel, change);
    const before = readFileSync(file(id, rel), 'utf8');
    const t = told(id);
    expect(t.entry).toMatchObject({ loadable: false, unknown });
    for (const text of [t.entry?.['note'], t.hint]) {
      expect(text).toContain(`does not know (${unknown}), so a newer version of Thirdlight probably saved it last`);
      expect(text).not.toMatch(/repair/);
    }
    expect(readFileSync(file(id, rel), 'utf8')).toBe(before);
  });

  it('a recent command it kept, which this version does not have', () => {
    seed('a-command');
    const svc = openWorkspaceService({ root });
    const made = svc.runCommand({ op: 'createEntity', projectId: 'a-command', expectedRevision: 0, requestId: `req-${'4'.repeat(32)}`, origin: { kind: 'mcp', clientId: 'test' }, args: { sceneId: 'scene-main', kind: 'box', name: 'Box' } });
    svc.dispose();
    expect(made.ok, JSON.stringify(made)).toBe(true);
    edit('a-command', SCENE, (d) => void (d.retry.records[0].result.op = 'createCrowd'));
    const entries = openWorkspaceService({ root }).lastScan.entries;
    expect(entries.find((e) => e.projectId === 'a-command')).toMatchObject({ loadable: false, code: 'retry_records_invalid', unknown: '"createCrowd"' });
  });
});

describe('a project that does not open for another reason says nothing of a newer version', () => {
  const OTHER: Array<[what: string, rel: string, change: (text: string) => string]> = [
    ['a file cut short', SCENE, (t) => t.slice(0, t.length >> 1)],
    ['a value out of range', SCENE, (t) => t.replace('"intensity":1.2', '"intensity":-1')],
    ['a color that is none', SCENE, (t) => t.replace('"#ffffff"', '"#ff"')],
    ['what an older version had', SCENE, (t) => t.replace('"light":{"type":"ambient"', '"cameraFollow":{},"light":{"type":"ambient"')],
    ['the camera scenes had', SCENE, (t) => t.replace('"virtualCamera":{"rig":"fixed","priority":-1000}', '"camera":{}')],
    ['a folder copied by hand', 'content.json', (t) => t.replace('"a-folder-copied-by-hand"', '"demo-0001"')],
    ['a format too old', 'project.json', (t) => t.replace('"schemaVersion": 8', '"schemaVersion": 5')],
  ];
  it.each(OTHER)('%s', (what, rel, change) => {
    const id = what.replace(/ /g, '-');
    seed(id);
    const text = readFileSync(file(id, rel), 'utf8');
    writeFileSync(file(id, rel), change(text));
    expect(change(text)).not.toBe(text);
    const t = told(id);
    expect(t.entry).toMatchObject({ loadable: false });
    expect(t.entry).not.toHaveProperty('unknown');
    expect(t.hint).not.toMatch(/newer version of Thirdlight/);
  });
});
