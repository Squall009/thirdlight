/**
 * The prefab editor: a prefab opened on its own, in the edit-mode shell.
 *
 * It edits the prefab's stage (`usePrefabStage`): the prefab's objects
 * alone, at the prefab's own place, with nothing of the scene around them
 * (Context shows the scene, not pickable). Its column lists the prefab's
 * objects (a copy of another prefab nested in it shows as that copy) and
 * holds the one Inspector for those chosen (the Hierarchy's clicks: Ctrl for
 * one more, Shift for a range). Every edit is an ordinary command naming
 * stage objects, which the backend stores as the prefab changed: one undo
 * step, and every copy in every scene follows it. Editing
 * a nested copy's object writes an override on that nested copy, as editing
 * a copy in a scene does.
 *
 * Browser-only (React).
 */
import { useRef, type JSX, type MouseEvent, type ReactNode } from 'react';

import { copyAction, type CopyAction } from '../../session/clipboard';
import { nextSelection } from '../../session/hierarchy';
import type { ProjectedEntity } from '../../session/projection';
import type { Selection } from '../../session/scene-pick';
import { onPrefabStage, type PrefabStage } from '../shell/usePrefabStage';
import type { EditModeView, ObjectEditModeKind } from './modes';

/** What the prefab editor reads from the app besides the shared host. */
export interface PrefabModeHost {
  readonly stage: PrefabStage | null;
  /** The display name of a prefab (its id when unknown). */
  readonly prefabName: (prefabId: string) => string;
  /** The objects chosen, one of them the Inspector's. */
  readonly selection: Selection;
  readonly select: (next: Selection) => void;
  /** Delete them, in the prefab and so in every copy. */
  readonly remove: () => void;
  /** Duplicate or copy them, or paste what was copied: into the prefab, and so into every copy. */
  readonly copying: (action: CopyAction) => void;
  /** The one Inspector, drawn in the column while the prefab editor shows. */
  readonly inspector: () => ReactNode;
}

/** The stage's objects in hierarchy order, each with its depth. */
function rowsOf(stage: PrefabStage): { id: string; e: ProjectedEntity; depth: number }[] {
  const kids = new Map<string | null, ProjectedEntity[]>();
  for (const e of stage.entities) {
    const list = kids.get(e.parentId) ?? [];
    list.push(e);
    kids.set(e.parentId, list);
  }
  const out: { id: string; e: ProjectedEntity; depth: number }[] = [];
  const walk = (id: string | null, depth: number): void => {
    for (const e of kids.get(id) ?? []) {
      out.push({ id: e.id, e, depth });
      walk(e.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function PrefabColumn({ host }: EditModeView): JSX.Element {
  const p = host.prefab;
  const stage = p.stage;
  /** Where a range of rows (Shift) starts. */
  const anchor = useRef<string | null>(null);
  if (stage === null) return <p className="tl-muted">Reading the prefab…</p>;
  const rows = rowsOf(stage);
  const { ids, primary } = p.selection;
  const pick = (id: string, ev: MouseEvent): void => {
    const next = nextSelection(ids, anchor.current, id, { toggle: ev.ctrlKey || ev.metaKey, range: ev.shiftKey }, rows);
    anchor.current = next.anchor;
    p.select({ ids: next.ids, primary: next.primary });
  };
  return (
    <div className="tl-prefab-mode">
      <ul className="tl-prefab-mode__parts" role="tree" aria-label="prefab objects" aria-multiselectable="true">
        {rows.map(({ e, depth }) => {
          const nested = e.prefab !== undefined && e.prefab.prefabId !== stage.prefabId ? e.prefab.prefabId : null;
          const selected = ids.includes(e.id);
          return (
            <li key={e.id} role="treeitem" aria-selected={selected} aria-level={depth + 1}>
              <button
                className={selected ? 'tl-prefab-mode__part is-selected' : 'tl-prefab-mode__part'}
                style={{ paddingLeft: `${0.5 + depth}em` }}
                data-entity-id={e.id}
                onClick={(ev) => pick(e.id, ev)}
                title={nested !== null ? `A copy of ${p.prefabName(nested)}: its edits are overrides on this copy` : e.name}
              >
                {e.name}
                {nested !== null && <span className="tl-prefab-mode__nested"> · copy of {p.prefabName(nested)}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {primary !== null && stage.entities.some((e) => e.id === primary) ? (
        <div className="tl-prefab-mode__inspector">{p.inspector()}</div>
      ) : (
        <p className="tl-muted">Pick an object of the prefab to change it. Every copy follows.</p>
      )}
    </div>
  );
}

export const prefabMode: ObjectEditModeKind = {
  kind: 'prefab',
  label: 'Prefab',
  action: 'Open prefab',
  applies: (e) => onPrefabStage(e) && e.parentId === null,
  framesOnEnter: true,
  ownStage: true,
  meta: () => 'Every copy follows its edits',
  // The prefab opened, not its root object: a variant's root is its base's, and would name the base.
  title: ({ host }) => (host.prefab.stage !== null ? host.prefab.prefabName(host.prefab.stage.prefabId) : null),
  rail: [{ id: 'objects', label: 'Objects', glyph: 'stack', hint: 'Pick an object of the prefab and change it in the column. Del deletes it, Ctrl+D duplicates it; every copy follows.', keys: [{ keys: ['Ctrl', 'D'], label: 'Duplicate' }, { keys: ['Ctrl', 'C'], label: 'Copy' }, { keys: ['Ctrl', 'V'], label: 'Paste' }], navigate: 'A drag orbits; a click picks an object of the prefab.' }],
  tools: [],
  key: (e, { prefab }) => {
    const copying = copyAction(e);
    if (copying !== null) {
      prefab.copying(copying);
      return true;
    }
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || prefab.selection.primary === null) return false;
    prefab.remove();
    return true;
  },
  companions: (e, entities) => entities.filter((x) => onPrefabStage(x) && x.id !== e.id).map((x) => x.id),
  column: (view) => <PrefabColumn {...view} />,
};
