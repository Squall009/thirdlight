/**
 * Export listing + download for the editor: the export directories the
 * admin export route wrote for a project, and one of them as a stored
 * (uncompressed) zip so the browser can save the standalone game, written
 * by the backend's one zip writer.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { memoryZipSink, storedPayload, ZipWriter } from './zip-write';

const EXPORT_DIR_RE = /^[a-z0-9][a-z0-9_-]{0,63}@r\d+$/;

export interface ExportEntry {
  dir: string;
  revision: number;
  mtimeMs: number;
  files: number;
}

/** The export directories of one project (newest first). */
export function listExports(exportRoot: string, projectId: string): ExportEntry[] {
  let names: string[];
  try {
    names = readdirSync(exportRoot);
  } catch {
    return [];
  }
  const out: ExportEntry[] = [];
  for (const name of names) {
    if (!EXPORT_DIR_RE.test(name) || !name.startsWith(`${projectId}@r`)) continue;
    const dir = join(exportRoot, name);
    try {
      const st = statSync(dir);
      if (!st.isDirectory()) continue;
      out.push({ dir: name, revision: Number(name.slice(name.lastIndexOf('@r') + 2)), mtimeMs: st.mtimeMs, files: walk(dir).length });
    } catch {
      // vanished or unreadable: skip
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** Is `name` a well-formed export directory name of this project? */
export function isExportDirOf(projectId: string, name: string): boolean {
  return EXPORT_DIR_RE.test(name) && name.startsWith(`${projectId}@r`);
}

function walk(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    const r = rel === '' ? name : `${rel}/${name}`;
    const st = statSync(p);
    if (st.isDirectory()) out.push(...walk(p, r));
    else if (st.isFile()) out.push(r);
  }
  return out;
}

/** A stored zip of every file under `dir` (paths relative to it, forward slashes). */
export function zipDirectory(dir: string): Uint8Array {
  const sink = memoryZipSink();
  const zip = new ZipWriter(sink);
  for (const rel of walk(dir)) zip.add(rel, storedPayload(readFileSync(join(dir, rel))));
  zip.finish();
  return sink.bytes();
}
