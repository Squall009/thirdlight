/**
 * What the panels say of the assets Thirdlight Studio made for the project:
 * how each stands, in the words Studio's own Games page uses, in which order
 * they are listed, and what an update changes in size.
 */
import { isOutOfDate, type StudioAsset, type StudioFile, type StudioUpdateReport, type StudioView } from '@thirdlight/protocol';

/** The assets of the project with what Studio says of each (one delivery may be several assets: a kit's model and its pictures). */
export function studioAssetsById(view: StudioView | null): ReadonlyMap<string, StudioAsset> {
  return new Map((view?.items ?? []).flatMap((a) => a.assetIds.map((id) => [id, a] as const)));
}

export const outOfDate = (view: StudioView | null): readonly StudioAsset[] => (view?.items ?? []).filter(isOutOfDate);

/** How an asset stands, in a word or two. */
export function standing(a: StudioAsset): string {
  if (a.state === 'changed') return a.left ? 'Stays as it is' : 'Out of date';
  return { waiting: 'Waiting to be compared', comparing: 'Being made and compared…', same: 'Up to date', once: 'Made once', gone: 'Cannot be made again', failed: 'Could not be made' }[a.state];
}

/** What a person may want to know besides: why, what went wrong, what somebody changed or took away. */
export function studioLines(a: StudioAsset): string[] {
  return [
    ...a.why,
    ...(a.error !== null ? [a.error] : []),
    ...(a.edited.length > 0 ? [`Changed in this project since Studio delivered it: ${a.edited.join(', ')}`] : []),
    ...(a.missing.length > 0 ? [`No longer in this project: ${a.missing.join(', ')}`] : []),
  ];
}

const ORDER: readonly StudioAsset['state'][] = ['changed', 'failed', 'waiting', 'comparing', 'gone', 'same', 'once'];

/** The ones to look at first: what is out of date or could not be made, by name; and the rest, which need nothing. */
export function studioLists(view: StudioView | null): { readonly due: readonly StudioAsset[]; readonly rest: readonly StudioAsset[] } {
  const list = [...(view?.items ?? [])].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.name.localeCompare(b.name, 'en'));
  const due = (a: StudioAsset): boolean => isOutOfDate(a) || a.state === 'failed' || a.state === 'waiting' || a.state === 'comparing';
  return { due: list.filter(due), rest: list.filter((a) => !due(a)) };
}

/** A name as a person reads it. */
export const studioName = (a: Pick<StudioAsset, 'name'>): string => a.name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** What sort of thing it is. */
export const studioSort = (a: Pick<StudioAsset, 'sort' | 'kind'>): string => (a.sort ?? a.kind).replace(/_/g, ' ');

/** A file's size as a person reads it. */
export const fileSize = (bytes: number): string => (bytes >= 2 ** 20 ? `${(bytes / 2 ** 20).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);

/** "2.3 MB, was 2.1 MB": the files an update would write (null: it writes none). */
export function updateSize(a: StudioAsset): string | null {
  const written = a.files.filter((f) => f.after !== null);
  if (written.length === 0) return null;
  const sum = (side: 'before' | 'after'): number => written.reduce((n, f) => n + (f[side]?.bytes ?? 0), 0);
  const [is, was] = [fileSize(sum('after')), fileSize(sum('before'))];
  return is === was || sum('before') === 0 ? is : `${is}, was ${was}`;
}

const MODEL = /\.glb$/i;
const PICTURE = /\.(png|jpe?g|webp)$/i;

/** The project's assets that show an asset's models, each with the digest of the new file of its model (null: it has none). */
export const modelsOf = (a: StudioAsset): { readonly assetId: string; readonly newer: string | null }[] =>
  a.files.filter((f) => MODEL.test(f.name)).flatMap((f) => f.assetIds.map((assetId) => ({ assetId, newer: a.state === 'changed' ? (f.after?.sha256 ?? null) : null })));

/** The file that shows what is new about an asset: its first new model, else its first new picture (null: nothing to be seen). */
export function newLook(a: StudioAsset): { readonly file: StudioFile; readonly digest: string; readonly kind: 'model' | 'picture' } | null {
  const changed = a.files.filter((f) => f.after !== null);
  const file = changed.find((f) => MODEL.test(f.name)) ?? changed.find((f) => PICTURE.test(f.name));
  return file === undefined ? null : { file, digest: file.after!.sha256, kind: MODEL.test(file.name) ? 'model' : 'picture' };
}

/** Which of Studio's workspaces an asset is changed in, and the step it opens at. */
const PLACES: Readonly<Record<string, string>> = { asset: 'assets/shape', character: 'characters/body', sprite: 'sprites/figure' };

/** Studio's page with this asset open; what it cannot open is in its list of the game's assets. */
export function studioPage(url: string, a: Pick<StudioAsset, 'kind' | 'opens'>): string {
  const place = PLACES[a.kind];
  return a.opens !== null && place !== undefined ? `${url}/#/${place}/${encodeURIComponent(a.opens)}` : `${url}/#/games`;
}

/** What became of an update, or (`applied`) of changed settings, in one sentence (null: nothing was updated). */
export function updatedLine(report: StudioUpdateReport, names: ReadonlyMap<string, string>, applied = false): string | null {
  const [first] = report.updated;
  if (first === undefined) return null;
  const what = report.updated.length === 1 ? (names.get(first.path) ?? first.path) : `${report.updated.length} assets`;
  const now = applied ? 'has its new settings' : report.updated.length === 1 ? 'is up to date' : 'are up to date';
  return `${what} ${now}. ${report.undo ? 'One undo takes it back.' : applied ? 'They make the same model as before, so nothing in the project changed.' : 'Nothing in the project itself changed by it.'}`;
}

/** The digest of the file an asset of the project has (undefined: it is none of Studio's). */
export const fileOf = (view: StudioView | null, assetId: string): string | undefined => view?.items.flatMap((a) => a.files).find((f) => f.assetIds.includes(assetId))?.before?.sha256;

/** The files these assets have in the project, as one text to compare by. */
export const filesOf = (view: StudioView | null, paths: readonly string[]): string => (view?.items ?? []).filter((a) => paths.includes(a.path)).map((a) => a.files.map((f) => f.before?.sha256).join()).join(';');

/** What an update leaves to say: what could not be updated, and what a person may have to do. */
export function reportLines(report: StudioUpdateReport, names: ReadonlyMap<string, string>): string[] {
  const name = (path: string): string => names.get(path) ?? path;
  return [...report.refused.map((r) => `${name(r.path)} stays as it was: ${r.why}`), ...report.updated.flatMap((u) => u.notes.map((n) => `${name(u.path)}: ${n}`))];
}

/** What a server says of itself in lower case and without an end, as a sentence. */
export const asSentence = (said: string): string => `${said.charAt(0).toUpperCase()}${said.slice(1)}${/[.!?]$/.test(said) ? '' : '.'}`;

/** How the project stands against Studio, in one sentence. */
export function studioState(view: StudioView, now: number): string {
  const all = view.items.length;
  const { length } = outOfDate(view);
  const since = view.lookedAt === null ? '' : ` What is listed is from ${ago(view.lookedAt, now)}.`;
  if (view.state === 'unavailable') return `${asSentence(view.message ?? 'Studio could not be asked')}${all > 0 ? since : ''} Everything else works without it.`;
  if (view.state !== 'ready') return view.toCompare > 0 ? `Studio is making ${view.toCompare === 1 ? 'one asset' : `${view.toCompare} assets`} again to see what is different. You can go on working.` : 'Looking for what is out of date…';
  if (all === 0) return 'Nothing in this project came from Studio yet.';
  if (length === 0) return all === 1 ? 'The one asset from Studio is up to date.' : `All ${all} assets from Studio are up to date.`;
  return `${length} of ${all} ${all === 1 ? 'asset' : 'assets'} from Studio ${length === 1 ? 'is' : 'are'} out of date.`;
}

/** How long ago something was, in words. */
export function ago(then: number, now: number): string {
  const minutes = Math.round((now - then) / 60_000);
  return minutes < 1 ? 'just now' : minutes < 60 ? `${minutes} min ago` : minutes < 48 * 60 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
}
