/**
 * What a code tab edits: a script's files and properties, or a script
 * library's files, with the published text the edits started from (a
 * library's: the saved one). This browser keeps them until they are published
 * (`kept-drafts.ts`), so another tool or tab may well publish meanwhile: then
 * the files not edited here take the new text, the edited ones stay, and the
 * ones both changed are named, because publishing replaces that change.
 *
 * Pure: no DOM.
 */
import type { PropertyDeclaration } from '@thirdlight/project-model';

import { declarationOf, draftsOf, readPropertyDrafts, type PropertyDraft } from './declaration-draft';
import type { DraftForm } from './kept-drafts';
import { ENTRY_PATH, byPath, libraryFilePatch, readContainer, readFiles, type ScriptContainer, type ScriptFile } from './script-sources';

/** The properties form beside the code, as edited. */
export interface PropertiesDraft {
  readonly displayName: string;
  readonly drafts: readonly PropertyDraft[];
}

interface CodeDraft {
  /** Edited files another publish changed too since the edits started. */
  readonly replaces: readonly string[];
  readonly openPath: string;
}

export interface ScriptDraft extends CodeDraft {
  readonly container: ScriptContainer;
  /** What the edits started from: the published source, or the starting script of one never published. */
  readonly base: ScriptContainer;
  /** The published source's digest (null: never published). */
  readonly baseDigest: string | null;
  /** The properties form's edits (absent: none). */
  readonly properties?: PropertiesDraft;
}

export interface LibraryDraft extends CodeDraft {
  readonly files: readonly ScriptFile[];
  /** The stored files the edits started from. */
  readonly base: readonly ScriptFile[];
}

const textOf = (files: readonly ScriptFile[], path: string): string | undefined => files.find((f) => f.path === path)?.text;

const sameFiles = (a: readonly ScriptFile[], b: readonly ScriptFile[]): boolean => a.length === b.length && a.every((f) => textOf(b, f.path) === f.text);

/** The required modules follow from the files, so they are no edit of their own. */
const sameCode = (a: ScriptContainer, b: ScriptContainer): boolean => sameFiles(a.files, b.files) && a.ownedTransforms.join() === b.ownedTransforms.join();

export const scriptEdited = (d: ScriptDraft): boolean => d.properties !== undefined || !sameCode(d.container, d.base);
export const libraryEdited = (d: LibraryDraft): boolean => !sameFiles(d.files, d.base);

export const scriptDraftOf = (published: ScriptContainer, digest: string | null, openPath: string = ENTRY_PATH): ScriptDraft => ({ container: published, base: published, baseDigest: digest, replaces: [], openPath: stillThere(published.files, openPath) });
export const libraryDraftOf = (stored: readonly ScriptFile[], openPath: string = ENTRY_PATH): LibraryDraft => ({ files: stored, base: stored, replaces: [], openPath: stillThere(stored, openPath) });

const stillThere = (files: readonly ScriptFile[], path: string): string => (files.some((f) => f.path === path) ? path : ENTRY_PATH);

/** The edits made since `base`, laid on what is published `now`. */
function onto(base: readonly ScriptFile[], edited: readonly ScriptFile[], now: readonly ScriptFile[], before: readonly string[]): { files: ScriptFile[]; replaces: string[] } {
  const edits = libraryFilePatch(base, edited);
  const mine = new Set(edits.map((e) => e.path));
  const files = [...now.filter((f) => !mine.has(f.path)), ...edits.flatMap((e) => (e.text === null ? [] : [{ path: e.path, text: e.text }]))];
  const replaces = edits.filter((e) => (textOf(now, e.path) ?? null) !== e.text && (textOf(now, e.path) !== textOf(base, e.path) || before.includes(e.path)));
  return { files: files.sort(byPath), replaces: replaces.map((e) => e.path) };
}

/** Another source was published while this draft has edits. */
export function scriptOnto(d: ScriptDraft, published: ScriptContainer, digest: string): ScriptDraft {
  const { files, replaces } = onto(d.base.files, d.container.files, published.files, d.replaces);
  const moved = d.container.ownedTransforms.join() !== d.base.ownedTransforms.join();
  return {
    ...d,
    container: { ...published, files, requiredModules: [...new Set([...published.requiredModules, ...d.container.requiredModules])].sort(), ownedTransforms: moved ? d.container.ownedTransforms : published.ownedTransforms },
    base: published,
    baseDigest: digest,
    replaces,
    openPath: stillThere(files, d.openPath),
  };
}

/** Other files were stored while this draft has edits. */
export function libraryOnto(d: LibraryDraft, stored: readonly ScriptFile[]): LibraryDraft {
  if (sameFiles(d.base, stored)) return d;
  const { files, replaces } = onto(d.base, d.files, stored, d.replaces);
  return { files, base: stored, replaces, openPath: stillThere(files, d.openPath) };
}

/** `sent` was published from here; `now` may have been edited on meanwhile. */
export function scriptPublished(now: ScriptDraft, sent: ScriptDraft, digest: string): ScriptDraft {
  const { properties, ...code } = now;
  return { ...code, base: sent.container, baseDigest: digest, replaces: [], ...(properties !== undefined && properties !== sent.properties ? { properties } : {}) };
}

/** `sent` was saved from here; `now` may have been edited on meanwhile. */
export const librarySaved = (now: LibraryDraft, sent: LibraryDraft): LibraryDraft => ({ ...now, base: sent.files, replaces: [] });

/** The changes publishing would replace (an edit taken back replaces nothing). */
export function scriptReplaces(d: ScriptDraft): string[] {
  return d.replaces.filter((p) => textOf(d.container.files, p) !== textOf(d.base.files, p));
}
export function libraryReplaces(d: LibraryDraft): string[] {
  return d.replaces.filter((p) => textOf(d.files, p) !== textOf(d.base, p));
}

/** A script as it is published: its name and properties. */
type Published = { readonly behaviorId: string; readonly displayName: string; readonly declaration: PropertyDeclaration };

/** The properties form as edited (undefined: as published). */
export function propertiesEdit(edit: PropertiesDraft, published: Published): PropertiesDraft | undefined {
  return edit.displayName === published.displayName && JSON.stringify(edit.drafts) === JSON.stringify(draftsOf(published.declaration)) ? undefined : edit;
}

/** The name and properties a publish of this draft gives the script, or what is wrong in the form. */
export function propertiesOf(d: ScriptDraft, published: Published): { ok: true; displayName: string; declaration: PropertyDeclaration } | { ok: false; message: string } {
  if (d.properties === undefined) return { ok: true, displayName: published.displayName, declaration: published.declaration };
  const r = declarationOf(d.properties.drafts);
  if (!r.ok) return { ok: false, message: `property ${r.problem.index + 1}: ${r.problem.message}` };
  return { ok: true, displayName: d.properties.displayName.trim() || published.behaviorId, declaration: r.declaration };
}

const isText = (v: unknown): v is string => typeof v === 'string';

function readCode(raw: object): CodeDraft | null {
  const { replaces, openPath } = raw as { replaces?: unknown; openPath?: unknown };
  return Array.isArray(replaces) && replaces.every(isText) && isText(openPath) ? { replaces, openPath } : null;
}

/** How a script's edits are kept. */
export const SCRIPT_FORM: DraftForm<ScriptDraft> = {
  edited: scriptEdited,
  read(raw) {
    const r = (raw ?? {}) as { container?: unknown; base?: unknown; baseDigest?: unknown; properties?: { displayName?: unknown; drafts?: unknown } };
    const code = readCode(r);
    const container = readContainer(r.container);
    const base = readContainer(r.base);
    if (code === null || !container.ok || !base.ok || !(r.baseDigest === null || isText(r.baseDigest))) return null;
    const drafts = readPropertyDrafts(r.properties?.drafts);
    const displayName = r.properties?.displayName;
    return { ...code, container: container.container, base: base.container, baseDigest: r.baseDigest, ...(drafts !== null && isText(displayName) ? { properties: { displayName, drafts } } : {}) };
  },
};

/** How a library's edits are kept. */
export const LIBRARY_FORM: DraftForm<LibraryDraft> = {
  edited: libraryEdited,
  read(raw) {
    const r = (raw ?? {}) as { files?: unknown; base?: unknown };
    const code = readCode(r);
    const files = readFiles(r.files);
    const base = readFiles(r.base);
    return code === null || files === null || base === null ? null : { ...code, files, base };
  },
};
