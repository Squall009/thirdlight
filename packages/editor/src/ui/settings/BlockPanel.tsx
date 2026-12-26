/**
 * A settings panel for one optional block of the project's content (the game
 * shell, the players): added with a button, edited whole with the generic
 * descriptor form, removed with a button. The block's fields, defaults and
 * tooltips come from the model's descriptor; every edit is one command with
 * the whole block, issued by the app (one undo step each).
 *
 * Browser-only (React).
 */
import { useState, type JSX, type ReactNode } from 'react';
import type { DescriptorRegistry, ObjectFieldDescriptor } from '@thirdlight/project-model';
import { ObjectFields, type FieldContext } from '../DescriptorFields';
import { componentPatch } from '../../session/descriptor-fields';

type Block = Record<string, unknown>;

interface Props<T extends object> {
  /** The block's key in the project's content (its descriptor's). */
  blockKey: string;
  title: string;
  hint: ReactNode;
  /** What the add and remove buttons name ("game shell"). */
  noun: string;
  /** What removing it means (the remove button's tooltip). */
  removeHint: string;
  /** The block the add button makes. */
  added: T;
  registry: DescriptorRegistry | null;
  value: T | null;
  fieldContext: FieldContext;
  error: string | null;
  /** `base`: the block the edit was made on (the edit is re-applied onto the block as it is at send time). */
  onSet: (next: T | null, base: T | null) => void;
}

/** The descriptor of a content block that is one object (null: not loaded yet). */
function blockDesc(registry: DescriptorRegistry | null, key: string): ObjectFieldDescriptor | null {
  const d = registry?.content.find((b) => b.key === key)?.value;
  return d !== undefined && d.type === 'object' ? d : null;
}

/** The block with a descriptor form's patch applied (null removes a field). */
export function patchedBlock(current: Block, patch: Block): Block {
  const out: Block = { ...current };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}

export function BlockPanel<T extends object>(p: Props<T>): JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const desc = blockDesc(p.registry, p.blockKey);
  const value = p.value;
  return (
    <div className={`tl-panel tl-${p.blockKey}`} aria-label={p.noun}>
      <div className="tl-panel__title">{p.title}</div>
      <p className="tl-tags__hint">{p.hint}</p>
      {value === null ? (
        <button className="tl-btn" aria-label={`add ${p.noun}`} onClick={() => p.onSet(p.added, value)}>
          add {p.noun}
        </button>
      ) : desc !== null ? (
        <div className="tl-desc" {...{ [`data-${p.blockKey}-form`]: '' }}>
          <ObjectFields
            desc={desc}
            value={value as unknown as Block}
            path={[]}
            component={p.blockKey}
            ctx={p.fieldContext}
            onFail={setError}
            onEdit={(path, next) => {
              setError(null);
              const patch = componentPatch(desc, value as unknown as Block, path, next);
              if (patch !== null) p.onSet(patchedBlock(value as unknown as Block, patch) as unknown as T, value);
            }}
          />
          <button className="tl-btn" aria-label={`remove ${p.noun}`} title={p.removeHint} onClick={() => p.onSet(null, value)}>
            remove {p.noun}
          </button>
        </div>
      ) : (
        <p className="tl-note">The descriptors are loading…</p>
      )}
      {(error ?? p.error) !== null && (
        <div className="tl-prop__error" role="alert">
          {error ?? p.error}
        </div>
      )}
    </div>
  );
}
