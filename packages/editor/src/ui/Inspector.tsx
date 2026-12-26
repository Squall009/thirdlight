/**
 * Inspector (React).
 *
 * The selected entity's name, flags, tags and gizmo mode, then
 * one section per component built from its descriptor (`DescriptorFields`),
 * with descriptor-keyed extensions where a custom widget adds something, and
 * "+ Add component". Every field a descriptor describes is drawn from it; the
 * hand-built parts are the declared exceptions, each because a descriptor
 * cannot carry it:
 * - name, flags and tags: entity fields, not a component (`updateEntity`);
 * - the script's properties: their schema is the published declaration of the
 *   chosen script, edited one property per `setBehaviorProperties`;
 * - the capsule's "Fit to model" and "Default": actions, not fields;
 * - the instance set's copy count and copy tools: live state and actions;
 * - the bodies and extensions the dock passes in (the material mapping knows
 *   the model's own material names; the rest are actions and Scene-view hints);
 * - the parent-capsule note: a fact about another object.
 * Every control is **schema-driven from published declaration data** — nothing
 * here evaluates behavior code or discovers a schema at runtime. Edits flow
 * through typed commands issued by the app (one `setBehaviorProperties` per
 * property edit), never through a direct scene write.
 *
 * An object of a linked prefab copy shows the copy's header (its prefab, the
 * Overrides list, Open prefab, Unpack) and its overridden fields marked, with
 * a right-click Revert / Apply to prefab (`usePrefabCopy`).
 *
 * With several objects chosen it shows the last one, and an edit goes to every
 * one it fits (the flags, the tags, the transform, a component they carry, a
 * script they share), each keeping its other values. A field whose values
 * differ says so; a section that stands for some of them says for how many.
 * The name is one object's own, and so are a prefab copy's overrides.
 *
 * Browser-only (React).
 */
import { CommitField } from './CommitField';
import { useMemo, type JSX, type ReactNode } from 'react';
import type { ComponentDescriptor, DescriptorRegistry, PropertyDeclaration } from '@thirdlight/project-model';
import type { ProjectedEntity } from '../session/projection';
import type { EffectiveEntityFlags } from '../session/hierarchy';
import { deriveBehaviorControls, differingProperties } from '../session/property-controls';
import { componentOp, componentPatch, fieldFits, firstReference, removable, seedsOf, type FieldPath } from '../session/descriptor-fields';
import type { ComponentChange } from '../session/edit-selection';
import type { CapsuleHolder } from '../session/size-handles';
import { carriers, otherValues, selectionAddEntries } from '../session/selection-fields';
import type { GizmoMode } from '../viewport/viewport';
import { PropertyControlList, type ControlErrorView } from './PropertyControls';
import { AddComponent, ComponentSection, type AddExtra, type FieldContext } from './DescriptorFields';
import { FieldMarksContext, type FieldMarks } from './field-marks';
import { DIFFERS, OtherValuesContext } from './other-values';
import { ValueCheckbox } from './ValueCheckbox';

/** Parts of a component shown with their defaults while absent (so a value typed there gives an object the part). */
const ALWAYS_SHOWN: Readonly<Record<string, readonly string[]>> = { controller: ['capsule'], characterBody: ['capsule'] };

/** The ids of some objects (an edit names the objects it goes to). */
const idsOf = (objects: readonly ProjectedEntity[]): string[] => objects.map((e) => e.id);

interface Props {
  /** The chosen objects, the one shown first (empty: nothing is chosen). */
  chosen: readonly ProjectedEntity[];
  /** The object's edit mode, opened by the button under its name (null: it has none). */
  /** The object's edit mode: the button into it, and the fields it edits there instead of here (by component). */
  editAction?: { label: string; enter: () => void; skips?: Readonly<Record<string, readonly string[]>>; also?: { label: string; enter: () => void } } | null;
  gizmoMode: GizmoMode;
  onGizmoMode: (m: GizmoMode) => void;
  /** The component descriptors (null until the first game query answered). */
  registry: DescriptorRegistry | null;
  /** What the reference pickers offer. */
  fieldContext: FieldContext;
  /** Published declarations (the only schema source), keyed by behaviorId. */
  declarations: ReadonlyMap<string, PropertyDeclaration>;
  /** The linked prefab copy's header (null: the object is no copy's). */
  copyHeader?: ReactNode;
  /** The fields the copy overrides (null: none marked). */
  fieldMarks?: FieldMarks | null;
  /** The last property-command error (bounded), when one occurred. */
  propertyError: ControlErrorView | null;
  componentError: ControlErrorView | null;
  onEditProperty: (entityIds: readonly string[], key: string, raw: string) => void;
  /**
   * One edit of a component of these objects or, with null, its removal — one undo step. The change makes each
   * object's patch from the component as it is when the command is sent: an edit made before the last one came
   * back must not write the older value over it.
   */
  onComponentEdit: (entityIds: readonly string[], component: string, change: ComponentChange | null) => void;
  /** "+ Add component" with the descriptor's value (or the picked one). */
  onAddComponent: (entityIds: readonly string[], component: string, value: Record<string, unknown>) => void;
  /** Size each object's capsule to its models. */
  onFitCapsule?: (entityIds: readonly string[], component: CapsuleHolder) => void;
  /** The name of the player this entity hangs under (it collides with that capsule), else null. */
  capsuleOwner?: string | null;
  onRename: (entityId: string, name: string) => void;
  onEditTransform: (entityIds: readonly string[], change: ComponentChange) => void;
  /** The shown object's effective (inherited) flags. */
  flags: EffectiveEntityFlags | null;
  /** Display name of an entity id (for "inherited from …"). */
  entityName: (id: string) => string;
  onSetFlag: (entityIds: readonly string[], flag: EntityFlag, value: boolean) => void;
  /** The project tag registry. */
  tags: readonly { bit: number; name: string }[];
  /** Put a tag on these objects, or take it off; their other tags stay. */
  onSetTag: (entityIds: readonly string[], name: string, on: boolean) => void;
  /** Custom section bodies by component (e.g. the material mapping, which knows the model's material names). */
  bodies?: Partial<Record<string, ReactNode>>;
  /** Extra widgets after a component's fields (e.g. surface presets). */
  extensions?: Partial<Record<string, ReactNode>>;
  /** Which of several chosen objects a section with a body of its own edits (else: the ones that carry the component). */
  scopes?: Partial<Record<string, string>>;
  /** Sections shown even while the component is absent (their body adds it). */
  alwaysShow?: readonly string[];
  /** Extra "+ Add component" actions (a collider from the model's outline). */
  addExtras?: readonly AddExtra[];
}

/**
 * The objects' tags. A checkbox is the objects' own tag; a tag a folder above
 * the object passes down is marked as inherited (it counts either way).
 */
function TagControls(props: { chosen: readonly ProjectedEntity[]; flags: EffectiveEntityFlags | null; tags: Props['tags']; onSetTag: Props['onSetTag'] }): JSX.Element {
  const { chosen, flags, tags } = props;
  const inherited = chosen.length === 1 ? (flags?.inheritedTags ?? 0) : 0;
  return (
    <div className="tl-inspector__section tl-inspector__tags" aria-label="tags">
      <div className="tl-panel__title">Tags</div>
      {tags.length === 0 ? (
        <p className="tl-inspector__hint">No project tags yet (File → Project Settings… → Tags).</p>
      ) : (
        tags.map((t) => {
          const bit = 1 << t.bit;
          const tagged = chosen.filter((e) => (e.tags & bit) !== 0);
          return (
            <label key={t.bit} className="tl-flag" data-tag={t.name}>
              <ValueCheckbox
                label={`tag ${t.name}`}
                checked={tagged.length === chosen.length}
                differs={tagged.length > 0 && tagged.length < chosen.length}
                onChange={(on) => props.onSetTag(idsOf(on ? chosen.filter((e) => !tagged.includes(e)) : tagged), t.name, on)}
              />
              <span>{t.name}</span>
              {(inherited & bit) !== 0 && <span className="tl-flag__inherited" data-inherited-tag={t.name}>inherited from a folder</span>}
            </label>
          );
        })
      )}
    </div>
  );
}

/** The entity flags the Inspector edits (`updateEntity`). */
export type EntityFlag = 'active' | 'visible' | 'locked' | 'static' | 'keepLoaded';

const FLAG_ROWS = [
  { flag: 'active', label: 'Active', hint: 'Off: left out of the game and hidden in the editor, with everything under it.' },
  { flag: 'visible', label: 'Visible', hint: 'Off: the game starts it hidden (still simulated and colliding) until a script or a timeline shows it; the Scene view still draws it.' },
  { flag: 'locked', label: 'Locked', hint: 'Editor only: cannot be picked or moved in the Scene view.' },
  { flag: 'static', label: 'Static', hint: 'Marks the object as not moving.' },
  { flag: 'keepLoaded', label: 'Keep loaded', hint: 'Survives scene changes with its children and scripts: loading, unloading or reloading its scene, or loading a save, never destroys it. On a root object (or one in folders); a kept parent keeps it too.' },
] as const;

/**
 * The hierarchy flags. Each checkbox is the objects' own value; a value one
 * object inherits (from a folder above, or an inactive parent) is shown next
 * to it and wins.
 */
function FlagControls(props: { chosen: readonly ProjectedEntity[]; flags: EffectiveEntityFlags | null; entityName: (id: string) => string; onSetFlag: Props['onSetFlag'] }): JSX.Element {
  const { chosen } = props;
  const flags = chosen.length === 1 ? props.flags : null;
  return (
    <div className="tl-inspector__section tl-inspector__flags" aria-label="hierarchy flags">
      {FLAG_ROWS.map(({ flag, label, hint }) => {
        // A folder is not in the game, so it has nothing to hide.
        const objects = flag === 'visible' ? chosen.filter((e) => e.kind !== 'folder') : chosen;
        if (objects.length === 0) return null;
        const set = objects.filter((e) => e[flag]);
        const own = set.length === objects.length;
        const from = flag === 'visible' ? undefined : flags?.inheritedFrom[flag];
        const effective = flag === 'visible' ? own : (flags?.[flag] ?? own);
        return (
          <label key={flag} className="tl-flag" title={hint}>
            <ValueCheckbox label={label} checked={own} differs={!own && set.length > 0} onChange={(on) => props.onSetFlag(idsOf(objects.filter((e) => e[flag] !== on)), flag, on)} />
            <span>{label}</span>
            {from !== undefined && (
              <span className="tl-flag__inherited" data-flag={flag}>
                {flag === 'active' ? (effective ? 'active' : 'inactive') : flag === 'keepLoaded' ? 'kept loaded' : effective ? flag : `not ${flag}`} — inherited from {props.entityName(from)}
              </span>
            )}
            {flag === 'keepLoaded' && flags?.keepIgnored === true && (
              <span className="tl-flag__inherited" data-flag="keepIgnored">
                no effect: its parent is not kept loaded (it goes with its parent)
              </span>
            )}
          </label>
        );
      })}
    </div>
  );
}

/**
 * A descriptor-keyed extension of the sections with a character's capsule: "Fit to model" and
 * "Default" next to its fields (their ranges and rules are the descriptor's).
 */
function CapsuleExtras(props: { stored: boolean; onFit: () => void; onDefault: () => void }): JSX.Element {
  return (
    <>
      <p className="tl-inspector__hint">
        {props.stored ? 'This object\'s own capsule' : 'The default capsule'}: drag its top or side handle in the Scene view.
      </p>
      <div className="tl-inspector__modes">
        <button className="tl-btn" onClick={props.onFit} title="Size the capsule to this object's models: their height, half the smaller of width and depth, feet at their lowest point">
          Fit to model
        </button>
        <button className="tl-btn" disabled={!props.stored} onClick={props.onDefault} title="Back to the default capsule">
          Default
        </button>
      </div>
    </>
  );
}

export function Inspector(props: Props): JSX.Element {
  const { chosen, editAction, gizmoMode, onGizmoMode, registry, fieldContext, declarations, copyHeader, fieldMarks, propertyError, componentError, onEditProperty, onComponentEdit, onAddComponent, onFitCapsule } = props;
  const { capsuleOwner, onRename, onEditTransform, flags, entityName, onSetFlag, tags, onSetTag, bodies, extensions, scopes, alwaysShow, addExtras } = props;
  const entity = chosen[0] ?? null;
  const several = chosen.length > 1;
  const isFolder = entity?.kind === 'folder';
  const behavior =
    entity?.behaviorId !== undefined
      ? deriveBehaviorControls(
          {
            localId: entity.id,
            entityName: entity.name,
            behaviorId: entity.behaviorId,
            recordedValues: entity.behaviorValues ?? {},
          },
          declarations,
        )
      : null;
  const components = entity?.components ?? {};
  const present = new Set(Object.keys(components));
  const sections = registry === null || entity === null ? [] : registry.components.filter((c) => c.name !== 'folder' && (present.has(c.name) || (alwaysShow ?? []).includes(c.name)));
  const others = useMemo(() => (several && registry !== null ? otherValues(registry.components, chosen, ALWAYS_SHOWN) : null), [several, registry, chosen]);
  const addable = useMemo(() => (registry === null || isFolder ? [] : selectionAddEntries(registry, chosen)), [registry, isFolder, chosen]);
  /** The chosen objects a component's section stands for. */
  const holders = (component: string): string[] => idsOf(carriers(chosen, component));
  const scopeOf = (component: string): string | undefined => {
    const count = several && present.has(component) ? carriers(chosen, component).length : chosen.length;
    return scopes?.[component] ?? (count < chosen.length ? `on ${count} of ${chosen.length}` : undefined);
  };
  const edit = (c: ComponentDescriptor, value: Record<string, unknown>) => (path: FieldPath, next: unknown): void => {
    const root = c.value;
    if (root.type !== 'object') return;
    const fill = { seeds: seedsOf(c), pick: (f: Parameters<typeof firstReference>[0]) => firstReference(f, fieldContext) };
    const change: ComponentChange = (current) => (fieldFits(root, current, path, value, ALWAYS_SHOWN[c.name]) ? componentPatch(root, current, path, next, fill) : null);
    if (c.name === 'transform') onEditTransform(holders(c.name), change);
    else onComponentEdit(holders(c.name), c.name, change);
  };
  // The inspected object's own model offers its bones (an animator's look-at chain).
  // Its model's parts are offered for a part slot.
  const selfModel = (components['model'] as { asset?: { assetId?: unknown } } | undefined)?.asset?.assetId;
  const selfContext: FieldContext = entity === null ? fieldContext : { ...fieldContext, selfId: entity.id, ...(typeof selfModel === 'string' ? { selfModel } : {}) };
  return (
    <div className="tl-panel tl-inspector">
      <div className="tl-panel__title">Inspector</div>
      <div className="tl-inspector__modes">
        {(['translate', 'rotate', 'scale'] as GizmoMode[]).map((m) => (
          <button
            key={m}
            className={gizmoMode === m ? 'tl-btn is-active' : 'tl-btn'}
            onClick={() => onGizmoMode(m)}
          >
            {m}
          </button>
        ))}
      </div>
      {entity ? (
        <div className="tl-inspector__body">
          <CommitField
            className="tl-inspector__name"
            label="name"
            title={several ? 'The name of the object shown, the last one chosen (a name is one object\'s own)' : 'name'}
            value={entity.name}
            onCommit={(raw) => {
              if (raw.trim() !== '') onRename(entity.id, raw.trim());
            }}
          />
          <div className="tl-inspector__kind">{entity.kind}{several ? ` · ${chosen.length} selected` : ''}</div>
          {several && <p className="tl-inspector__hint">An edit goes to every chosen object it fits. {DIFFERS} marks values that differ.</p>}
          {editAction !== undefined && editAction !== null && (
            <button type="button" className="tl-btn tl-btn--edit-mode" title={`${editAction.label}: a full-screen editor on the Scene view (or double-click the object)`} onClick={editAction.enter}>
              {editAction.label}
            </button>
          )}
          {editAction?.also !== undefined && (
            <button type="button" className="tl-btn tl-btn--edit-mode" title={`${editAction.also.label}: a full-screen editor on the Scene view`} onClick={editAction.also.enter}>
              {editAction.also.label}
            </button>
          )}
          <FlagControls chosen={chosen} flags={flags} entityName={entityName} onSetFlag={onSetFlag} />
          <TagControls chosen={chosen} flags={flags} tags={tags} onSetTag={onSetTag} />
          {isFolder && <p className="tl-inspector__hint">A folder only organises: it has no transform, and filing objects in it keeps where they are. Active, Locked and Static set here reach everything inside.</p>}
          {copyHeader}
          {registry === null && <p className="tl-inspector__hint">Loading the component descriptions…</p>}

          <FieldMarksContext.Provider value={fieldMarks ?? null}>
          <OtherValuesContext.Provider value={others}>
          {sections.map((c) => {
            const value = (components[c.name] ?? {}) as Record<string, unknown>;
            const op = componentOp(c.name);
            const scope = scopeOf(c.name);
            const common = {
              desc: c,
              value,
              ctx: selfContext,
              onEdit: edit(c, value),
              ...(op === null ? { readOnly: true } : {}),
              ...(present.has(c.name) && removable(c.name) ? { onRemove: () => onComponentEdit(holders(c.name), c.name, null) } : {}),
              ...(scope !== undefined ? { scope } : {}),
              ...(editAction?.skips?.[c.name] !== undefined ? { skip: editAction.skips[c.name] } : {}),
            };
            if (c.name === 'behavior') {
              return (
                <ComponentSection
                  key={c.name}
                  {...common}
                  body={
                    behavior === null ? undefined : (
                      <>
                        <div className="tl-field__label">Properties — {behavior.behaviorId}</div>
                        {behavior.error ? (
                          <div className="tl-prop__error" title={behavior.error.message}>
                            {behavior.error.code}: {behavior.error.message}
                          </div>
                        ) : (
                          <PropertyControlList
                            controls={behavior.controls}
                            differing={differingProperties(behavior.controls, carriers(chosen, 'behavior').slice(1).map((e) => e.behaviorValues ?? {}))}
                            onCommit={(key, raw) => onEditProperty(holders('behavior'), key, raw)}
                            // Object properties pick from the objects of this scene (the command resolves them there).
                            entityOptions={fieldContext.entities.filter((e) => fieldContext.sceneId === undefined || e.sceneId === undefined || e.sceneId === fieldContext.sceneId).map((e) => ({ id: e.id, label: e.name }))}
                          />
                        )}
                        {propertyError && (
                          <div className="tl-prop__error" title={propertyError.message}>
                            {propertyError.code}: {propertyError.message}
                          </div>
                        )}
                      </>
                    )
                  }
                />
              );
            }
            if (c.name === 'controller' || c.name === 'characterBody') {
              const { name } = c;
              const own = carriers(chosen, name).some((e) => (e.components[name] as { capsule?: unknown }).capsule !== undefined);
              return (
                <ComponentSection
                  key={c.name}
                  {...common}
                  className="tl-inspector__collision"
                  data={{ capsule: own ? 'own' : 'default' }}
                  expandAbsent={ALWAYS_SHOWN[name]!}
                  extension={<CapsuleExtras stored={own} onFit={() => onFitCapsule?.(holders(name), name)} onDefault={() => onComponentEdit(holders(name), name, (current) => (current['capsule'] !== undefined ? { capsule: null } : null))} />}
                />
              );
            }
            if (c.name === 'instances') {
              return (
                <ComponentSection
                  key={c.name}
                  {...common}
                  extension={
                    <>
                      <p className="tl-inspector__hint" data-instances={entity.instances?.count ?? 0}>
                        Instance set: {entity.instances?.count ?? 0} copies of one model, drawn with instancing. The transform moves, turns and scales the whole set; click a copy in the Scene view to edit just that one.
                      </p>
                      {extensions?.['instances']}
                    </>
                  }
                />
              );
            }
            const body = bodies?.[c.name];
            const extension = extensions?.[c.name];
            return <ComponentSection key={c.name} {...common} {...(body !== undefined ? { body } : {})} {...(extension !== undefined ? { extension } : {})} />;
          })}
          </OtherValuesContext.Provider>
          </FieldMarksContext.Provider>

          {entity.controller !== true && (capsuleOwner ?? null) !== null && !isFolder && (
            <div className="tl-inspector__section tl-inspector__collision" aria-label="collision" data-capsule="parent">
              <div className="tl-panel__title">Collision</div>
              <p className="tl-inspector__hint">Collides with its parent's capsule ({capsuleOwner}).</p>
            </div>
          )}

          {componentError && (
            <div className="tl-prop__error" role="alert" title={componentError.message}>
              {componentError.code}: {componentError.message}
            </div>
          )}

          {registry !== null && !isFolder && (
            <AddComponent entries={addable} components={registry.components} ctx={fieldContext} onAdd={(entry, value) => onAddComponent(entry.takers, entry.component, value)} {...(addExtras !== undefined ? { extras: addExtras } : {})} />
          )}

          <p className="tl-inspector__hint">
            Drag the gizmo or type values (Enter commits). W/E/R switch tools, F focuses, Del deletes, Ctrl+Z undoes.
          </p>
        </div>
      ) : (
        <div className="tl-inspector__empty">Nothing selected.</div>
      )}
    </div>
  );
}
