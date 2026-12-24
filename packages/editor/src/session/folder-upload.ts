/**
 * Folders in the Assets tab: where uploads land, a folder picked on the
 * computer, and the labels a folder import applies. Pure but for the uploads
 * it runs through its caller's `upload`.
 */
import { ASSET_LABEL_RE, DEFAULT_ASSET_FOLDER } from '@thirdlight/project-model/limits';
import { mapLimited } from '@thirdlight/shared';

/** Where uploaded files go when the user names no folder. */
export const DEFAULT_UPLOAD_FOLDER = DEFAULT_ASSET_FOLDER;

/** One file of a folder the user picked (`relativePath` starts with the folder's own name). */
export interface PickedFile {
  relativePath: string;
  file: File;
}

/**
 * Where each file of a picked folder goes: `<into>/<folder name>/…`, or
 * `<folder name>-2`, … when `into` already has an entry of that name (a
 * folder is never merged into another). Hidden files and folders are left
 * out. Null when nothing is left.
 */
export function planFolderUpload(picked: readonly PickedFile[], into: string, taken: ReadonlySet<string>): { folder: string; files: { path: string; file: File }[] } | null {
  const kept = picked.filter((p) => p.relativePath.split('/').every((seg) => seg !== '' && !seg.startsWith('.')));
  if (kept.length === 0) return null;
  const top = kept[0]!.relativePath.split('/')[0]!;
  let name = top;
  for (let n = 2; taken.has(name.toLowerCase()); n += 1) name = `${top}-${n}`;
  const folder = `${into}/${name}`;
  return { folder, files: kept.map((p) => ({ path: `${folder}/${p.relativePath.split('/').slice(1).join('/')}`, file: p.file })) };
}

/** Files sent at once: a browser opens about six connections to one server, and the editor's own requests need some of them. */
export const UPLOADS_AT_ONCE = 4;

/** A file of a picked folder that was not uploaded, and why. */
export interface UploadFailure {
  path: string;
  message: string;
}

/**
 * Send a picked folder's files, a few at once (each read only when its turn
 * comes). A file the server refuses is reported and the rest still go; when
 * the server cannot be reached the files not sent yet are reported with it.
 */
export async function uploadFiles(
  files: readonly { path: string; file: File }[],
  upload: (path: string, bytes: Uint8Array) => Promise<{ ok: true } | { ok: false; error: { code: string; message: string } }>,
  onSent: (sent: number) => void,
): Promise<UploadFailure[]> {
  let sent = 0;
  let lost: string | null = null;
  const results = await mapLimited(files, UPLOADS_AT_ONCE, async (f): Promise<UploadFailure | null> => {
    if (lost === null) {
      const r = await f.file.arrayBuffer().then((b) => upload(f.path, new Uint8Array(b)), () => ({ ok: false as const, error: { code: 'unreadable', message: 'the browser could not read the file' } }));
      if (r.ok) {
        onSent(++sent);
        return null;
      }
      if (r.error.code !== 'network' && r.error.code !== 'session_unavailable') return { path: f.path, message: r.error.message };
      lost = r.error.message;
    }
    return { path: f.path, message: lost };
  });
  return results.filter((r) => r !== null);
}

/** One line for the files a folder upload left out. */
export function describeUploadFailures(failed: readonly UploadFailure[]): string {
  const named = failed.slice(0, 8).map((f) => `${f.path.split('/').pop()} (${f.message})`);
  return `not uploaded: ${named.join('; ')}${failed.length > 8 ? ` and ${failed.length - 8} more` : ''}`;
}

/** Labels typed as `voice, level-3` (commas or spaces): the valid ones, and the rest to report. */
export function parseLabels(text: string): { labels: string[]; invalid: string[] } {
  const parts = text.split(/[\s,]+/).filter((p) => p.length > 0);
  const labels = [...new Set(parts.filter((p) => ASSET_LABEL_RE.test(p)))];
  return { labels, invalid: parts.filter((p) => !ASSET_LABEL_RE.test(p)) };
}

/** What a folder import did, as the backend reports it next to the command's result. */
export interface FolderImportView {
  folder: string;
  prepared: number;
  skipped: { path: string; assetId: string }[];
  /** Files imported before that changed since: imported again. */
  reimported?: { path: string; assetId: string; version: number }[];
  unsupported: { path: string; reason: string }[];
  rejected: { path: string; code: string; message: string }[];
}

/** One line for the Assets tab. */
export function describeFolderImport(added: number, report: FolderImportView | undefined): string {
  const parts = [`imported ${added} asset${added === 1 ? '' : 's'}`];
  if (report?.reimported !== undefined && report.reimported.length > 0) parts.push(`${report.reimported.length} changed and imported again`);
  if (report !== undefined && report.skipped.length > 0) parts.push(`${report.skipped.length} already imported`);
  const notImported = [...(report?.unsupported ?? []).map((u) => `${u.path.split('/').pop()} (${u.reason})`), ...(report?.rejected ?? []).map((r) => `${r.path.split('/').pop()} (${r.message})`)];
  if (notImported.length > 0) parts.push(`not imported: ${notImported.slice(0, 8).join('; ')}${notImported.length > 8 ? ` and ${notImported.length - 8} more` : ''}`);
  return parts.join(' · ');
}
