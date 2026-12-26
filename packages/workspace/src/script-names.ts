/**
 * The ids scripts name as string literals (`ctx.audio.play("door-open")`).
 *
 * Code is the one place the model cannot see a reference, so it is read as
 * text: every quoted string in a published behavior's source container (a
 * visual script's generated source too) and in each script library file.
 * A mention inside quotes in a comment counts too (the safe side).
 *
 * Two rules read it: an asset, prefab or sprite sheet a script names is not
 * deleted, and a script that names an asset or a sheet which is not loadable
 * (no address, no label) is a Problem, since a build ships only what scenes
 * reference, what scripts' asset fields start with and what is loadable.
 */
import { behaviorStartAssets, isLoadable, type BehaviorRecord, type ContentCatalogV4 } from '@thirdlight/project-model';
import type { ContentDocument } from '@thirdlight/commands';

/** One script's text and where it is (for the messages). */
interface ScriptText {
  readonly path: string;
  readonly document: string;
  /** Names the script for a person: `script door` or `library ui (hud.ts)`. */
  readonly label: string;
  /** The resource it belongs to (`behavior:<id>` or `library:<id>`). */
  readonly owner: string;
  readonly digest: string | null;
  readonly text: () => string | null;
}

type Read = (digest: string) => Uint8Array | null;
type ContentLike = ContentDocument | ContentCatalogV4;

function scriptTexts(read: Read, content: ContentLike): ScriptText[] {
  const out: ScriptText[] = [];
  const decoder = new TextDecoder();
  (content.behaviors as readonly { behaviorId: string; source?: { sourceDigest?: string } | null }[]).forEach((b, i) => {
    const digest = b.source?.sourceDigest;
    if (digest === undefined) return;
    out.push({
      path: `/behaviors/${i} (script ${b.behaviorId})`,
      document: 'content',
      label: `script ${b.behaviorId}`,
      owner: `behavior:${b.behaviorId}`,
      digest,
      text: () => {
        const bytes = read(digest);
        return bytes === null ? null : decoder.decode(bytes);
      },
    });
  });
  const libraries = (content as { scriptLibraries?: { libraryId: string; files: { path: string; text: string }[] }[] }).scriptLibraries ?? [];
  libraries.forEach((lib, i) => {
    lib.files.forEach((f, j) => {
      out.push({ path: `/scriptLibraries/${i}/files/${j} (library ${lib.libraryId}, ${f.path})`, document: 'content', label: `library ${lib.libraryId} (${f.path})`, owner: `library:${lib.libraryId}`, digest: null, text: () => f.text });
    });
  });
  return out;
}

/**
 * The quoted strings of a text that could be ids: a quote, then no quote,
 * backslash or white space, then a quote (which may be escaped, as inside a
 * source container's JSON: `\"crate\"`).
 */
const LITERAL_RE = /['"`]([^'"`\\\s]{1,128})(?=\\?['"`])/g;

export function literalsIn(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(LITERAL_RE)) out.add(m[1]!);
  return out;
}

/** One script's quoted strings, read once when they are first asked for (an unreadable source has none). */
export interface ScriptLiterals {
  readonly owner: string;
  readonly label: string;
  readonly literals: () => ReadonlySet<string>;
}

/** Every script of a project with its literals: for a rule that asks about many ids at once. */
export function scriptLiterals(read: Read, content: ContentLike): ScriptLiterals[] {
  return scriptTexts(read, content).map((s) => {
    let known: Set<string> | null = null;
    return { owner: s.owner, label: s.label, literals: () => (known ??= literalsIn(s.text() ?? '')) };
  });
}

/** The scripts whose source names `id` as a string literal (an unreadable source is skipped). */
export function scriptsNaming(read: Read, content: ContentLike, id: string): { path: string; document: string }[] {
  const out: { path: string; document: string }[] = [];
  for (const s of scriptTexts(read, content)) {
    const text = s.text();
    if (text !== null && literalsIn(text).has(id)) out.push({ path: s.path, document: s.document });
  }
  return out;
}

/** An item of the project scripts name: ids are unique across both kinds in what a script loads. */
export interface ScriptNamedItem {
  readonly id: string;
  readonly kind: 'asset' | 'spritesheet';
  readonly loadable: boolean;
  /** Some script has an asset field that starts with it: a build takes it along. */
  readonly inField: boolean;
  /** The scripts that name it. */
  readonly scripts: readonly string[];
}

/**
 * Every asset and sprite sheet some script names, with the scripts that name
 * it (ascending by id). `cache` keeps a source container's literals by
 * digest, so a check after each edit reads only the scripts that changed.
 */
export function scriptNamedItems(read: Read, content: ContentLike, cache?: Map<string, Set<string>>): ScriptNamedItem[] {
  type Record = { address?: string; labels?: readonly string[] };
  const items = new Map<string, { kind: ScriptNamedItem['kind']; loadable: boolean; inField: boolean; scripts: string[] }>();
  const inFields = new Set(behaviorStartAssets(content.behaviors as readonly Pick<BehaviorRecord, 'declaration'>[]));
  const note = (id: string, kind: ScriptNamedItem['kind'], record: Record): void => void items.set(id, { kind, loadable: isLoadable(record), inField: kind === 'asset' && inFields.has(id), scripts: [] });
  for (const s of (content as { spriteSheets?: readonly (Record & { sheetId: string })[] }).spriteSheets ?? []) note(s.sheetId, 'spritesheet', s);
  for (const a of content.assets as readonly (Record & { assetId: string })[]) note(a.assetId, 'asset', a);
  for (const s of scriptTexts(read, content)) {
    let literals = s.digest !== null ? cache?.get(s.digest) : undefined;
    if (literals === undefined) {
      const text = s.text();
      if (text === null) continue;
      literals = literalsIn(text);
      if (s.digest !== null) cache?.set(s.digest, literals);
    }
    for (const id of literals) items.get(id)?.scripts.push(s.label);
  }
  return [...items].filter(([, x]) => x.scripts.length > 0).map(([id, x]) => ({ id, ...x })).sort((a, b) => (a.id < b.id ? -1 : 1));
}
