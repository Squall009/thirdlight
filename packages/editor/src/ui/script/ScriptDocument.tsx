/**
 * The "Script: <behavior>" tab of the editor window — a code editor for a
 * behavior's source.
 *
 * - The source-graph container's files as a file list (add, rename, delete;
 *   the entry `src/index.ts` stays), plus the generated behavior API typings
 *   (`behavior-api.d.ts`, read-only).
 * - The published source loads from the backend; edits (the properties form's
 *   too) are a draft this browser keeps until they are published or
 *   discarded.
 * - Ctrl+S and a short idle pause compile the draft with the backend compiler
 *   (the source route's `check` mode — nothing is written); its diagnostics
 *   are marked in the code and listed below it (click → the position).
 * - Publish stages the container, asks for the trust acknowledgment of that
 *   exact digest when it is new, and publishes through the ordinary source
 *   route (one `publishBehavior` command, one undo step). Play's button and
 *   keys publish the edits first while the tab is in front.
 * - The declaration editor and the owned transforms dock beside the code.
 *
 * Display + intent: every write is an ordinary command issued by the app.
 * Browser-only (React).
 */
import { useCallback, useEffect, useRef, useState, type JSX } from 'react';
import { BEHAVIOR_API_DTS } from '@thirdlight/behavior-build/api-typings';
import { TYPE_ERROR_CODE } from '@thirdlight/behavior-build/type-error';
import type { PropertyDeclaration } from '@thirdlight/project-model';

import type { CompileDiagnosticView } from '../../session/behavior-publication';
import type { KeptDrafts } from '../../session/kept-drafts';
import type { BehaviorDeclarationView } from '../../session/prefab-projection';
import { propertiesEdit, propertiesOf, scriptDraftOf, scriptEdited, scriptOnto, scriptPublished, scriptReplaces, type ScriptDraft } from '../../session/script-drafts';
import type { ScriptPublishOutcome } from '../../session/script-publish';
import { API_MODULE, ENTRY_PATH, addFile, containerBytes, containerText, deleteFile, newScript, ownedTransformsOf, parseContainer, renameFile, setFileText, type ScriptContainer } from '../../session/script-sources';
import type { SourceFocus } from '../../session/source-location';
import { EditorToolbar, ToolButton, ToolbarSpacer } from '../chrome/EditorChrome';
import { DeclarationEditor, type DeclarationSave } from '../DeclarationEditor';
import { CodeEditor, revealPosition, type CodeMemory, type InlineDiagnostic } from './CodeEditor';
import { API_TYPINGS_PATH, CompileStatus, DiscardButton, FileList, ProblemList, TrustQuestion } from './code-parts';
import { thenText, useIdleCheck, usePublishing, type PlayFromItem } from './publishing';

export type ScriptCheckResult =
  | { ok: true; compiled: true; declaredInCode: boolean; declaration: PropertyDeclaration; outputByteLength: number }
  | { ok: true; compiled: false; code: string; reason: string; diagnostics: CompileDiagnosticView[] }
  | { ok: false; error: { code: string; message: string } };

/** The name and properties a publish gives the script beside its code. */
export interface ScriptProperties {
  displayName: string;
  declaration: PropertyDeclaration;
}

export interface ScriptDocumentProps {
  behaviorId: string;
  behavior: BehaviorDeclarationView | null;
  drafts: KeptDrafts<ScriptDraft>;
  /** What the code view keeps while its tab is not shown, by tab. */
  memoryOf: (tab: string) => CodeMemory;
  declarationError: { code: string; message: string } | null;
  activePlay: { snapshotId: string; revision: number } | null;
  onSaveDeclaration: (save: DeclarationSave) => Promise<boolean>;
  loadSource: (behaviorId: string) => Promise<{ ok: true; source: string | null; sourceDigest: string | null } | { ok: false; error: { code: string; message: string } }>;
  check: (behaviorId: string, bytes: Uint8Array, declaration: PropertyDeclaration | null) => Promise<ScriptCheckResult>;
  publish: (behaviorId: string, bytes: Uint8Array, acknowledge: boolean, properties: ScriptProperties) => Promise<ScriptPublishOutcome>;
  play: PlayFromItem;
  /** A position to show (the Console's source locations; for this script when its id matches). */
  focus?: SourceFocus | null;
}

/**
 * Show a requested source position (the Console's locations):
 * once the document's files are loaded, open the file and put the cursor on
 * the line. Each request (nonce) is shown once.
 */
export function useSourceFocus(
  id: string,
  focus: SourceFocus | null,
  files: { openPath: string; has: (path: string) => boolean; open: (path: string) => void } | null,
  codeRef: { current: HTMLDivElement | null },
): void {
  const seen = useRef(0);
  const pending = useRef<SourceFocus | null>(null);
  useEffect(() => {
    if (focus !== null && focus.id === id && focus.nonce !== seen.current) {
      seen.current = focus.nonce;
      pending.current = focus;
    }
    const f = pending.current;
    if (f === null || files === null) return;
    if (files.openPath !== f.path && files.has(f.path)) {
      files.open(f.path);
      return;
    }
    pending.current = null;
    window.setTimeout(() => revealPosition(codeRef.current, f.line, f.column), 0);
  });
}

/** `@thirdlight/runtime` in requiredModules whenever a file imports its types (the compiler requires it). */
function withRequiredModules(c: ScriptContainer): ScriptContainer {
  const uses = c.files.some((f) => f.text.includes(`'${API_MODULE}'`) || f.text.includes(`"${API_MODULE}"`));
  if (!uses || c.requiredModules.includes(API_MODULE)) return c;
  return { ...c, requiredModules: [...c.requiredModules, API_MODULE].sort() };
}

function fileOfDiagnostic(d: CompileDiagnosticView): string | null {
  // A diagnostic in an imported script library is not about this script's files.
  if (d.library !== undefined) return null;
  if (d.path !== undefined) return d.path;
  return d.line !== undefined ? ENTRY_PATH : null;
}

export function ScriptDocument(p: ScriptDocumentProps): JSX.Element {
  const { behaviorId, behavior, drafts } = p;
  const [draft, setDraftState] = useState<ScriptDraft | null>(() => drafts.get(behaviorId) ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** Goes up when the edits are taken back: the form beside the code starts again. */
  const [taken, setTaken] = useState(0);
  const codeRef = useRef<HTMLDivElement | null>(null);
  const memory = p.memoryOf(`script:${behaviorId}`);
  const publishedDigest = behavior?.source?.sourceDigest ?? null;

  const setDraft = useCallback(
    (next: ScriptDraft) => {
      drafts.set(behaviorId, next);
      setDraftState(next);
    },
    [drafts, behaviorId],
  );
  /** The draft as it stands (an edit can be newer than this render). */
  const now = (): ScriptDraft | null => drafts.get(behaviorId) ?? draft;

  // Load the published source (or start a new one), and follow a new
  // publication: with edits, they are laid on the new source.
  useEffect(() => {
    const existing = drafts.get(behaviorId);
    if (behavior === null || existing?.baseDigest === publishedDigest) return;
    if (publishedDigest === null) {
      const fresh = scriptDraftOf(newScript(behavior.declaration.properties.length > 0), null);
      setDraft(existing !== undefined && scriptEdited(existing) ? { ...existing, base: fresh.base, baseDigest: null } : fresh);
      return;
    }
    let live = true;
    void p.loadSource(behaviorId).then((r) => {
      if (!live) return;
      if (!r.ok) return setLoadError(`${r.error.code}: ${r.error.message}`);
      if (r.source === null) return;
      const parsed = parseContainer(r.source);
      if (!parsed.ok) return setLoadError(parsed.message);
      setLoadError(null);
      const digest = r.sourceDigest ?? publishedDigest;
      const d = drafts.get(behaviorId);
      if (d?.baseDigest === digest) return; // published from here while it loaded
      setDraft(d !== undefined && scriptEdited(d) ? scriptOnto(d, parsed.container, digest) : scriptDraftOf(parsed.container, digest, d?.openPath));
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reloads when the script or its published digest changes, not on every draft edit
  }, [behaviorId, publishedDigest, behavior === null]);

  const text = draft === null ? null : containerText(draft.container);
  const check = useIdleCheck<ScriptCheckResult>(text, async () => {
    const d = now();
    if (d === null || behavior === null) return { ok: false, error: { code: 'not_ready', message: 'the script is still loading' } };
    const properties = propertiesOf(d, behavior);
    return p.check(behaviorId, containerBytes(d.container), properties.ok ? properties.declaration : behavior.declaration);
  });
  const publishing = usePublishing<ScriptPublishOutcome>(
    text,
    p.play,
    () => {
      const d = now();
      return d !== null && (d.baseDigest === null || scriptEdited(d));
    },
    async (acknowledge) => {
      const sent = now();
      if (sent === null || behavior === null) return { kind: 'failed', message: 'the script is still loading' };
      const properties = propertiesOf(sent, behavior);
      if (!properties.ok) return { kind: 'failed', message: properties.message };
      // Its answer says whether there is anything to trust: a source that does not compile is not published either.
      check.now();
      const r = await p.publish(behaviorId, containerBytes(sent.container), acknowledge, properties);
      if (r.kind === 'published') setDraft(scriptPublished(now() ?? sent, sent, r.digest));
      return r;
    },
    () => (memory.focus = true),
  );

  // A Console location opens its file and puts the cursor on the line.
  useSourceFocus(behaviorId, p.focus ?? null, draft === null ? null : { openPath: draft.openPath, has: (path) => draft.container.files.some((f) => f.path === path), open: (path) => setDraft({ ...draft, openPath: path }) }, codeRef);

  if (behavior === null) {
    return <p className="tl-hint">This behavior no longer exists (deleted or undone). Close the tab.</p>;
  }
  if (draft === null) {
    return (
      <div className="tl-script tl-script--loading" aria-label="script editor" data-behavior={behaviorId}>
        <p className="tl-hint">{loadError ?? 'Loading the source…'}</p>
      </div>
    );
  }

  const openPath = draft.openPath;
  const isApi = openPath === API_TYPINGS_PATH;
  const refused = check.result !== null && check.result.ok && !check.result.compiled ? check.result : null;
  const problems = refused?.diagnostics ?? [];
  const inline: InlineDiagnostic[] = isApi
    ? []
    : problems
        .filter((d) => fileOfDiagnostic(d) === openPath)
        .map((d) => ({ line: d.line ?? 1, ...(d.column !== undefined ? { column: d.column } : {}), severity: 'error' as const, message: d.message }));
  const edited = scriptEdited(draft);
  const replaces = scriptReplaces(draft);
  const outcome = publishing.state?.outcome;
  const then = publishing.state?.then ?? null;

  const edit = (container: ScriptContainer, openAt: string): void => setDraft({ ...(now() ?? draft), container: withRequiredModules(container), openPath: openAt });
  const editProperties = (properties: ScriptDraft['properties'] | undefined): void => {
    const { properties: _, ...code } = now() ?? draft;
    setDraft(properties === undefined ? code : { ...code, properties });
    publishing.clear();
  };
  const changeFiles = (r: ReturnType<typeof addFile>, openAt: string): string | null => {
    if (!r.ok) return r.message;
    edit(r.container, openAt);
    return null;
  };
  const open = (path: string): void => setDraft({ ...draft, openPath: path });

  return (
    <div className="tl-script" aria-label="script editor" data-behavior={behaviorId}>
      <FileList
        what="script"
        files={draft.container.files}
        openPath={openPath}
        entryTitle="The entry file (its default export is the behavior)"
        addTitle="Add a file (import it with a relative path, e.g. './util')"
        errorsIn={(path) => problems.filter((d) => fileOfDiagnostic(d) === path).length}
        onOpen={open}
        onAdd={(name) => changeFiles(addFile(draft.container, name), name)}
        onRename={(name) => changeFiles(renameFile(draft.container, openPath, name), name)}
        onDelete={() => void changeFiles(deleteFile(draft.container, openPath), ENTRY_PATH)}
      />

      <div className="tl-script__main">
        <EditorToolbar label="script toolbar" className="tl-script__bar">
          <span className="tl-script__path">{openPath}</span>
          <CompileStatus checking={check.checking} result={check.result} />
          <ToolbarSpacer />
          <span className="tl-prop__caption" title={edited ? 'This browser keeps them until they are published or discarded' : undefined}>
            {edited ? 'unpublished edits' : draft.baseDigest !== null ? 'published' : 'not published yet'}
          </span>
          {edited && (
            <DiscardButton
              title={draft.baseDigest !== null ? 'Take the edits back to the published script' : 'Start the script again'}
              onDiscard={() => {
                setDraft(scriptDraftOf(draft.base, draft.baseDigest, openPath));
                setTaken(taken + 1);
                publishing.clear();
              }}
            />
          )}
          <ToolButton action="compile" label="Compile" title="Compile now (Ctrl+S); it also compiles after a short pause" onClick={check.again} />
          <ToolButton action="publish" label="Publish" disabled={outcome?.kind === 'working'} title="Compile and publish this source (one undo step); Play then runs it" onClick={() => publishing.run(false, null)} />
          <ToolButton action="play" label={edited || draft.baseDigest === null ? 'Publish and play' : 'Play'} primary disabled={outcome?.kind === 'working'} title="Publish the edits, then play (Ctrl+Enter); Ctrl+Shift+Enter plays from where the Scene view looks" onClick={() => p.play.front.current?.('play')} />
        </EditorToolbar>
        {replaces.length > 0 && <div className="tl-hint">{replaces.join(', ')} changed since these edits started; publishing replaces that change.</div>}
        <div className="tl-script__editor" ref={codeRef}>
          <CodeEditor
            memory={memory}
            path={openPath}
            text={isApi ? BEHAVIOR_API_DTS : (draft.container.files.find((f) => f.path === openPath)?.text ?? '')}
            readOnly={isApi}
            diagnostics={inline}
            label={`code ${openPath}`}
            onChange={(path, t) => {
              const d = now() ?? draft;
              if (path === API_TYPINGS_PATH || d.container.files.find((f) => f.path === path)?.text === t) return;
              edit(setFileText(d.container, path, t), d.openPath);
            }}
            onSave={check.again}
          />
        </div>
        <ProblemList
          what="script"
          problems={problems}
          fileOf={fileOfDiagnostic}
          none={check.result?.ok === true ? 'No problems.' : ''}
          onGo={(file, line, column) => {
            if (file !== openPath && draft.container.files.some((f) => f.path === file)) open(file);
            window.setTimeout(() => revealPosition(codeRef.current, line, column), 0);
          }}
        />
      </div>

      <div className="tl-script__side">
        {outcome?.kind === 'needs-ack' &&
          (refused !== null && refused.code !== TYPE_ERROR_CODE ? (
            <div className="tl-prop__error" aria-label="publish result">
              Not published: the source does not compile yet. The problems are under the code.
            </div>
          ) : (
            <TrustQuestion label="trust acknowledgment" what="source" digest={outcome.digest} then={thenText('publish', then)} onConfirm={() => publishing.run(true, then)} onCancel={publishing.clear} />
          ))}
        {outcome?.kind === 'published' && (
          <div className="tl-script__published" aria-label="publish result">
            Published (r{outcome.revision}). {p.activePlay !== null ? 'Ctrl+Enter restarts Play with it.' : 'Ctrl+Enter plays it.'}
          </div>
        )}
        {outcome?.kind === 'failed' && (
          <div className="tl-prop__error" aria-label="publish result">
            {outcome.message}
          </div>
        )}
        <OwnedTransforms key={draft.container.ownedTransforms.join()} owned={draft.container.ownedTransforms} onChange={(ownedTransforms) => edit({ ...(now() ?? draft).container, ownedTransforms }, openPath)} />
        {/* Keyed by the revision so a publication re-seeds the form (its edits stay). */}
        <DeclarationEditor
          key={`${behavior.behaviorId}@${behavior.publishedRevision}:${taken}`}
          behavior={behavior}
          error={p.declarationError}
          kept={draft.properties}
          onEdited={(form) => editProperties(propertiesEdit(form, behavior))}
          onSave={async (save) => {
            const ok = await p.onSaveDeclaration(save);
            if (ok) editProperties(undefined);
            return ok;
          }}
        />
      </div>
    </div>
  );
}

/** The objects the script may move, as a list to type. */
function OwnedTransforms({ owned, onChange }: { owned: readonly string[]; onChange: (list: string[]) => void }): JSX.Element {
  const [text, setText] = useState(owned.join(', '));
  return (
    <label className="tl-script__owned">
      <span className="tl-decl__name">Moves (owned transforms)</span>
      <input
        className="tl-prop__input"
        aria-label="owned transforms"
        value={text}
        placeholder="@self, or object ids"
        title="Objects this script may move (emit transform/pose intents for): @self = the object carrying it"
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const list = ownedTransformsOf(text);
          if (list.join() !== owned.join()) onChange(list);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) e.currentTarget.blur();
        }}
      />
    </label>
  );
}
