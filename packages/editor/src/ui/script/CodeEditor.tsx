/**
 * The script editor's code view — CodeMirror 6 (pinned; editor
 * bundle only) with TypeScript syntax highlighting, the behavior API
 * completion, inline diagnostics (squiggles + gutter markers) and Ctrl+S.
 *
 * One `EditorView` per mounted component; each file keeps its own
 * `EditorState` (text, selection, undo history) and its scroll in the tab's
 * `CodeMemory`, so another file, another tab or a play in between does not
 * lose the place or the undo steps.
 *
 * Browser-only (React + DOM).
 */
import { useEffect, useLayoutEffect, useRef, type JSX } from 'react';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab, isolateHistory } from '@codemirror/commands';
import { javascript, typescriptLanguage } from '@codemirror/lang-javascript';
import { bracketMatching, foldGutter, HighlightStyle, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { lintGutter, setDiagnostics, type Diagnostic } from '@codemirror/lint';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { EditorState, type Extension, type StateEffect, type TransactionSpec } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { BEHAVIOR_API_DTS } from '@thirdlight/behavior-build/api-typings';

import { exportedTypeNames, memberCompletion, specMemberCompletion } from '../../session/script-sources';
import { BEHAVIOR_API_TYPES } from './behavior-api.generated';

/** One diagnostic to mark in the open file (1-based line/column; column optional). */
export interface InlineDiagnostic {
  line: number;
  column?: number;
  severity: 'error' | 'warning';
  message: string;
}

/** What a code tab keeps while it is not shown. */
export interface CodeMemory {
  readonly files: Map<string, { readonly state: EditorState; readonly scroll: StateEffect<unknown> | null }>;
  /** The code takes the keyboard when it shows next (a play was started from it). */
  focus: boolean;
  /** Where the code's edits and its save key go: the tab, while it shows. */
  calls: Pick<CodeEditorProps, 'onChange' | 'onSave'>;
}

export const newCodeMemory = (): CodeMemory => ({ files: new Map(), focus: false, calls: { onChange: () => undefined, onSave: () => undefined } });

export interface CodeEditorProps {
  memory: CodeMemory;
  /** The open file's path (a new path swaps in that file's state). */
  path: string;
  text: string;
  readOnly?: boolean;
  diagnostics: readonly InlineDiagnostic[];
  onChange: (path: string, text: string) => void;
  onSave: () => void;
  /** Accessible name of the editing surface. */
  label: string;
}

const TYPE_NAMES = exportedTypeNames(BEHAVIOR_API_DTS);

/** Completion from the generated behavior API typings (`ctx.` chains and type names). */
function behaviorApiCompletion(context: CompletionContext): CompletionResult | null {
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  const members = memberCompletion(before, context.state.doc.toString(), BEHAVIOR_API_TYPES);
  if (members !== null) {
    return {
      from: context.pos - members.prefix.length,
      options: members.members.map((m) => ({
        label: m.name,
        type: m.kind === 'method' ? 'method' : 'property',
        detail: m.optional === true ? `?: ${m.detail}` : m.detail,
        ...(m.doc !== undefined ? { info: m.doc } : {}),
      })),
      validFor: /^[\w$]*$/,
    };
  }
  // A member name directly inside `export default { … }` (step and the callbacks).
  const spec = specMemberCompletion(context.state.doc.sliceString(0, context.pos), BEHAVIOR_API_TYPES);
  if (spec !== null && (spec.prefix.length > 0 || context.explicit)) {
    return {
      from: context.pos - spec.prefix.length,
      options: spec.members.map((m) => ({
        label: m.name,
        type: 'method',
        detail: m.detail,
        ...(m.doc !== undefined ? { info: m.doc } : {}),
      })),
      validFor: /^[\w$]*$/,
    };
  }
  // A type position (`: Beh…`) or the braces of `import type { … }`.
  const typeAt = /(?::\s*|import\s+type\s*\{[^}]*?)([A-Z][\w$]*)?$/.exec(before);
  if (typeAt !== null && (typeAt[1] !== undefined || context.explicit)) {
    const prefix = typeAt[1] ?? '';
    return {
      from: context.pos - prefix.length,
      options: TYPE_NAMES.map((name) => ({ label: name, type: 'type', detail: '@thirdlight/runtime' })),
      validFor: /^[\w$]*$/,
    };
  }
  return null;
}

/** Colours from the editor's theme variables (dark UI). */
const highlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.controlKeyword, tags.moduleKeyword, tags.operatorKeyword, tags.definitionKeyword, tags.modifier], color: '#c39bff' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: '#9ad48a' },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: '#f2b544' },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: '#667082', fontStyle: 'italic' },
  { tag: [tags.typeName, tags.className, tags.namespace], color: '#8ec1ff' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: '#ffe27a' },
  { tag: [tags.propertyName], color: '#e8ebf0' },
  { tag: [tags.definition(tags.variableName)], color: '#e8ebf0' },
  { tag: tags.invalid, color: '#ff5d5d' },
]);

const theme = EditorView.theme(
  {
    '&': { height: '100%', fontSize: '12px', backgroundColor: 'var(--surface-0)', color: 'var(--text)' },
    '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', lineHeight: '1.5' },
    '.cm-content': { caretColor: 'var(--text)' },
    '.cm-gutters': { backgroundColor: 'var(--surface-1)', color: 'var(--text-faint)', borderRight: '1px solid var(--line)' },
    '.cm-activeLine': { backgroundColor: 'rgba(255,255,255,0.03)' },
    '.cm-activeLineGutter': { backgroundColor: 'var(--surface-2)' },
    '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'var(--select-bg)' },
    '.cm-tooltip': { backgroundColor: 'var(--surface-2)', border: '1px solid var(--line-strong)', color: 'var(--text)' },
    '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--select-bg)', color: 'var(--text)' },
  },
  { dark: true },
);

function baseExtensions(onChange: (text: string) => void, onSave: () => void, readOnly: boolean, label: string): Extension[] {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    foldGutter(),
    lintGutter(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    // TypeScript syntax (the lezer TS grammar) + local-scope completion from the language package.
    javascript({ typescript: true }),
    typescriptLanguage.data.of({ autocomplete: behaviorApiCompletion }),
    autocompletion(),
    syntaxHighlighting(highlight),
    theme,
    EditorState.tabSize.of(2),
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    EditorView.contentAttributes.of({ 'aria-label': label }),
    keymap.of([
      { key: 'Mod-s', preventDefault: true, run: () => (onSave(), true) },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) onChange(u.state.doc.toString());
    }),
  ];
}

function toCm(state: EditorState, d: InlineDiagnostic): Diagnostic {
  const lineNo = Math.min(Math.max(1, d.line), state.doc.lines);
  const line = state.doc.line(lineNo);
  let from = d.column !== undefined ? Math.min(line.from + Math.max(0, d.column - 1), line.to) : line.from;
  // Mark the word at the position (or the next character / the whole line).
  let to = from;
  const rest = state.doc.sliceString(from, line.to);
  const word = /^[\w$]+/.exec(rest);
  if (d.column === undefined) to = line.to;
  else if (word !== null) to = from + word[0].length;
  else to = Math.min(from + 1, line.to);
  if (to === from) {
    if (from > line.from) from -= 1;
    else to = Math.min(line.to, from + 1);
  }
  return { from, to, severity: d.severity, message: d.message };
}

/**
 * A text the tab was given (edits taken back, or laid on a version published
 * elsewhere): only the part that differs changes, so the cursor stays where
 * it was, and it is an undo step of its own.
 */
function replacedBy(state: EditorState, text: string): TransactionSpec {
  const was = state.doc.toString();
  const most = Math.min(was.length, text.length);
  let start = 0;
  while (start < most && was[start] === text[start]) start += 1;
  let end = 0;
  while (end < most - start && was[was.length - 1 - end] === text[text.length - 1 - end]) end += 1;
  return { changes: { from: start, to: was.length - end, insert: text.slice(start, text.length - end) }, annotations: isolateHistory.of('full') };
}

export function CodeEditor(p: CodeEditorProps): JSX.Element {
  const host = useRef<HTMLDivElement | null>(null);
  const view = useRef<EditorView | null>(null);
  const current = useRef<string>(p.path);
  const { memory } = p;
  // The states in the memory outlive this component: they call whichever shows the tab now.
  useLayoutEffect(() => {
    memory.calls = { onChange: p.onChange, onSave: p.onSave };
  });

  /** A file as it was left, with the text it has now. */
  const opened = (path: string, text: string): { state: EditorState; scroll: StateEffect<unknown> | null } => {
    const kept = memory.files.get(path);
    if (kept === undefined) return { state: EditorState.create({ doc: text, extensions: baseExtensions((t) => memory.calls.onChange(path, t), () => memory.calls.onSave(), p.readOnly === true, p.label) }), scroll: null };
    if (kept.state.doc.toString() === text) return kept;
    return { state: kept.state.update(replacedBy(kept.state, text)).state, scroll: kept.scroll };
  };
  const leave = (v: EditorView): void => void memory.files.set(current.current, { state: v.state, scroll: v.scrollSnapshot() });

  // Create the view once. A layout effect: its cleanup reads the scroll before the page drops the view.
  useLayoutEffect(() => {
    if (host.current === null) return;
    const first = opened(p.path, p.text);
    current.current = p.path;
    const v = new EditorView({ state: first.state, parent: host.current, ...(first.scroll !== null ? { scrollTo: first.scroll } : {}) });
    view.current = v;
    if (memory.focus) v.focus();
    memory.focus = false;
    return () => {
      leave(v);
      v.destroy();
      view.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the CodeMirror view is made once per mount; path and text updates go through the next effect
  }, []);

  // Another file (or the file's text replaced from outside: a reload).
  useEffect(() => {
    const v = view.current;
    if (v === null) return;
    if (current.current !== p.path) {
      leave(v);
      const next = opened(p.path, p.text);
      current.current = p.path;
      v.setState(next.state);
      if (next.scroll !== null) v.dispatch({ effects: next.scroll });
    } else if (v.state.doc.toString() !== p.text) {
      v.dispatch(replacedBy(v.state, p.text));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- syncs the view on path or text changes only; the rest is read from refs
  }, [p.path, p.text]);

  // Diagnostics for the open file.
  useEffect(() => {
    const v = view.current;
    if (v === null) return;
    v.dispatch(setDiagnostics(v.state, p.diagnostics.map((d) => toCm(v.state, d))));
  }, [p.diagnostics, p.path, p.text]);

  return <div className="tl-script__code" ref={host} data-path={p.path} />;
}

/** Move the cursor of the code view inside `root` to a 1-based line/column and focus it. */
export function revealPosition(root: HTMLElement | null, line: number, column?: number): void {
  const el = root?.querySelector('.cm-editor');
  if (!(el instanceof HTMLElement)) return;
  const v = EditorView.findFromDOM(el);
  if (v === null) return;
  const l = v.state.doc.line(Math.min(Math.max(1, line), v.state.doc.lines));
  const pos = Math.min(l.from + Math.max(0, (column ?? 1) - 1), l.to);
  v.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  v.focus();
}
