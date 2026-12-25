/**
 * The "Library: <name>" tab of the editor window — the code editor for a shared
 * script library (TypeScript and JSON modules every script imports as
 * `@lib/<libraryId>`).
 *
 * - The library's files as a file list (add, rename, delete; the entry
 *   `src/index.ts` — what an import names — stays), plus the behavior API
 *   typings (read-only).
 * - Edits are a draft this browser keeps until they are saved or discarded.
 *   A short idle pause and Ctrl+S compile the draft on its own with the
 *   backend compiler (nothing is written); diagnostics are marked in the code
 *   and listed.
 * - Save sends one `setScriptLibrary` command with only the changed files;
 *   the backend recompiles every published script that imports the library
 *   in the same command (one undo step). Changes larger than one
 *   request are staged in several patches (a large file in pieces) and
 *   committed once (`commitScriptLibraryStage`: one revision, one undo, each
 *   dependent compiled once); the Libraries panel's "Save all" commits every
 *   library with unsaved edits the same way. A new library digest those scripts
 *   will link asks for the trust acknowledgment first; a script that no
 *   longer compiles refuses the save and says which one and why. Play's
 *   button and keys save the edits first while the tab is in front.
 *
 * Display + intent: every write is an ordinary command issued by the app.
 * Browser-only (React).
 */
import { SCRIPT_LIBRARY_LIMITS } from '@thirdlight/project-model/limits';
import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { BEHAVIOR_API_DTS } from '@thirdlight/behavior-build/api-typings';
import type { ScriptLibrary } from '@thirdlight/project-model';

import type { CompileDiagnosticView } from '../../session/behavior-publication';
import type { KeptDrafts } from '../../session/kept-drafts';
import { libraryDraftOf, libraryEdited, libraryOnto, libraryReplaces, librarySaved, type LibraryDraft } from '../../session/script-drafts';
import { ENTRY_PATH, byPath, libraryFilePatch, pathProblem, type ScriptContainer, type ScriptFile } from '../../session/script-sources';
import type { SourceFocus } from '../../session/source-location';
import { EditorToolbar, ToolButton, ToolbarSpacer } from '../chrome/EditorChrome';
import { CodeEditor, revealPosition, type CodeMemory, type InlineDiagnostic } from './CodeEditor';
import { API_TYPINGS_PATH, CompileStatus, DiscardButton, FileList, ProblemList, TrustQuestion } from './code-parts';
import { LibrariesSaveAll, type LibrariesSaveAllProps } from './LibrariesSaveAll';
import { thenText, useIdleCheck, usePublishing, type PlayFromItem } from './publishing';
import { useSourceFocus } from './ScriptDocument';

export type LibraryCheckResult =
  | { ok: true; compiled: true; sourceDigest: string; imports: string[]; outputByteLength: number; dependents: string[] }
  | { ok: true; compiled: false; code: string; reason: string; diagnostics: CompileDiagnosticView[]; dependents: string[] }
  | { ok: false; error: { code: string; message: string } };

export type LibrarySaveOutcome =
  /** `patches` when the save was staged (several patches, one commit). */
  | { kind: 'saved'; revision: number; recompiled: string[]; patches?: number }
  | { kind: 'needs-ack'; digest: string }
  | { kind: 'failed'; message: string; diagnostics?: CompileDiagnosticView[] };

export interface LibraryDocumentProps {
  libraryId: string;
  library: ScriptLibrary | null;
  drafts: KeptDrafts<LibraryDraft>;
  /** What the code view keeps while its tab is not shown, by tab. */
  memoryOf: (tab: string) => CodeMemory;
  activePlay: { snapshotId: string; revision: number } | null;
  check: (libraryId: string, files: readonly ScriptFile[]) => Promise<LibraryCheckResult>;
  save: (libraryId: string, files: { path: string; text: string | null }[], acknowledge: boolean) => Promise<LibrarySaveOutcome>;
  /** Goes up when an item becomes edited or is no longer ("Save all" saves the drafts from outside this tab). */
  draftsVersion: number;
  play: PlayFromItem;
  /** A position to show (the Console's source locations; for this library when its id matches). */
  focus?: SourceFocus | null;
  /** Saving every library with unsaved edits at once (shown above the editor). */
  saveAll: LibrariesSaveAllProps;
}

/** The file-name rules of a script container, applied to a library's file list. */
const asContainer = (files: readonly ScriptFile[]): ScriptContainer => ({ graphVersion: 1, entryPath: ENTRY_PATH, requiredModules: [], ownedTransforms: [], files: [...files] });

export function LibraryDocument(p: LibraryDocumentProps): JSX.Element {
  const { libraryId, library, drafts } = p;
  const [draft, setDraftState] = useState<LibraryDraft | null>(() => drafts.get(libraryId) ?? null);
  const codeRef = useRef<HTMLDivElement | null>(null);
  const memory = p.memoryOf(`library:${libraryId}`);

  const setDraft = useCallback(
    (next: LibraryDraft) => {
      drafts.set(libraryId, next);
      setDraftState(next);
    },
    [drafts, libraryId],
  );
  /** The draft as it stands (an edit can be newer than this render, or saved from outside). */
  const now = (): LibraryDraft | null => drafts.get(libraryId) ?? draft;

  // Start from the stored files, and follow a newer stored version: with edits, they are laid on it.
  const files = library?.files;
  useEffect(() => {
    if (files === undefined) return;
    const existing = drafts.get(libraryId);
    setDraft(existing !== undefined && libraryEdited(existing) ? libraryOnto(existing, files) : libraryDraftOf(files, existing?.openPath));
  }, [libraryId, files, p.draftsVersion, drafts, setDraft]);

  const text = draft === null ? null : JSON.stringify(draft.files);
  const check = useIdleCheck<LibraryCheckResult>(text, () => p.check(libraryId, now()?.files ?? []));
  const saving = usePublishing<LibrarySaveOutcome>(
    text,
    p.play,
    () => {
      const d = now();
      return d !== null && libraryEdited(d);
    },
    async (acknowledge) => {
      const sent = now();
      if (sent === null || library === null) return { kind: 'failed', message: 'the library is still loading' };
      const r = await p.save(libraryId, libraryFilePatch(library.files, sent.files), acknowledge);
      if (r.kind === 'saved') setDraft(librarySaved(now() ?? sent, sent));
      return r;
    },
    () => (memory.focus = true),
  );
  // The question "Save all" asks is about these files too.
  const { onClear } = p.saveAll;
  useEffect(() => onClear(), [text, onClear]);

  // A Console location opens its file and puts the cursor on the line.
  useSourceFocus(libraryId, p.focus ?? null, draft === null ? null : { openPath: draft.openPath, has: (path) => draft.files.some((f) => f.path === path), open: (path) => setDraft({ ...draft, openPath: path }) }, codeRef);

  if (library === null) return <p className="tl-hint">This script library no longer exists (deleted or undone). Close the tab.</p>;
  if (draft === null) return <div className="tl-script tl-script--loading" aria-label="library editor" data-library={libraryId}><p className="tl-hint">Loading…</p></div>;

  const openPath = draft.openPath;
  const isApi = openPath === API_TYPINGS_PATH;
  const outcome = saving.state?.outcome;
  const then = saving.state?.then ?? null;
  const refused = check.result !== null && check.result.ok && !check.result.compiled ? check.result : null;
  const problems = refused?.diagnostics ?? (outcome?.kind === 'failed' && 'diagnostics' in outcome ? (outcome.diagnostics ?? []) : []);
  /** A diagnostic's file in this library (null: another library's, or none). */
  const fileOf = (d: CompileDiagnosticView): string | null => (d.library === libraryId && d.path !== undefined ? d.path : null);
  const inline: InlineDiagnostic[] = isApi
    ? []
    : problems.filter((d) => fileOf(d) === openPath).map((d) => ({ line: d.line ?? 1, ...(d.column !== undefined ? { column: d.column } : {}), severity: 'error' as const, message: d.message }));
  const dependents = check.result?.ok === true ? check.result.dependents : [];
  const edited = libraryEdited(draft);
  const replaces = libraryReplaces(draft);

  const edit = (next: readonly ScriptFile[], openAt: string): void => setDraft({ ...(now() ?? draft), files: [...next].sort(byPath), openPath: openAt });
  const open = (path: string): void => setDraft({ ...draft, openPath: path });
  const add = (name: string): string | null => {
    if (draft.files.length >= SCRIPT_LIBRARY_LIMITS.files) return `a library has at most ${SCRIPT_LIBRARY_LIMITS.files} files`;
    const problem = pathProblem(name, asContainer(draft.files));
    if (problem === null) edit([...draft.files, { path: name, text: name.endsWith('.json') ? '{}\n' : 'export {};\n' }], name);
    return problem;
  };
  const rename = (name: string): string | null => {
    const problem = pathProblem(name, asContainer(draft.files), openPath);
    if (problem === null) edit(draft.files.map((f) => (f.path === openPath ? { path: name, text: f.text } : f)), name);
    return problem;
  };

  return (
    <div className="tl-script" aria-label="library editor" data-library={libraryId}>
      <FileList
        what="library"
        files={draft.files}
        openPath={openPath}
        entryTitle={`The entry file: what import … from '@lib/${libraryId}' names`}
        addTitle="Add a .ts module or a .json data file (import it with a relative path, e.g. './table.json')"
        errorsIn={(path) => problems.filter((d) => fileOf(d) === path).length}
        onOpen={open}
        onAdd={add}
        onRename={rename}
        onDelete={() => edit(draft.files.filter((f) => f.path !== openPath), ENTRY_PATH)}
      />

      <div className="tl-script__main">
        <LibrariesSaveAll {...p.saveAll} />
        <EditorToolbar label="library toolbar" className="tl-script__bar">
          <span className="tl-script__path">
            @lib/{libraryId} · {openPath}
          </span>
          <CompileStatus checking={check.checking} result={check.result} />
          <ToolbarSpacer />
          <span className="tl-prop__caption" title={edited ? 'This browser keeps them until they are saved or discarded' : undefined}>
            {edited ? 'unsaved edits' : 'saved'}
          </span>
          {edited && (
            <DiscardButton
              title="Take the edits back to the saved library"
              onDiscard={() => setDraft(libraryDraftOf(draft.base, openPath))}
            />
          )}
          <ToolButton action="compile" label="Compile" title="Compile now (Ctrl+S); it also compiles after a short pause" onClick={check.again} />
          <ToolButton action="save" label="Save" disabled={outcome?.kind === 'working' || !edited} title="Save the library (one undo step); the scripts that import it are recompiled with it" onClick={() => saving.run(false, null)} />
          <ToolButton action="play" label={edited ? 'Save and play' : 'Play'} primary disabled={outcome?.kind === 'working'} title="Save the edits, then play (Ctrl+Enter); Ctrl+Shift+Enter plays from where the Scene view looks" onClick={() => p.play.front.current?.('play')} />
        </EditorToolbar>
        {replaces.length > 0 && <div className="tl-hint">{replaces.join(', ')} changed since these edits started; saving replaces that change.</div>}
        <div className="tl-script__editor" ref={codeRef}>
          <CodeEditor
            memory={memory}
            path={openPath}
            text={isApi ? BEHAVIOR_API_DTS : (draft.files.find((f) => f.path === openPath)?.text ?? '')}
            readOnly={isApi}
            diagnostics={inline}
            label={`code ${openPath}`}
            onChange={(path, t) => {
              const d = now() ?? draft;
              if (path === API_TYPINGS_PATH || d.files.find((f) => f.path === path)?.text === t) return;
              edit(d.files.map((f) => (f.path === path ? { path, text: t } : f)), d.openPath);
            }}
            onSave={check.again}
          />
        </div>
        <ProblemList
          what="library"
          problems={problems}
          fileOf={fileOf}
          none={check.result?.ok === true ? 'No problems.' : ''}
          onGo={(file, line, column) => {
            if (file !== openPath && draft.files.some((f) => f.path === file)) open(file);
            window.setTimeout(() => revealPosition(codeRef.current, line, column), 0);
          }}
        />
      </div>

      <div className="tl-script__side">
        <div className="tl-prop__caption" aria-label="library import">
          Import it in any script: <code>{`import { … } from '@lib/${libraryId}';`}</code>
        </div>
        <div className="tl-prop__caption" aria-label="library dependents">
          {dependents.length === 0 ? 'No published script imports it yet.' : `Imported by: ${dependents.join(', ')} (recompiled when you save).`}
        </div>
        {outcome?.kind === 'needs-ack' && <TrustQuestion label="trust acknowledgment" what="library" digest={outcome.digest} then={thenText('save', then)} onConfirm={() => saving.run(true, then)} onCancel={saving.clear} />}
        {outcome?.kind === 'saved' && (
          <div className="tl-script__published" aria-label="save result">
            Saved (r{outcome.revision}){outcome.patches !== undefined ? ` in ${outcome.patches} patches, one commit` : ''}.{outcome.recompiled.length > 0 ? ` Recompiled ${outcome.recompiled.join(', ')}${outcome.patches !== undefined ? ' (each once)' : ''}.` : ''} {p.activePlay !== null ? 'Ctrl+Enter restarts Play with it.' : ''}
          </div>
        )}
        {outcome?.kind === 'failed' && (
          <div className="tl-prop__error" aria-label="save result">
            {outcome.message}
          </div>
        )}
      </div>
    </div>
  );
}
