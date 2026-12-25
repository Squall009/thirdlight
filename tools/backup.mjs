#!/usr/bin/env node
/**
 * Backups of the projects of a Thirdlight data root, by hand (plain Node; the
 * server makes its own every hour, see docs/deployment.md).
 *
 *   node tools/backup.mjs create  <projectId> [--data-root DIR] [--out DIR]
 *   node tools/backup.mjs verify  <backupDir>
 *   node tools/backup.mjs restore <backupDir> [--data-root DIR] [--as <newProjectId>] [--name NAME] [--folder DIR]
 *   node tools/backup.mjs list    [--data-root DIR] [--out DIR]
 *
 * `create` copies a project as it is at one moment, also while a server has
 * it open, to `<out>/<projectId>-<UTC stamp>/`: complete, its cache too, and
 * never removed by itself. `verify` reads every file of a backup again.
 * `restore` verifies first and never writes over anything; `--as` gives the
 * copy another id. A project in a game's own folder is backed up as the whole
 * game folder and goes back with `--folder` into a new or empty one; register
 * it afterwards (the editor's "Open project folder…" or `node
 * tools/project.mjs register <dir>`).
 *
 * What a backup is: packages/backend/src/project-backup.mjs. Defaults: data
 * root `~/thirdlight`, backups under `<data root>/backups`.
 */
import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BackupError, createBackup, listBackups, restoreBackup, verifyBackup } from '../packages/backend/src/project-backup.mjs';

const USAGE = `usage: node tools/backup.mjs create <projectId> | verify <dir> | restore <dir> [--as <id>] [--name NAME] [--folder <dir>] | list  [--data-root DIR] [--out DIR]\n`;

function parse(argv) {
  const opts = { dataRoot: join(homedir(), 'thirdlight'), out: null, as: null, name: null, folder: null, positional: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      if (argv[i + 1] === undefined) throw new BackupError('usage', `${a} needs a value`);
      i += 1;
      return argv[i];
    };
    if (a === '--data-root') opts.dataRoot = resolve(next());
    else if (a === '--out') opts.out = resolve(next());
    else if (a === '--as') opts.as = next();
    else if (a === '--name') opts.name = next();
    else if (a === '--folder') opts.folder = resolve(next());
    else if (a.startsWith('--')) throw new BackupError('usage', `unknown option ${a}`);
    else opts.positional.push(a);
  }
  if (opts.out === null) opts.out = join(opts.dataRoot, 'backups');
  return opts;
}

function run(cmd, opts) {
  const [what] = opts.positional;
  const say = (line) => process.stdout.write(`${line}\n`);
  if (cmd === 'create') {
    if (!what) throw new BackupError('usage', 'create needs a project id');
    const r = createBackup({ dataRoot: opts.dataRoot, projectId: what, outRoot: opts.out });
    say(`backup: ${r.dir} (${r.manifest.files.length} files, revision ${r.manifest.revision ?? 'unknown'})`);
  } else if (cmd === 'verify') {
    if (!what) throw new BackupError('usage', 'verify needs a backup directory');
    const v = verifyBackup(resolve(what));
    if (!v.ok) throw new BackupError('verify', `FAILED\n  ${v.problems.join('\n  ')}`);
    say(`verify: OK (${v.manifest.projectId}, ${v.manifest.files.length} files, revision ${v.manifest.revision ?? 'unknown'})`);
  } else if (cmd === 'restore') {
    if (!what) throw new BackupError('usage', 'restore needs a backup directory');
    const r = restoreBackup({ backupDir: resolve(what), dataRoot: opts.dataRoot, as: opts.as ?? undefined, name: opts.name ?? undefined, folder: opts.folder });
    say(`restore: ${r.dir} (project ${r.projectId}, revision ${r.revision ?? 'unknown'})`);
    if (r.folder) say(`register it: node tools/project.mjs register ${r.folder}   (or the editor's "Open project folder…")`);
  } else if (cmd === 'list') {
    for (const b of listBackups(opts.out)) {
      const name = relative(opts.out, b.dir);
      say(b.complete ? `${name}  ${b.projectId}  revision ${b.revision ?? '?'}  ${b.files} files  ${b.createdAt}` : `${name}  INCOMPLETE (no manifest)`);
    }
  } else {
    throw new BackupError('usage', 'command must be create | verify | restore | list');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  try {
    run(cmd, parse(rest));
  } catch (e) {
    if (!(e instanceof BackupError)) throw e;
    process.stderr.write(`${e.code === 'verify' ? 'verify' : 'backup'}: ${e.message}\n`);
    if (e.code === 'usage') process.stderr.write(USAGE);
    process.exit(e.code === 'usage' ? 2 : 1);
  }
}
