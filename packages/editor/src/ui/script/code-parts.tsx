/**
 * The pieces a script's tab and a script library's tab share: the file list,
 * the problems under the code, taking the edits back, and the trust question.
 *
 * Browser-only (React).
 */
import { useEffect, useRef, useState, type JSX } from 'react';

import { BEHAVIOR_TRUST_ACKNOWLEDGE_LABEL, BEHAVIOR_TRUST_NOTICE, type CompileDiagnosticView } from '../../session/behavior-publication';
import { ENTRY_PATH, type ScriptFile } from '../../session/script-sources';
import { ToolButton } from '../chrome/EditorChrome';

/** The read-only typings entry of the file list. */
export const API_TYPINGS_PATH = 'behavior-api.d.ts';

export interface FileListProps {
  /** Whose files ("script", "library"). */
  what: string;
  files: readonly ScriptFile[];
  openPath: string;
  entryTitle: string;
  addTitle: string;
  errorsIn: (path: string) => number;
  onOpen: (path: string) => void;
  /** Add a file, or rename the open one: why it is refused (null: done). */
  onAdd: (name: string) => string | null;
  onRename: (name: string) => string | null;
  /** Delete the open file. */
  onDelete: () => void;
}

export function FileList(p: FileListProps): JSX.Element {
  const { openPath } = p;
  const [form, setForm] = useState<{ mode: 'add' | 'rename'; value: string; error: string | null } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    setConfirmDelete(false);
    setForm(null);
  }, [openPath]);
  const fixed = openPath === API_TYPINGS_PATH || openPath === ENTRY_PATH;
  const submit = (f: NonNullable<typeof form>): void => {
    const error = (f.mode === 'add' ? p.onAdd : p.onRename)(f.value.trim());
    setForm(error === null ? null : { ...f, error });
  };
  return (
    <div className="tl-script__files" aria-label={`${p.what} files`}>
      <div className="tl-script__heading">Files</div>
      <ul className="tl-script__list">
        {p.files.map((f) => (
          <li key={f.path}>
            <button
              className={f.path === openPath ? 'tl-script__file is-open' : 'tl-script__file'}
              data-file={f.path}
              aria-current={f.path === openPath ? 'true' : undefined}
              onClick={() => p.onOpen(f.path)}
              title={f.path === ENTRY_PATH ? p.entryTitle : f.path}
            >
              {f.path}
              {p.errorsIn(f.path) > 0 && <span className="tl-script__badge" title="compile problems">{p.errorsIn(f.path)}</span>}
            </button>
          </li>
        ))}
        <li>
          <button className={openPath === API_TYPINGS_PATH ? 'tl-script__file tl-script__file--api is-open' : 'tl-script__file tl-script__file--api'} data-file={API_TYPINGS_PATH} onClick={() => p.onOpen(API_TYPINGS_PATH)} title="The behavior API typings (generated from the engine; read-only)">
            {API_TYPINGS_PATH}
          </button>
        </li>
      </ul>
      {form !== null ? (
        <form
          className="tl-script__form"
          onSubmit={(e) => {
            e.preventDefault();
            submit(form);
          }}
        >
          <input
            className="tl-prop__input"
            aria-label={form.mode === 'add' ? 'new file name' : 'rename file to'}
            value={form.value}
            autoFocus
            onChange={(e) => setForm({ ...form, value: e.target.value, error: null })}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setForm(null);
            }}
          />
          <button className="tl-btn tl-btn--small" type="submit">
            {form.mode === 'add' ? 'Add' : 'Rename'}
          </button>
          {form.error !== null && <div className="tl-prop__error">{form.error}</div>}
        </form>
      ) : (
        <div className="tl-script__row">
          <button className="tl-btn tl-btn--small" onClick={() => setForm({ mode: 'add', value: 'src/', error: null })} title={p.addTitle}>
            + File
          </button>
          <button className="tl-btn tl-btn--small" disabled={fixed} onClick={() => setForm({ mode: 'rename', value: openPath, error: null })}>
            Rename
          </button>
          {confirmDelete ? (
            <button
              className="tl-btn tl-btn--small tl-btn--danger"
              onClick={() => {
                setConfirmDelete(false);
                p.onDelete();
              }}
            >
              Delete {openPath}?
            </button>
          ) : (
            <button className="tl-btn tl-btn--small" disabled={fixed} onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          )}
        </div>
      )}
    </div>
  );
}

type CheckAnswer =
  | { ok: true; compiled: true; outputByteLength: number; declaredInCode?: boolean }
  | { ok: true; compiled: false; code: string; diagnostics: readonly CompileDiagnosticView[] }
  | { ok: false; error: { code: string; message: string } };

/** What the last compile said, in the toolbar. */
export function CompileStatus({ checking, result }: { checking: boolean; result: CheckAnswer | null }): JSX.Element {
  const [status, text] = checking
    ? ['checking', 'compiling…']
    : result === null
      ? ['idle', '']
      : !result.ok
        ? ['unavailable', `not checked: ${result.error.code}: ${result.error.message}`]
        : result.compiled
          ? ['ok', `compiles (${result.outputByteLength} bytes${result.declaredInCode === true ? ', properties declared in code' : ''})`]
          : ['errors', `${result.diagnostics.length} problem${result.diagnostics.length === 1 ? '' : 's'} (${result.code})`];
  return (
    <span className={`tl-script__status tl-script__status--${status}`} aria-label="compile status" data-status={status}>
      {text}
    </span>
  );
}

/** Where a problem is, as text: `file` when it is in the item shown, else its own file with its library's name. */
function placeOf(d: CompileDiagnosticView, file: string | null): string {
  const shown = file ?? (d.path === undefined || d.library === undefined ? d.path : `@lib/${d.library}/${d.path}`);
  return shown === undefined ? '' : `${shown}${d.line === undefined ? '' : `:${d.line}${d.column === undefined ? '' : `:${d.column}`}`}`;
}

/** The problems a compile listed; a click goes to the place in the code. */
export function ProblemList(p: { what: string; problems: readonly CompileDiagnosticView[]; fileOf: (d: CompileDiagnosticView) => string | null; none: string; onGo: (file: string, line: number, column: number | undefined) => void }): JSX.Element {
  return (
    <div className="tl-script__problems" aria-label={`${p.what} problems`}>
      {p.problems.length === 0 ? (
        <span className="tl-prop__caption">{p.none}</span>
      ) : (
        <ul>
          {p.problems.map((d, i) => {
            const file = p.fileOf(d);
            const where = placeOf(d, file);
            return (
              <li key={`${i}-${d.code}`}>
                <button className="tl-script__problem" data-line={d.line ?? ''} onClick={() => file !== null && p.onGo(file, d.line ?? 1, d.column)}>
                  {where !== '' && <span className="tl-script__where">{where}</span>} {d.message}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/** Takes the edits back (a second press confirms). */
export function DiscardButton({ onDiscard, title }: { onDiscard: () => void; title: string }): JSX.Element {
  const [sure, setSure] = useState(false);
  return (
    <span onBlur={() => setSure(false)}>
      <ToolButton action="delete" label={sure ? 'Discard the edits?' : 'Discard'} title={title} onClick={() => (sure ? onDiscard() : setSure(true))} />
    </span>
  );
}

export interface TrustQuestionProps {
  label: string;
  /** What the digest is of ("source", "library"). */
  what: string;
  digest: string;
  /** What follows ("publish and play"). */
  then: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * The trust notice for a source nobody acknowledged yet, with its button. It
 * takes the keyboard, so the question that a key brought up is answered with
 * the next one: Enter confirms, Esc does not. A key still held down from the
 * press before answers nothing. Once it is gone the keyboard is back where it
 * was, unless something else took it.
 */
export function TrustQuestion(p: TrustQuestionProps): JSX.Element {
  const confirm = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const before = document.activeElement;
    confirm.current?.focus();
    return () => {
      if (document.activeElement === document.body && before instanceof HTMLElement) before.focus();
    };
  }, []);
  return (
    <div
      className="tl-script__trust"
      role="group"
      aria-label={p.label}
      onKeyDown={(e) => {
        if (e.repeat) e.preventDefault();
        if (e.key !== 'Escape') return;
        e.preventDefault();
        p.onCancel();
      }}
    >
      {BEHAVIOR_TRUST_NOTICE.map((line) => (
        <p key={line.slice(0, 24)} className="tl-behaviors__notice-line">
          {line}
        </p>
      ))}
      <div className="tl-prop__caption" title={p.digest}>
        {p.what} digest {p.digest.slice(0, 16)}…
      </div>
      <div className="tl-script__row">
        <button ref={confirm} className="tl-btn tl-btn--small" onClick={p.onConfirm}>
          {BEHAVIOR_TRUST_ACKNOWLEDGE_LABEL}: {p.then}
        </button>
        <button className="tl-btn tl-btn--small" onClick={p.onCancel}>
          Not now
        </button>
      </div>
    </div>
  );
}
