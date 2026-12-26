/**
 * Deleting what is chosen in the project window: one command and one undo
 * however many files go. One item goes at once, as with its Inspector's
 * delete; a model that took along what its import made for it says so.
 * Several, or a folder, are asked about first (how many items the
 * folders hold is read from the index). What something outside the selection
 * still uses stays (the backend decides), and is listed afterwards with what
 * uses it.
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';

import type { DeleteResourcesChange } from '@thirdlight/commands';

import { countOf, deleteQuestion, deleteResult, tookAlong, type ProjectItem, type ProjectSelection } from '../../session/project-items';
import { shownKind } from '../../session/project-search';
import { useCatalog } from '../catalog/catalog-context';
import type { DeleteAnswer, ItemActions } from './useItemActions';

export interface DeleteDeps {
  readonly actions: ItemActions | undefined;
  /** Runs a command and shows its refusal; whether it was applied. */
  readonly run: (what: Promise<string | null>) => Promise<boolean>;
  /** A delete was applied: what it took out is no longer chosen or shown. */
  readonly onDeleted: (change: DeleteResourcesChange) => void;
  /** Show an item, or a folder, that stayed. */
  readonly onShow: (item: ProjectItem) => void;
}

export interface DeleteChosen {
  /** Delete a selection: one item at once, more after asking. */
  start(sel: ProjectSelection): void;
  /** Whether a question or a result shows; `close` puts it away. */
  readonly open: boolean;
  close(): void;
  readonly panel: JSX.Element | null;
}

/** `inside`: how many items the selected folders hold (null: not read yet). */
type Step = { readonly at: 'ask'; readonly sel: ProjectSelection; readonly inside: number | null } | { readonly at: 'busy'; readonly what: string } | { readonly at: 'done'; readonly change: DeleteResourcesChange; readonly said: string };

export function useDeleteChosen(d: DeleteDeps): DeleteChosen {
  const { catalog } = useCatalog();
  const [step, setStep] = useState<Step | null>(null);

  const start = (sel: ProjectSelection): void => {
    if (d.actions === undefined || sel.items.length + sel.folders.length === 0) return;
    if (sel.items.length === 1 && sel.folders.length === 0) {
      setStep(null);
      // A kind with a delete of its own answers with that one's refusal.
      if (d.actions.canDelete(sel.items[0]!.kind)) void applied(d.actions.remove(sel.items[0]!), (change) => tookAlong(sel.items[0]!, change));
      else void confirm(sel);
      return;
    }
    const asked: Step = { at: 'ask', sel, inside: sel.folders.length === 0 ? 0 : null };
    setStep(asked);
    if (catalog === null || sel.folders.length === 0) return;
    void Promise.all(sel.folders.map((folder) => catalog.page({ folder, recursive: true }, 0, 1))).then(
      (pages) => setStep((s) => (s === asked ? { ...asked, inside: pages.reduce((n, p) => n + p.total, 0) } : s)),
      () => {},
    );
  };

  /** Wait for a delete and show what it did (`say`: in a sentence, null: nothing to say). */
  const applied = async (sent: Promise<DeleteAnswer>, say: (change: DeleteResourcesChange) => string | null): Promise<void> => {
    let change: DeleteResourcesChange | null = null;
    await d.run(
      sent.then((r) => {
        if (r.ok) change = r.change;
        return r.ok ? null : r.message;
      }),
    );
    const said = change === null ? null : say(change);
    setStep(change === null || said === null ? null : { at: 'done', change, said });
    if (change !== null) d.onDeleted(change);
  };

  const confirm = async (sel: ProjectSelection): Promise<void> => {
    if (d.actions === undefined) return;
    setStep({ at: 'busy', what: countOf(sel) });
    await applied(d.actions.removeAll(sel), deleteResult);
  };

  const panel = step !== null && (
    <div className="tl-project__batch tl-project__batch--delete" role="group" aria-label="delete" data-testid="project-delete">
      {step.at === 'ask' && (
        <div className="tl-project__batch-line">
          <strong>{deleteQuestion(step.sel, step.inside)}</strong>
          <span>What something else still uses stays, and is listed. A model takes along the materials and pictures its import made for it. One undo brings everything back.</span>
          <button className="tl-btn tl-btn--small tl-btn--danger" autoFocus onClick={() => void confirm(step.sel)}>
            delete
          </button>
          <button className="tl-btn tl-btn--small" onClick={() => setStep(null)}>
            cancel
          </button>
        </div>
      )}
      {step.at === 'busy' && <div className="tl-project__batch-line">Deleting {step.what}…</div>}
      {step.at === 'done' && (
        <>
          <div className="tl-project__batch-line">
            <strong>{step.said}</strong>
            {step.change.keptCount > 0 && <span>{step.change.keptCount.toLocaleString('en-US')} of what was chosen stay{step.change.keptCount === 1 ? 's' : ''}:</span>}
            <button className="tl-btn tl-btn--small" onClick={() => setStep(null)}>
              close
            </button>
          </div>
          {step.change.keptCount > 0 && (
            <ul className="tl-project__kept" aria-label="what stays and why">
              {step.change.kept.map((k) => (
                <li key={`${k.kind}:${k.id}`}>
                  <button onClick={() => d.onShow({ kind: k.kind, id: k.id })} title={k.kind === 'folder' ? 'Open the folder' : 'Show it in the Inspector'}>
                    {shownKind(k.kind)} {k.id}
                  </button>
                  <span title={k.why}>{k.why}</span>
                </li>
              ))}
              {step.change.keptCount > step.change.kept.length && <li>and {(step.change.keptCount - step.change.kept.length).toLocaleString('en-US')} more</li>}
            </ul>
          )}
        </>
      )}
    </div>
  );
  return { start, open: step !== null && step.at !== 'busy', close: () => setStep((s) => (s?.at === 'busy' ? s : null)), panel: panel === false ? null : panel };
}
