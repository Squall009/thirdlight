/**
 * Backups of a project: what one holds, how it is made while the project is
 * in use, how it is checked and put back, and which of the automatic ones
 * stay.
 *
 * Plain JavaScript so `tools/backup.mjs` runs it without a build while the
 * backend's own backups run the very same code. Everything here blocks: the
 * backend runs it on a thread of its own.
 *
 * **What it is.** A directory: the project's files as they are, plus
 * `backup-manifest.json`, the list of them with SHA-256 digests. The manifest
 * is written last, so a directory without a valid one is not a backup. A
 * project in a game's own folder (registered in `<data root>/registry.json`)
 * is backed up as the WHOLE game folder: the marker, the project subfolder,
 * the assets, the art sources and `.git`. The game folder is the bound: a
 * symbolic link is kept as a link and nothing outside is followed or copied.
 * Thirdlight's process state (`.thirdlight/`) is left out; a light backup also
 * leaves out what is made again from the files (`LIGHT_WITHOUT`).
 *
 * **A project in use.** Nothing is stopped or locked. The files are copied,
 * then looked at again, and what changed meanwhile is copied again, until a
 * look that began with no transaction half-way finds every document as it was
 * copied. The copy is then the project at one moment, between two edits.
 *
 * **Automatic backups** lie in `<backups>/auto/<projectId>/<UTC stamp>/`. A
 * file that is as it was in the backup before is a hard link to that one's
 * copy (never to the project's file), so it takes no room twice and every
 * backup is still a whole directory. They thin out with age (`keptTimes`);
 * backups made by hand (`<backups>/<projectId>-<UTC stamp>/`) are never
 * removed.
 */
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statfsSync,
  symlinkSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const BACKUP_VERSION = 1;
/** A whole-game-folder backup (folder projects). */
export const FOLDER_BACKUP_VERSION = 2;
/** The folder of the automatic backups, inside the backup folder. */
export const AUTO_DIR = 'auto';
/** What a light backup leaves out: the project's cache (made again when the copy is opened) and installed packages. */
export const LIGHT_WITHOUT = Object.freeze(['cache', 'node_modules']);

const MANIFEST = 'backup-manifest.json';
const PROJECT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PROJECT_ID_CHARS = 64;
const STAMP_RE = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/;
/** The transaction journals the workspace keeps in `.thirdlight/` from before a change's first file to after its last. */
const JOURNAL_RE = /^journal(?:-\d{1,15})?\.json$/;
/** Files that go together: the project's documents and its voxel worlds. The others (art, a repository) stand alone. */
const TOGETHER_RE = /(?:\.json|\.tlasset)$|(?:^|\/)voxels\//;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Every automatic backup younger than this stays, then the last of each day, then the last of each week. */
export const KEEP_ALL_MS = DAY_MS;
export const KEEP_DAILY_MS = 14 * DAY_MS;
export const KEEP_WEEKLY_MS = 56 * DAY_MS;
/** The most backups one run removes: a wrong clock makes all of them look old at once. */
const REMOVED_PER_RUN = 3;
/** How old the last reading of a backup's linked files may be before they are read again. */
const REREAD_AFTER_MS = 7 * DAY_MS;

/** How often the files are looked at before a project that never rests is given up, and the waits between the looks. */
const LOOKS = 60;
const LOOK_WAITS_MS = [10, 20, 50, 100, 200, 400, 800, 1000];
/**
 * How often in a row the next look follows at once on one that copied a
 * document: the shorter the time between, the likelier no edit falls into it.
 */
const LOOKS_AT_ONCE = 3;
/** A file that stands alone counts as written when it has not changed for this long, and is taken as it was read after this many waits. */
const WRITTEN_AFTER_MS = 2000;
const WAITS_FOR_THE_REST = 6;

const COPY_CHUNK_BYTES = 4 * 1024 * 1024;
/** Written bytes are flushed at least this often, so that saving the project never waits for a backup's gigabytes. */
const FLUSH_EVERY_BYTES = 32 * 1024 * 1024;
/** What a backup leaves free on its disk: this much, or a tenth of a small disk. */
const LEAVE_FREE_BYTES = 5 * 1024 ** 3;
const LEAVE_FREE_SHARE = 0.1;

export class BackupError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isGone = (e) => e instanceof Error && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
const isInside = (path, dir) => path === dir || path.startsWith(`${dir}/`);
const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.ceil(bytes / 1e6)} MB`);

/** `20261225T140000Z`: a backup's time as its folder is named (UTC, to the second). */
export function stampOf(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** The time a backup's folder name holds (ms), or null when it is no such name. */
export function timeOfStamp(name) {
  const m = STAMP_RE.exec(name);
  if (m === null) return null;
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`);
  return Number.isNaN(t) ? null : t;
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The names in a folder, sorted; none when it is not there. */
function namesIn(dir) {
  try {
    return readdirSync(dir).sort();
  } catch (e) {
    if (isGone(e)) return [];
    throw e;
  }
}

/**
 * One look at everything under `dir`, in one order: each file's state (a file
 * written, replaced or moved since has another), each symbolic link's target,
 * and the folders with nothing in them. What goes away meanwhile is left out,
 * and so is a socket or a pipe, which holds nothing to keep. `skip` says which
 * paths are not looked at.
 */
function lookAt(dir, skip) {
  const files = new Map();
  const links = [];
  const emptyDirs = [];
  const walk = (at, rel) => {
    let held = 0;
    for (const name of namesIn(at)) {
      const path = rel === '' ? name : `${rel}/${name}`;
      if (skip(path, name)) continue;
      const abs = join(at, name);
      try {
        const st = lstatSync(abs, { bigint: true });
        if (st.isSymbolicLink()) links.push({ path, target: readlinkSync(abs) });
        else if (st.isDirectory()) walk(abs, path);
        else if (st.isFile()) files.set(path, { state: stateOf(st), changedMs: Number(st.ctimeMs), bytes: Number(st.size), exec: (Number(st.mode) & 0o111) !== 0 });
        else continue;
        held += 1;
      } catch (e) {
        if (!isGone(e)) throw e;
      }
    }
    if (held === 0 && rel !== '') emptyDirs.push(rel);
  };
  walk(dir, '');
  return { files, links, emptyDirs };
}

const stateOf = (st) => `${st.mtimeNs}:${st.ctimeNs}:${st.ino}:${st.size}`;

let chunk = null;

/** Reads a file of any size in parts. */
function readParts(path, take) {
  chunk ??= Buffer.allocUnsafe(COPY_CHUNK_BYTES);
  const fd = openSync(path, 'r');
  try {
    for (;;) {
      const n = readSync(fd, chunk, 0, chunk.length, null);
      if (n === 0) return;
      take(chunk.subarray(0, n));
    }
  } finally {
    closeSync(fd);
  }
}

function hashFile(path) {
  const hash = createHash('sha256');
  let bytes = 0;
  readParts(path, (part) => {
    hash.update(part);
    bytes += part.length;
  });
  return { sha256: hash.digest('hex'), bytes };
}

/** Writes a new file through `fill(write)`; it is on the disk when this returns, or (`later`) once `flushFile` was called for it. */
function writeNew(path, fill, later = false) {
  const fd = openSync(path, 'wx');
  try {
    let waiting = 0;
    fill((part) => {
      for (let at = 0; at < part.length; ) at += writeSync(fd, part, at, part.length - at);
      waiting += part.length;
      if (waiting < FLUSH_EVERY_BYTES) return;
      fsyncSync(fd);
      waiting = 0;
    });
    if (!later) fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function flushFile(path) {
  const fd = openSync(path, 'r+');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Copies one file and says what was copied. */
function copyFile(from, to, later = false) {
  const hash = createHash('sha256');
  let bytes = 0;
  writeNew(
    to,
    (write) =>
      readParts(from, (part) => {
        hash.update(part);
        bytes += part.length;
        write(part);
      }),
    later,
  );
  return { sha256: hash.digest('hex'), bytes };
}

const writeText = (path, text) => writeNew(path, (write) => write(Buffer.from(text)));

/** A rename is on the disk once its folder is (Windows has no such flush). */
function flushDir(dir) {
  try {
    const fd = openSync(dir, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    if (process.platform !== 'win32') throw e;
  }
}

/** The free and whole size of the disk a folder is on. */
function diskSpace(dir) {
  const s = statfsSync(dir);
  return { free: s.bavail * s.bsize, total: s.blocks * s.bsize };
}

function readRevision(projectDir) {
  const revisionOf = (file, pick) => {
    const r = pick(JSON.parse(readFileSync(file, 'utf8')));
    return Number.isInteger(r) ? r : null;
  };
  try {
    // A project of several files: its revision is the highest.
    if (existsSync(join(projectDir, 'content.json'))) {
      const all = [revisionOf(join(projectDir, 'content.json'), (d) => d?.revision)];
      for (const f of namesIn(join(projectDir, 'scenes'))) if (f.endsWith('.json')) all.push(revisionOf(join(projectDir, 'scenes', f), (d) => d?.scene?.revision));
      const known = all.filter((r) => r !== null);
      return known.length === 0 ? null : Math.max(...known);
    }
    return revisionOf(join(projectDir, 'scenes', 'main.json'), (d) => d?.scene?.revision);
  } catch {
    return null;
  }
}

/**
 * Where a project's files live: a folder project (registered in
 * <dataRoot>/registry.json) or <dataRoot>/projects/<id>.
 */
export function locateProject(dataRoot, projectId) {
  try {
    const reg = JSON.parse(readFileSync(join(dataRoot, 'registry.json'), 'utf8'));
    const folder = reg?.projects?.[projectId]?.folder;
    if (typeof folder === 'string') {
      const marker = JSON.parse(readFileSync(join(folder, 'thirdlight.json'), 'utf8'));
      return { projectDir: join(folder, marker.projectDir ?? 'thirdlight'), folder, marker };
    }
  } catch {
    // no registry, or an unreadable folder: fall through to the data root
  }
  return { projectDir: join(dataRoot, 'projects', projectId), folder: null, marker: null };
}

/** The project as a backup reads it: the folder it copies, and which paths in it are the project's own. */
function sourceOf(dataRoot, projectId) {
  if (!PROJECT_ID_RE.test(projectId)) throw new BackupError('invalid_project_id', `"${projectId}" is not a project id`);
  const { projectDir, folder, marker } = locateProject(dataRoot, projectId);
  if (!existsSync(join(projectDir, 'project.json'))) throw new BackupError('project_not_found', `no project "${projectId}" under ${join(dataRoot, 'projects')}`);
  const sub = marker?.projectDir ?? 'thirdlight';
  return { projectId, projectDir, folder, marker, sub, base: folder ?? projectDir, own: folder === null ? '' : `${sub}/` };
}

/** Which paths of a project a backup leaves out. */
function leftOut(source, light) {
  return (path, name) => path === `${source.own}.thirdlight` || path === MANIFEST || (light && (path === `${source.own}${LIGHT_WITHOUT[0]}` || name === LIGHT_WITHOUT[1]));
}

/** A change to the project that is not all on the disk yet (its journal's path), or null. */
function halfWay(source) {
  const dir = join(source.projectDir, '.thirdlight');
  const journal = namesIn(dir).find((n) => JOURNAL_RE.test(n));
  return journal === undefined ? null : join(dir, journal);
}

/**
 * Copies a project's files with `take(path, seen)` until the copy is what was
 * there at one moment: a look that finds every document as it was copied, with
 * no change half-way as it began. Files that stand alone are copied until
 * nothing writes to them any more, or, after a while, as they were read (a log
 * never rests); a document that never rests is an error.
 */
function copyAtRest(source, skip, { first, take, drop, pause }) {
  const held = new Map();
  let seen = first;
  let restless = '';
  let waits = 0;
  let atOnce = 0;
  const wait = () => {
    atOnce = 0;
    pause(LOOK_WAITS_MS[Math.min(waits, LOOK_WAITS_MS.length - 1)]);
    waits += 1;
  };
  for (let n = 0; n < LOOKS; n += 1) {
    const journal = halfWay(source);
    if (journal !== null) {
      restless = journal;
      wait();
      continue;
    }
    if (n > 0) seen = lookAt(source.base, skip);
    /** The first document, and the first file that stands alone, that is not as it was copied. */
    let document = null;
    let alone = null;
    const moved = (path) => {
      if (TOGETHER_RE.test(path)) document ??= path;
      else alone ??= path;
    };
    for (const path of held.keys()) {
      if (seen.files.has(path)) continue;
      drop(path);
      held.delete(path);
      moved(path);
    }
    for (const [path, now] of seen.files) {
      if (held.get(path)?.state === now.state) {
        if (alone === null && Math.abs(Date.now() - now.changedMs) < WRITTEN_AFTER_MS && !TOGETHER_RE.test(path)) alone = path;
        continue;
      }
      const got = take(path, now);
      if (got === null) held.delete(path);
      else held.set(path, got);
      moved(path);
    }
    if (document === null && (alone === null || waits >= WAITS_FOR_THE_REST)) return { held, seen };
    restless = join(source.base, document ?? alone);
    if (document === null || atOnce === LOOKS_AT_ONCE) wait();
    else {
      atOnce += 1;
      pause(0);
    }
  }
  throw JOURNAL_RE.test(restless.split(/[\\/]/).at(-1) ?? '')
    ? new BackupError('backup_unfinished_change', `a change to "${source.projectId}" was interrupted and is not all on the disk (${restless}): open the project once, which completes it, then back it up`)
    : new BackupError('backup_busy', `"${source.projectId}" kept changing while it was copied (${restless}): try again when it is quiet`);
}

/** The list a manifest's digest covers. */
const inventoryDigest = (m) => sha256(JSON.stringify(m.links === undefined && m.emptyDirs === undefined ? m.files : { files: m.files, links: m.links ?? [], emptyDirs: m.emptyDirs ?? [] }));

/**
 * Makes one backup at `dest`: complete, or nothing is left there.
 *
 * `last` is a backup of this project whose unchanged files are linked rather
 * than copied (`states`: each file's state when it was made; `reread`: its
 * files are read again before they are trusted).
 */
function makeBackup({ source, dest, light, now, last = null, seen, pause = sleep, space = diskSpace }) {
  const root = dirname(dest);
  if (source.folder !== null && isInside(resolve(root), resolve(source.folder))) {
    throw new BackupError('backup_destination_inside', `the backup folder ${resolve(root)} is inside the game folder ${resolve(source.folder)}; choose one outside it`);
  }
  if (existsSync(dest)) throw new BackupError('backup_destination_exists', `${dest} already exists`);
  const skip = leftOut(source, light);
  const first = seen ?? lookAt(source.base, skip);
  const partial = `${dest}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  try {
    const room = roomFor(source, root, space, first, last);
    const dirs = new Set();
    let stored = 0;
    // Flushed together: flushing a document as it is copied would only give the project time to change before the next look.
    const unflushed = new Set();
    let waiting = 0;
    const flush = () => {
      for (const target of unflushed) flushFile(target);
      unflushed.clear();
      waiting = 0;
    };
    const remove = (target) => {
      rmSync(target, { force: true });
      unflushed.delete(target);
    };
    const link = (was, target) => {
      const copy = join(last.dir, was.path);
      try {
        if (lstatSync(copy).size !== was.bytes || (last.reread && hashFile(copy).sha256 !== was.sha256)) return false;
        linkSync(copy, target);
        return true;
      } catch {
        // No hard links on this disk, or the copy is gone: the file is copied again.
        return false;
      }
    };
    const take = (path, at) => {
      const from = join(source.base, path);
      const target = join(partial, path);
      if (!dirs.has(dirname(target))) dirs.add(mkdirSync(dirname(target), { recursive: true }) ?? dirname(target));
      remove(target);
      const was = last?.files.get(path);
      if (was !== undefined && last.states[path] === at.state && link(was, target)) return { state: at.state, sha256: was.sha256, bytes: was.bytes, exec: at.exec };
      try {
        // The same bytes under another name or date (a moved folder, a machine put back): still no second copy.
        const read = last?.sizes.has(at.bytes) ? hashFile(from) : null;
        const twin = read === null ? undefined : last.byDigest.get(read.sha256);
        const linked = twin !== undefined && link(twin, target);
        if (!linked) room.need(at.bytes);
        const got = linked ? read : copyFile(from, target, true);
        if (!linked) {
          stored += got.bytes;
          unflushed.add(target);
          waiting += got.bytes;
          if (waiting >= FLUSH_EVERY_BYTES) flush();
        }
        // Written to while it was read: it is looked at again.
        const settled = stateOf(lstatSync(from, { bigint: true })) === at.state;
        return { state: settled ? at.state : '', ...got, exec: at.exec };
      } catch (e) {
        if (!isGone(e)) throw e;
        remove(target);
        return null;
      }
    };
    const { held, seen: end } = copyAtRest(source, skip, { first, take, drop: (path) => remove(join(partial, path)), pause });
    flush();
    for (const { path, target } of end.links) {
      mkdirSync(dirname(join(partial, path)), { recursive: true });
      symlinkSync(target, join(partial, path));
    }
    for (const path of end.emptyDirs) mkdirSync(join(partial, path), { recursive: true });
    const files = [...end.files.keys()].filter((p) => held.has(p)).map((path) => {
      const h = held.get(path);
      return { path, sha256: h.sha256, bytes: h.bytes, ...(h.exec ? { exec: true } : {}) };
    });
    const manifest = {
      backupVersion: source.folder !== null ? FOLDER_BACKUP_VERSION : BACKUP_VERSION,
      projectId: source.projectId,
      createdAt: new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      revision: readRevision(join(partial, source.own)),
      // A folder project: file paths are relative to the game folder.
      ...(source.folder !== null ? { scope: 'game-folder', folder: source.folder, marker: source.marker, projectDir: source.sub } : {}),
      ...(light ? { without: LIGHT_WITHOUT } : {}),
      ...(end.links.length > 0 ? { links: end.links } : {}),
      ...(end.emptyDirs.length > 0 ? { emptyDirs: end.emptyDirs } : {}),
      files,
    };
    manifest.inventoryDigest = inventoryDigest(manifest);
    // The manifest is the last write: a directory without it is not a backup.
    writeText(join(partial, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
    renameSync(partial, dest);
    flushDir(root);
    return { dir: dest, manifest, stored, states: Object.fromEntries([...held].map(([path, h]) => [path, h.state])) };
  } catch (e) {
    rmSync(partial, { recursive: true, force: true });
    if (e instanceof Error && e.code === 'ENOSPC') throw new BackupError('backup_no_room', `the disk of ${root} is full; no backup was made`);
    throw e;
  }
}

/** Refuses a backup that would fill its disk: what is surely needed at once, each file as it comes. */
function roomFor(source, root, space, seen, last) {
  const { free, total } = space(root);
  const leave = Math.min(LEAVE_FREE_BYTES, total * LEAVE_FREE_SHARE);
  const refuse = (need) => new BackupError('backup_no_room', `a backup of "${source.projectId}" needs ${size(need)} and the disk of ${root} has ${size(free)} free, of which ${size(leave)} stay free; no backup was made`);
  let sure = 0;
  for (const [path, f] of seen.files) if (last === null || (last.states[path] !== f.state && !last.sizes.has(f.bytes))) sure += f.bytes;
  if (sure > 0 && sure > free - leave) throw refuse(sure);
  let taken = 0;
  return {
    need(bytes) {
      taken += bytes;
      if (bytes > 0 && taken > free - leave) throw refuse(taken);
    },
  };
}

/** Creates a backup of a project under `outRoot`, complete with its cache. Returns the backup directory and its manifest. */
export function createBackup({ dataRoot, projectId, outRoot, now = new Date(), pause, space }) {
  const source = sourceOf(dataRoot, projectId);
  mkdirSync(outRoot, { recursive: true });
  const { dir, manifest } = makeBackup({ source, dest: join(outRoot, `${projectId}-${stampOf(+now)}`), light: false, now: +now, pause, space });
  return { dir, manifest };
}

const autoDir = (root, projectId) => join(root, AUTO_DIR, projectId);
const statesFile = (root, projectId) => join(autoDir(root, projectId), 'states.json');

/** The newest automatic backup as the next one uses it, or null when there is none that can be used. */
function lastAutomatic(root, projectId, now) {
  const dir = autoDir(root, projectId);
  const name = namesIn(dir).filter((n) => timeOfStamp(n) !== null).at(-1);
  if (name === undefined) return null;
  const manifest = readManifest(join(dir, name));
  if (manifest === null) return null;
  // The states are this machine's memory of the project's files; without them every file is read again.
  let states = {};
  let readAt = 0;
  try {
    const s = JSON.parse(readFileSync(statesFile(root, projectId), 'utf8'));
    if (s.backup === name) {
      states = s.states;
      readAt = s.readAt;
    }
  } catch {
    // none, or unreadable: as said above
  }
  const files = new Map(manifest.files.map((f) => [f.path, f]));
  return {
    dir: join(dir, name),
    name,
    manifest,
    files,
    byDigest: new Map(manifest.files.map((f) => [f.sha256, f])),
    sizes: new Set(manifest.files.map((f) => f.bytes)),
    states,
    readAt,
    reread: !(now - readAt < REREAD_AFTER_MS),
  };
}

function readManifest(dir) {
  try {
    const m = JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8'));
    return Array.isArray(m?.files) ? m : null;
  } catch {
    return null;
  }
}

function rememberStates(root, projectId, value) {
  const file = statesFile(root, projectId);
  rmSync(`${file}.new`, { force: true });
  writeText(`${file}.new`, `${JSON.stringify(value)}\n`);
  renameSync(`${file}.new`, file);
}

/** What two backups must share to be the same. */
const contentOf = (m) => JSON.stringify([m.inventoryDigest, m.links ?? [], m.emptyDirs ?? []]);

/**
 * Makes the project's next automatic backup when something in it changed since
 * the last one (`made`: its folder; null: nothing had changed), and removes
 * the ones that are not kept any more.
 */
export function autoBackup({ dataRoot, projectId, root, now = Date.now(), pause, space }) {
  const source = sourceOf(dataRoot, projectId);
  const dir = autoDir(root, projectId);
  mkdirSync(dir, { recursive: true });
  // Left by a backup that was cut off.
  for (const n of namesIn(dir)) if (n.endsWith('.partial')) rmSync(join(dir, n), { recursive: true, force: true });
  const last = lastAutomatic(root, projectId, now);
  const seen = lookAt(source.base, leftOut(source, true));
  if (last !== null && sameLook(last, seen)) return { made: null, stored: 0, removed: [] };
  const made = makeBackup({ source, dest: join(dir, stampOf(now)), light: true, now, last, seen, pause, space });
  const readAt = last === null || last.reread ? now : last.readAt;
  if (last !== null && contentOf(last.manifest) === contentOf(made.manifest)) {
    // Files were touched and hold what they held: the last backup is still the project.
    rmSync(made.dir, { recursive: true, force: true });
    rememberStates(root, projectId, { backup: last.name, readAt: last.readAt, states: made.states });
    return { made: null, stored: 0, removed: [] };
  }
  rememberStates(root, projectId, { backup: stampOf(now), readAt, states: made.states });
  return { made: made.dir, stored: made.stored, removed: thinOut(dir, now) };
}

/** Whether a look finds the files, links and empty folders the last backup was made of. */
function sameLook(last, seen) {
  if (seen.files.size !== last.files.size) return false;
  for (const [path, f] of seen.files) if (last.states[path] !== f.state) return false;
  return JSON.stringify([seen.links, seen.emptyDirs]) === JSON.stringify([last.manifest.links ?? [], last.manifest.emptyDirs ?? []]);
}

/**
 * Which automatic backups stay, of their times (ms): the newest; every one of
 * the last day; the last of each day for two weeks; the last of each week for
 * eight. Days and weeks are the server's own calendar's.
 */
export function keptTimes(times, now) {
  const dayOf = (t) => {
    const d = new Date(t);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
  };
  // 1970-01-01 was a Thursday; a week starts on Monday.
  const weekOf = (t) => Math.floor((dayOf(t) + 3) / 7);
  const days = new Set();
  const weeks = new Set();
  const kept = new Set();
  for (const t of [...times].sort((a, b) => b - a)) {
    const age = now - t;
    const newest = kept.size === 0;
    if (newest || age < KEEP_ALL_MS || (age < KEEP_DAILY_MS && !days.has(dayOf(t))) || (age < KEEP_WEEKLY_MS && !weeks.has(weekOf(t)))) kept.add(t);
    days.add(dayOf(t));
    weeks.add(weekOf(t));
  }
  return kept;
}

/** Removes the automatic backups in `dir` that are not kept, the oldest first and a few at a time. */
function thinOut(dir, now) {
  const names = namesIn(dir).filter((n) => timeOfStamp(n) !== null);
  const kept = keptTimes(names.map(timeOfStamp), now);
  const gone = names.filter((n) => !kept.has(timeOfStamp(n))).slice(0, REMOVED_PER_RUN);
  for (const n of gone) {
    // Renamed first: a removal that is cut off never leaves half a backup under a backup's name.
    renameSync(join(dir, n), join(dir, `${n}.partial`));
    rmSync(join(dir, `${n}.partial`), { recursive: true, force: true });
  }
  return gone;
}

/** A light backup made because someone asked: kept until it is removed by hand. */
export function keepBackup({ dataRoot, projectId, root, now = Date.now(), pause, space }) {
  const source = sourceOf(dataRoot, projectId);
  mkdirSync(root, { recursive: true });
  // Left by one that was cut off: a day on, nothing is still writing it.
  for (const n of namesIn(root)) {
    const at = n.startsWith(`${projectId}-`) && n.endsWith('.partial') ? timeOfStamp(n.slice(projectId.length + 1, -'.partial'.length)) : null;
    if (at !== null && now - at > DAY_MS) rmSync(join(root, n), { recursive: true, force: true });
  }
  return { made: makeBackup({ source, dest: join(root, `${projectId}-${stampOf(now)}`), light: true, now, last: lastAutomatic(root, projectId, now), pause, space }).dir };
}

/**
 * A project's backups by the names of their folders alone, the newest first:
 * `id` is the folder below `root`.
 */
export function projectBackups(root, projectId) {
  const out = [];
  const add = (id, name, automatic) => {
    const at = timeOfStamp(name);
    if (at !== null) out.push({ id, at, automatic });
  };
  for (const name of namesIn(autoDir(root, projectId))) add(`${AUTO_DIR}/${projectId}/${name}`, name, true);
  for (const name of namesIn(root)) if (name.startsWith(`${projectId}-`)) add(name, name.slice(projectId.length + 1), false);
  return out.sort((a, b) => b.at - a.at);
}

/** Every project id that has a backup under `root`. */
export function backedUpProjects(root) {
  const ids = new Set(namesIn(join(root, AUTO_DIR)).filter((id) => namesIn(autoDir(root, id)).some((s) => timeOfStamp(s) !== null)));
  for (const name of namesIn(root)) {
    const cut = name.lastIndexOf('-');
    if (cut > 0 && timeOfStamp(name.slice(cut + 1)) !== null) ids.add(name.slice(0, cut));
  }
  return [...ids].filter((id) => PROJECT_ID_RE.test(id)).sort();
}

/** The project a backup was made of: its name, and whether its game folder still holds it (one taken off the project list stays where it is). */
export function backedUpProject(dir) {
  const m = readManifest(dir);
  const read = (path) => {
    try {
      return JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      return null;
    }
  };
  return {
    name: read(join(dir, m?.projectDir ?? '', 'project.json'))?.name ?? null,
    inPlace: typeof m?.folder === 'string' && read(join(m.folder, 'thirdlight.json'))?.projectId === m.projectId,
  };
}

/** Every backup folder under `root`, the unfinished ones too. */
export function listBackups(root) {
  const out = [];
  const add = (dir) => {
    if (!lstatSync(dir).isDirectory()) return;
    const m = readManifest(dir);
    out.push(m === null ? { dir, complete: false } : { dir, complete: true, projectId: m.projectId, createdAt: m.createdAt, revision: m.revision, files: m.files.length });
  };
  for (const name of namesIn(root)) if (name !== AUTO_DIR) add(join(root, name));
  for (const id of namesIn(join(root, AUTO_DIR))) for (const name of namesIn(autoDir(root, id))) if (!name.startsWith('states.json')) add(join(autoDir(root, id), name));
  return out;
}

/** Whether a manifest's path stays inside the backup. */
const isPlainPath = (p) => typeof p === 'string' && p !== '' && !p.startsWith('/') && !/^[a-z]:/i.test(p) && !p.split(/[\\/]/).includes('..');

/** Read + check a backup directory: every file is read again. Returns the manifest and the problems found. */
export function verifyBackup(backupDir) {
  const problems = [];
  const manifestPath = join(backupDir, MANIFEST);
  if (!existsSync(manifestPath)) return { ok: false, manifest: null, problems: [`no ${MANIFEST} (not a complete backup)`] };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (e) {
    return { ok: false, manifest: null, problems: [`${MANIFEST} is not valid JSON: ${e.message}`] };
  }
  const whole = manifest.backupVersion === FOLDER_BACKUP_VERSION;
  const links = manifest.links ?? [];
  const emptyDirs = manifest.emptyDirs ?? [];
  if (
    (manifest.backupVersion !== BACKUP_VERSION && !whole) ||
    (whole && (manifest.scope !== 'game-folder' || typeof manifest.projectDir !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(manifest.projectDir))) ||
    !PROJECT_ID_RE.test(String(manifest.projectId)) ||
    ![manifest.files, links, emptyDirs].every(Array.isArray)
  ) {
    return { ok: false, manifest, problems: [`${MANIFEST} has an unexpected shape`] };
  }
  if (inventoryDigest(manifest) !== manifest.inventoryDigest) problems.push('the file inventory does not match its digest');
  const linked = new Set(links.map((l) => l.path));
  // A path that goes through a link would be written wherever the link leads.
  const isSafe = (p) => isPlainPath(p) && !p.split('/').some((_, i, parts) => i > 0 && linked.has(parts.slice(0, i).join('/')));
  const listed = new Set();
  for (const f of manifest.files) {
    if (!isSafe(f.path) || linked.has(f.path)) {
      problems.push(`inventory path rejected: ${String(f.path)}`);
      continue;
    }
    listed.add(f.path);
    let now;
    try {
      now = hashFile(join(backupDir, f.path));
    } catch (e) {
      if (!isGone(e)) throw e;
      problems.push(`missing: ${f.path}`);
      continue;
    }
    if (now.bytes !== f.bytes || now.sha256 !== f.sha256) problems.push(`modified: ${f.path}`);
  }
  for (const p of [...linked, ...emptyDirs]) if (!isSafe(p)) problems.push(`inventory path rejected: ${String(p)}`);
  const present = lookAt(backupDir, (path) => path === MANIFEST);
  for (const p of present.files.keys()) if (!listed.has(p)) problems.push(`not in the inventory: ${p}`);
  const targets = new Map(present.links.map((l) => [l.path, l.target]));
  for (const l of links) if (targets.get(l.path) !== l.target) problems.push(`${targets.has(l.path) ? 'modified' : 'missing'}: ${l.path} (a link)`);
  for (const l of present.links) if (!linked.has(l.path)) problems.push(`not in the inventory: ${l.path} (a link)`);
  const pre = whole ? `${manifest.projectDir}/` : '';
  // Older layouts: scenes/main.json; today's: content.json plus one file per scene.
  if (!listed.has(`${pre}project.json`) || (!listed.has(`${pre}scenes/main.json`) && !listed.has(`${pre}content.json`))) {
    problems.push(`the backup lacks ${pre}project.json or its scene files (scenes/main.json, or content.json + scenes/)`);
  }
  if (whole && !listed.has('thirdlight.json')) problems.push('the game-folder backup lacks thirdlight.json');
  return { ok: problems.length === 0, manifest, problems };
}

/** The types of the documents that name the project they belong to. */
const OWNED_TYPES = new Set(['thirdlight-envelope', 'project-content', 'scene', 'block-chunk']);

/**
 * One file of a backup as it is put back under another id or name: null when
 * it is copied as it is. A document that belongs to the project takes the new
 * id and forgets the answers it kept for repeated requests, which were the
 * other project's.
 */
function retitled(path, read, { from, projectId, name, manifestPath, markerPath }) {
  if (projectId === from && name === undefined) return null;
  const isManifest = path === manifestPath;
  if (!isManifest && path !== markerPath && (projectId === from || !path.endsWith('.json'))) return null;
  const bytes = read();
  if (!isManifest && path !== markerPath && !bytes.includes('"projectId"')) return null;
  let doc;
  try {
    doc = JSON.parse(bytes.toString('utf8'));
  } catch {
    // Not one of the project's documents (or a damaged one, kept as it is).
    return null;
  }
  if (isManifest || path === markerPath) {
    doc[isManifest ? 'id' : 'projectId'] = projectId;
    if (name !== undefined) doc.name = name;
  } else {
    if (!OWNED_TYPES.has(doc?.type) || doc.projectId !== from) return null;
    doc.projectId = projectId;
    if (Array.isArray(doc.retry?.records)) doc.retry.records = [];
  }
  return `${JSON.stringify(doc, null, 2)}\n`;
}

/**
 * Restores a verified backup and never writes over anything: into
 * `<dataRoot>/projects/<projectId>`, or into `folder`, which a backup of a
 * whole game folder needs. `as` is another project id and `name` another name
 * for it.
 */
export function restoreBackup({ backupDir, dataRoot, as, folder = null, name }) {
  const v = verifyBackup(backupDir);
  if (!v.ok) throw new BackupError('backup_invalid', `refusing to restore ${backupDir}:\n  ${v.problems.join('\n  ')}`);
  const m = v.manifest;
  const projectId = as ?? m.projectId;
  if (!PROJECT_ID_RE.test(projectId)) throw new BackupError('invalid_project_id', `"${projectId}" is not a project id`);
  const whole = m.backupVersion === FOLDER_BACKUP_VERSION;
  const retitle = { from: m.projectId, projectId, name, manifestPath: whole ? `${m.projectDir}/project.json` : 'project.json', markerPath: whole ? 'thirdlight.json' : null };
  if (whole) {
    if (folder === null) throw new BackupError('restore_needs_folder', 'this backup holds a whole game folder; restore it with --folder <dir> (a new or empty folder)');
    if (namesIn(folder).length > 0) throw new BackupError('restore_destination_exists', `${folder} already exists and is not empty; restore never overwrites`);
    putBack(backupDir, m, `${resolve(folder)}.restore-${process.pid}`, folder, retitle);
    return { dir: join(folder, m.projectDir), projectId, revision: m.revision, folder, files: m.files.length };
  }
  if (folder === null) {
    const dest = join(dataRoot, 'projects', projectId);
    if (existsSync(dest)) throw new BackupError('restore_destination_exists', `${dest} already exists; restore never overwrites (use --as <newProjectId> or move it away)`);
    putBack(backupDir, m, join(dataRoot, 'projects', `.restore-${projectId}-${process.pid}`), dest, retitle);
    return { dir: dest, projectId, revision: m.revision };
  }
  // The project's files alone, into a game folder: <folder>/thirdlight.json + <folder>/<projectDir>/.
  const sub = m.marker?.projectDir ?? 'thirdlight';
  const dest = join(folder, sub);
  if (existsSync(join(folder, 'thirdlight.json'))) throw new BackupError('restore_destination_exists', `${folder} already holds a thirdlight.json; restore never overwrites`);
  if (existsSync(dest)) throw new BackupError('restore_destination_exists', `${dest} already exists; restore never overwrites`);
  putBack(backupDir, m, join(folder, `.restore-${projectId}-${process.pid}`), dest, retitle);
  writeText(join(folder, 'thirdlight.json'), `${JSON.stringify({ thirdlightProject: 1, ...(m.marker ?? {}), name: name ?? m.marker?.name ?? projectId, projectId, projectDir: sub }, null, 2)}\n`);
  return { dir: dest, projectId, revision: m.revision, folder };
}

/** Copies a backup's files to `partial`, then moves them to `dest` in one step (`dest`: absent or an empty folder). */
function putBack(backupDir, manifest, partial, dest, retitle) {
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  try {
    for (const f of manifest.files) {
      const from = join(backupDir, f.path);
      const target = join(partial, f.path);
      mkdirSync(dirname(target), { recursive: true });
      const text = retitled(f.path, () => readFileSync(from), retitle);
      if (text === null) copyFile(from, target);
      else writeText(target, text);
      if (f.exec === true) chmodSync(target, 0o755);
    }
    for (const path of manifest.emptyDirs ?? []) mkdirSync(join(partial, path), { recursive: true });
    for (const { path, target } of manifest.links ?? []) {
      mkdirSync(dirname(join(partial, path)), { recursive: true });
      symlinkSync(target, join(partial, path));
    }
    if (existsSync(dest)) rmSync(dest, { recursive: true });
    renameSync(partial, dest);
    flushDir(dirname(dest));
  } catch (e) {
    rmSync(partial, { recursive: true, force: true });
    throw e;
  }
}

/** Where a copy made from a backup goes: beside the project, or in its own place when it is not there any more. */
export function placeForCopy({ dataRoot, projectId, root, id }) {
  const m = readManifest(join(root, id));
  if (m === null) throw new BackupError('backup_invalid', `${join(root, id)} has no readable ${MANIFEST}`);
  const whole = m.backupVersion === FOLDER_BACKUP_VERSION;
  const isFree = (projectAs, folder) => !existsSync(join(dataRoot, 'projects', projectAs)) && locateProject(dataRoot, projectAs).folder === null && (folder === null || namesIn(folder).length === 0);
  const own = whole ? m.folder : null;
  if (isFree(projectId, own)) return { projectId, folder: own };
  const day = stampOf(timeOfStamp(id.slice(-16)) ?? Date.parse(m.createdAt)).slice(0, 13).toLowerCase().replace('t', '-');
  for (let n = 1; ; n += 1) {
    const tail = n === 1 ? `-${day}` : `-${day}-${n}`;
    const as = `${projectId.slice(0, PROJECT_ID_CHARS - tail.length)}${tail}`;
    const folder = whole ? `${m.folder}${tail}` : null;
    if (isFree(as, folder)) return { projectId: as, folder };
  }
}
