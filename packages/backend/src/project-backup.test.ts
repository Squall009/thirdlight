/**
 * Backups of a project that is in use, over real files: what is copied while
 * the project changes, what the automatic ones share and which of them stay,
 * and that a copy made from one opens as a project of its own.
 */
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openWorkspaceService, type WorkspaceService } from '@thirdlight/workspace';

import { testTempBase } from './testing';
import { autoBackup, createBackup, keepBackup, keptTimes, listBackups, placeForCopy, projectBackups, restoreBackup, stampOf, verifyBackup } from './project-backup.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 11, 7, 12);
const PID = 'game';

let root: string;
let backups: string;
beforeEach(() => {
  root = mkdtempSync(join(testTempBase(), 'tl-project-backup-'));
  backups = join(root, 'backups');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const dirOf = (id = PID): string => join(root, 'projects', id);
const put = (path: string, text: string): void => {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
};
const inode = (path: string): number => statSync(path).ino;

/** The files of a project without a server: enough for a backup, which reads no document's meaning. */
function plainProject(id = PID): string {
  const dir = dirOf(id);
  put(join(dir, 'project.json'), JSON.stringify({ id, name: 'Game' }));
  put(join(dir, 'content.json'), JSON.stringify({ type: 'project-content', projectId: id, revision: 3 }));
  put(join(dir, 'scenes', 'scene-main.json'), JSON.stringify({ type: 'scene', projectId: id, scene: { revision: 3 } }));
  put(join(dir, 'assets', 'crate.glb'), 'a crate');
  put(join(dir, 'cache', 'crate.bin'), 'made from the crate');
  put(join(dir, '.thirdlight', 'ownership.json'), '{"state":"owned"}');
  return dir;
}
const auto = (now: number, more: Partial<Parameters<typeof autoBackup>[0]> = {}): ReturnType<typeof autoBackup> => autoBackup({ dataRoot: root, projectId: PID, root: backups, now, pause: () => undefined, ...more });
const read = (dir: string, path: string): string => readFileSync(join(dir, path), 'utf8');

describe('a project that is in use', () => {
  it('is copied as it is at one moment: what changes meanwhile is copied again, until it rests', () => {
    const dir = plainProject();
    let edits = 0;
    const { made } = auto(T0, {
      pause: () => {
        if (edits === 4) return;
        edits += 1;
        // One edit of two documents, a new file, and one that goes.
        put(join(dir, 'content.json'), JSON.stringify({ type: 'project-content', projectId: PID, revision: 3 + edits }));
        put(join(dir, 'scenes', 'scene-main.json'), JSON.stringify({ type: 'scene', projectId: PID, scene: { revision: 3 + edits } }));
        put(join(dir, 'assets', `new-${edits}.png`), 'a picture');
        rmSync(join(dir, 'assets', `new-${edits - 1}.png`), { force: true });
      },
    });
    const v = verifyBackup(made!);
    expect(v).toMatchObject({ ok: true, problems: [], manifest: { revision: 7 } });
    expect(v.manifest!.files.map((f) => f.path)).toEqual(['assets/crate.glb', 'assets/new-4.png', 'content.json', 'project.json', 'scenes/scene-main.json']);
    expect(read(made!, 'content.json')).toBe(read(dir, 'content.json'));
  });

  it('is copied between two edits when it is edited all the time: the look after a copied document follows at once', () => {
    const dir = plainProject();
    const waits: number[] = [];
    let n = 0;
    const edit = (ms: number): void => {
      waits.push(ms);
      if (ms > 0) put(join(dir, 'content.json'), JSON.stringify({ type: 'project-content', projectId: PID, revision: (n += 1) }));
    };
    // The model beside the documents was written a minute ago.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000);
    const { made } = auto(T0, { pause: edit });
    expect(waits).toEqual([0]);
    expect(read(made!, 'content.json')).toBe(read(dir, 'content.json'));
  });

  it('a log that never rests is taken as it was read; a document that never rests is an error, and nothing is left', () => {
    const dir = plainProject();
    let n = 0;
    const log = auto(T0, { pause: () => put(join(dir, 'art', 'render.log'), `${(n += 1)} lines`) });
    expect(verifyBackup(log.made!).ok).toBe(true);
    const edit = (): void => put(join(dir, 'content.json'), JSON.stringify({ revision: (n += 1) }));
    edit();
    expect(() => auto(T0 + HOUR, { pause: edit })).toThrow(/kept changing while it was copied/);
    expect(readdirSync(join(backups, 'auto', PID))).toEqual([stampOf(T0), 'states.json']);
  });

  it('waits for a change of several files the workspace has not finished writing', async () => {
    const service = openWorkspaceService({ root });
    try {
      expect(service.createProject(PID, 'Game').ok).toBe(true);
      await service.flushed();
      command(service, 'createScene', { name: 'Cave', sceneId: 'cave' });
      // The change is answered and its journal still there.
      expect(readdirSync(join(dirOf(), '.thirdlight')).filter((f) => f.startsWith('journal'))).toHaveLength(1);
      expect(() => auto(T0)).toThrow(/was interrupted and is not all on the disk/);
      await service.flushed();
      expect(verifyBackup(auto(T0).made!)).toMatchObject({ ok: true, manifest: { revision: 1 } });
    } finally {
      service.close();
    }
  });
});

describe('automatic backups', () => {
  it('are made when something changed, share what did not, and never share a file with the project', () => {
    const dir = plainProject();
    const first = auto(T0).made!;
    expect(existsSync(join(first, 'cache'))).toBe(false);
    expect(inode(join(first, 'assets', 'crate.glb'))).not.toBe(inode(join(dir, 'assets', 'crate.glb')));
    expect(auto(T0 + HOUR)).toMatchObject({ made: null, removed: [] });

    put(join(dir, 'content.json'), JSON.stringify({ type: 'project-content', projectId: PID, revision: 4 }));
    const second = auto(T0 + 2 * HOUR);
    expect(second.stored).toBe(statSync(join(dir, 'content.json')).size);
    expect(inode(join(second.made!, 'assets', 'crate.glb'))).toBe(inode(join(first, 'assets', 'crate.glb')));
    expect(JSON.parse(read(first, 'content.json'))).toMatchObject({ revision: 3 });

    // Touched, moved to another name, or made again by another tool: the same bytes take no room twice.
    utimesSync(join(dir, 'assets', 'crate.glb'), new Date(T0), new Date(T0));
    expect(auto(T0 + 3 * HOUR).made).toBeNull();
    put(join(dir, 'props', 'box.glb'), 'a crate');
    rmSync(join(dir, 'assets', 'crate.glb'));
    const third = auto(T0 + 4 * HOUR);
    expect(third.stored).toBe(0);
    expect(inode(join(third.made!, 'props', 'box.glb'))).toBe(inode(join(first, 'assets', 'crate.glb')));
    for (const b of projectBackups(backups, PID)) expect(verifyBackup(join(backups, b.id))).toMatchObject({ ok: true, problems: [] });
  });

  it('a damaged copy is not handed on: the linked files are read again every week', () => {
    const dir = plainProject();
    const first = auto(T0).made!;
    writeFileSync(join(first, 'assets', 'crate.glb'), 'a crxte');
    const change = (revision: number): void => put(join(dir, 'content.json'), JSON.stringify({ type: 'project-content', projectId: PID, revision }));
    change(4);
    const second = auto(T0 + 8 * DAY).made!;
    expect(read(second, 'assets/crate.glb')).toBe('a crate');
    expect(verifyBackup(second).ok).toBe(true);
  });

  it('a backup by hand is a whole one of its own, and stays', () => {
    plainProject();
    auto(T0);
    const { made } = keepBackup({ dataRoot: root, projectId: PID, root: backups, now: T0 + HOUR, pause: () => undefined });
    expect(verifyBackup(made).ok).toBe(true);
    expect(projectBackups(backups, PID)).toEqual([
      { id: `${PID}-${stampOf(T0 + HOUR)}`, at: T0 + HOUR, automatic: false },
      { id: `auto/${PID}/${stampOf(T0)}`, at: T0, automatic: true },
    ]);
    // Another project whose id begins the same is another project; what a cut-off one left goes a day later.
    plainProject('game-2');
    for (const left of [`${PID}-${stampOf(T0 - DAY)}.partial`, `game-2-${stampOf(T0 - DAY)}.partial`, `game-2-${stampOf(T0 - HOUR)}.partial`]) mkdirSync(join(backups, left));
    keepBackup({ dataRoot: root, projectId: 'game-2', root: backups, now: T0 + 1, pause: () => undefined });
    expect(readdirSync(backups).filter((f) => f.endsWith('.partial'))).toEqual([`game-2-${stampOf(T0 - HOUR)}.partial`, `${PID}-${stampOf(T0 - DAY)}.partial`]);
    expect(projectBackups(backups, PID)).toHaveLength(2);
    expect(listBackups(backups).filter((b) => b.complete)).toHaveLength(3);
  });

  it('thin out: all of the last day, then the last of each day, then the last of each week', () => {
    // An hourly backup for 100 days.
    const now = T0 + 100 * DAY;
    const times = Array.from({ length: 100 * 24 + 1 }, (_, i) => now - i * HOUR);
    const kept = [...keptTimes(times, now)].map((t) => (now - t) / HOUR);
    expect(kept.slice(0, 24)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    const days = kept.filter((h) => h >= 24 && h < 14 * 24);
    expect(days).toHaveLength(13);
    expect(new Set(days.map((h) => new Date(now - h * HOUR).toDateString())).size).toBe(13);
    const weeks = kept.filter((h) => h >= 14 * 24);
    expect(weeks).toHaveLength(6);
    expect(Math.max(...kept)).toBeLessThan(56 * 24);
    // However old, the newest one stays: a project left alone for a year keeps its backup.
    expect([...keptTimes([T0, T0 - DAY], T0 + 365 * DAY)]).toEqual([T0]);
  });

  it('are removed a few at a time, the oldest first, and never those made by hand', () => {
    const dir = plainProject();
    keepBackup({ dataRoot: root, projectId: PID, root: backups, now: T0, pause: () => undefined });
    for (let h = 0; h < 6; h += 1) {
      put(join(dir, 'notes.txt'), `hour ${h}`);
      auto(T0 + h * HOUR);
    }
    put(join(dir, 'notes.txt'), 'much later');
    expect(auto(T0 + 100 * DAY).removed).toEqual([0, 1, 2].map((h) => stampOf(T0 + h * HOUR)));
    expect(projectBackups(backups, PID).map((b) => b.automatic)).toEqual([true, true, true, true, false]);
  });

  it('stop before the disk is full, and say so', () => {
    const dir = plainProject();
    put(join(dir, 'assets', 'film.mp4'), 'x'.repeat(4096));
    const space = (free: number) => (): { free: number; total: number } => ({ free, total: 1_000_000 });
    // A tenth of the disk stays free.
    expect(() => auto(T0, { space: space(103_000) })).toThrow(/a backup of "game" needs .* no backup was made/);
    expect(readdirSync(join(backups, 'auto', PID))).toEqual([]);
    expect(auto(T0, { space: space(110_000) }).made).not.toBeNull();
    // The next one needs room for what changed alone.
    put(join(dir, 'notes.txt'), 'short');
    expect(auto(T0 + HOUR, { space: space(100_100) }).made).not.toBeNull();
  });
});

let requests = 0;
function command(s: WorkspaceService, op: string, args: Record<string, unknown>, projectId = PID): void {
  const expectedRevision = (s.query({ op: 'queryProject', projectId }) as unknown as { revision: number }).revision;
  requests += 1;
  const r = s.runCommand({ op, projectId, expectedRevision, requestId: `req-${requests.toString(16).padStart(32, '0')}`, args }) as unknown as { ok: boolean };
  expect(r.ok, JSON.stringify(r).slice(0, 400)).toBe(true);
}

describe('a copy made from a backup', () => {
  it('opens as a project of its own, with the scenes that lie in the game folder', async () => {
    const service = openWorkspaceService({ root });
    try {
      expect(service.createProject(PID, 'Game').ok).toBe(true);
      command(service, 'createScene', { name: 'Level 1', sceneId: 'level-1', folder: 'levels' });
      command(service, 'createEntity', { sceneId: 'level-1', kind: 'group', name: 'Gate' });
      await service.flushed();
      expect(existsSync(join(dirOf(), 'levels', 'level-1.scene.json'))).toBe(true);
      const id = projectBackups(backups, PID).length === 0 ? auto(T0).made!.slice(backups.length + 1) : '';

      const to = placeForCopy({ dataRoot: root, projectId: PID, root: backups, id });
      expect(to).toEqual({ projectId: `${PID}-20261207-1200`, folder: null });
      restoreBackup({ backupDir: join(backups, id), dataRoot: root, as: to.projectId, name: 'Game (7 December)' });
      const found = service.scan().entries.find((e) => e.projectId === to.projectId);
      expect(found).toMatchObject({ kind: 'project', loadable: true, name: 'Game (7 December)' });
      command(service, 'createEntity', { sceneId: 'level-1', kind: 'group', name: 'Second gate' }, to.projectId);
      // A second copy from the same backup goes beside the first.
      expect(placeForCopy({ dataRoot: root, projectId: PID, root: backups, id })).toEqual({ projectId: `${PID}-20261207-1200-2`, folder: null });
    } finally {
      service.close();
    }
  });

  it('a project that is gone comes back in its own place: a game folder whole, with its links, tools and empty folders', () => {
    const folder = join(root, 'my-game');
    const marker = { thirdlightProject: 1, projectId: PID, name: 'Game', projectDir: 'thirdlight' };
    plainProject();
    mkdirSync(folder);
    put(join(root, 'registry.json'), JSON.stringify({ registryVersion: 1, projects: { [PID]: { folder } } }));
    put(join(folder, 'thirdlight.json'), JSON.stringify(marker));
    const inner = join(folder, 'thirdlight');
    for (const f of ['project.json', 'content.json', 'scenes/scene-main.json', 'cache/crate.bin']) put(join(inner, f), read(dirOf(), f));
    rmSync(dirOf(), { recursive: true });
    writeFileSync(join(folder, 'build.sh'), '#!/bin/sh\n', { mode: 0o755 });
    put(join(folder, 'node_modules', 'left-pad', 'index.js'), 'installed');
    put(join(root, 'elsewhere', 'big.bin'), 'not the game');
    symlinkSync(join(root, 'elsewhere'), join(folder, 'shared'));
    mkdirSync(join(folder, 'recordings'));
    linkSync(join(folder, 'build.sh'), join(folder, 'build-too.sh'));

    const { made } = auto(T0);
    expect(existsSync(join(made!, 'node_modules'))).toBe(false);
    rmSync(folder, { recursive: true });
    const id = made!.slice(backups.length + 1);
    const to = placeForCopy({ dataRoot: root, projectId: PID, root: backups, id });
    expect(to).toEqual({ projectId: PID, folder });
    restoreBackup({ backupDir: made!, dataRoot: root, as: to.projectId, folder: to.folder });
    expect(statSync(join(folder, 'build.sh')).mode & 0o111).toBe(0o111);
    expect(readlinkSync(join(folder, 'shared'))).toBe(join(root, 'elsewhere'));
    expect(lstatSync(join(folder, 'recordings')).isDirectory()).toBe(true);
    expect(read(folder, 'thirdlight/content.json')).toBe(read(made!, 'thirdlight/content.json'));
    // It is there again: another copy goes beside it.
    expect(placeForCopy({ dataRoot: root, projectId: PID, root: backups, id })).toEqual({ projectId: `${PID}-20261207-1200`, folder: `${folder}-20261207-1200` });
    expect(() => createBackup({ dataRoot: root, projectId: PID, outRoot: join(folder, 'backups') })).toThrow(/inside the game folder/);
  });
});
