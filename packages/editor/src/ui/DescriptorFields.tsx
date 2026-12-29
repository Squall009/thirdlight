/**
 * The generic Inspector widgets. A component section (or a
 * content block form) is built from its descriptor: one widget per field
 * type, grouped, with the descriptor's tooltip on every row and its unit in
 * the label. Every edit is reported as (path, next value | undefined to
 * remove) and turned into one command by the caller (`componentPatch` → one
 * `setComponent`/`setTransform`/a content `set…` op, one undo step).
 *
 * The accessible name of a field is its component and path
 * (`fieldAria`: "trigger radius", "mover waypoints 1 x", "position x").
 *
 * With several objects chosen (`OtherValuesContext`) a field whose values
 * differ says so instead of showing one of them, and an edit of a part of a
 * value (one axis, one layer, one list item) is a function of the stored
 * value, so every object keeps its own other parts.
 *
 * Browser-only (React).
 */
import { CommitField } from './CommitField';
import { useContext, useEffect, useId, useState, type JSX, type ReactNode } from 'react';
import * as THREE from 'three';
import type { ComponentDescriptor, FieldDescriptor, MapFieldDescriptor, ObjectFieldDescriptor } from '@thirdlight/project-model';
import { lightLayerLabel } from '@thirdlight/project-model/limits';
import { RefPicker } from './catalog/RefPicker';
import { SpriteShownField } from './sprite/SpriteFields';
import { OpenItemButton } from './catalog/item-opener';
import { FieldMarksContext } from './field-marks';
import { DIFFERS, DIFFERS_LABEL, DIFFERS_OPTION, useOtherValues } from './other-values';
import type { LevelName } from '../session/engine-settings';
import { ValueCheckbox } from './ValueCheckbox';
import {
  assetPickerQuery,
  deepEqual,
  entityChoices,
  firstReference,
  INDEX_REF_TARGETS,
  fieldAria,
  fieldLabel,
  formatNumber,
  getAt,
  groupFields,
  checkNumber,
  intChoiceLabel,
  intChoices,
  maskBitCount,
  parseNumberInput,
  pickedValue,
  setAt,
  sliderRange,
  startValue,
  toggledMask,
  visibleFields,
  widgetFor,
  type AddEntry,
  type FieldPath,
  type Level,
  type PickerData,
} from '../session/descriptor-fields';

/** What the pickers offer (assets, objects, scenes, named project items, known signals). */
export interface FieldContext extends PickerData {
  /** Signal names already in use (suggestions). */
  readonly signals: readonly string[];
  /** Each animator controller's parameters (an object's starting values are edited from this list). */
  readonly animatorParameters?: Readonly<Record<string, readonly { name: string; type: string; default?: number | boolean }[]>>;
  /** Each effect's public parameters (an object's overrides are edited from this list). */
  readonly effectParameters?: Readonly<Record<string, readonly { key: string; type: string; default: number | number[] | string; label?: string }[]>>;
  /**
   * The node names of an object's model, as the game resolves
   * sockets on them — an array once read, null while it is being read,
   * undefined when the object has no model.
   */
  readonly modelNodes?: (entityId: string) => readonly string[] | null | undefined;
  /** Whether an object's model is skinned (null while its file is read; undefined: no model). */
  readonly modelSkinned?: (entityId: string) => boolean | null | undefined;
  /** The object being inspected (its own model's bones are offered for a bone of it). */
  readonly selfId?: string;
  /** The inspected object's model asset (its parts are offered for a slot). */
  readonly selfModel?: string;
  /** The project's light layer names by number (a light layer mask's checkboxes are labelled with them). */
  readonly lightLayerNames?: readonly string[];
  /** The project's quality levels (a button may set one). */
  readonly qualityLevels: readonly LevelName[];
  /** The game shell's own screens (a button may open one). */
  readonly ownScreens?: readonly string[];
}

export type Edit = (path: FieldPath, next: unknown) => void;
type Fail = (message: string) => void;

interface RowProps {
  f: FieldDescriptor;
  /** The stored value (undefined: absent). */
  value: unknown;
  /** The object level the field sits in (conditions, `../` lookups). */
  level: Level | undefined;
  path: FieldPath;
  component: string;
  ctx: FieldContext;
  onEdit: Edit;
  onFail: Fail;
  /** Top-level optional objects shown with their defaults while absent (e.g. the player's capsule). */
  expandAbsent?: readonly string[];
  /** A label instead of the descriptor's (list items: their position). */
  label?: string;
}

const DEG = 180 / Math.PI;
const eulerOf = (q: readonly number[]): number[] => {
  const e = new THREE.Euler().setFromQuaternion(new THREE.Quaternion(q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 1), 'XYZ');
  return [e.x * DEG, e.y * DEG, e.z * DEG];
};
const quatOf = (d: readonly number[]): number[] => {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler((d[0] ?? 0) / DEG, (d[1] ?? 0) / DEG, (d[2] ?? 0) / DEG, 'XYZ'));
  return [q.x, q.y, q.z, q.w];
};

function Row(p: { f: FieldDescriptor; label?: string; isDefault: boolean; children: ReactNode; className?: string }): JSX.Element {
  return (
    <div className={`tl-desc__row${p.isDefault ? ' is-default' : ''}${p.className !== undefined ? ` ${p.className}` : ''}`} title={p.f.tooltip} data-field={p.f.key}>
      <span className="tl-field__label">{p.label ?? fieldLabel(p.f)}</span>
      <div className="tl-desc__control">{p.children}</div>
    </div>
  );
}

/** A number (or int) with its text box and, when both ends are bounded, a slider (commits on release). */
function NumberWidget(p: RowProps & { shown: number | undefined; aria: string; differs: boolean }): JSX.Element {
  const range = sliderRange(p.f);
  const [slide, setSlide] = useState<number | null>(null);
  useEffect(() => setSlide(null), [p.shown, p.differs]);
  const commitSlide = (): void => {
    if (slide === null || (slide === p.shown && !p.differs)) return;
    const r = checkNumber(p.f, slide);
    if (!r.ok) p.onFail(r.message);
    else p.onEdit(p.path, r.value);
  };
  return (
    <span className="tl-param__number">
      <CommitField
        className="tl-input tl-input--num"
        label={p.aria}
        title={p.f.tooltip}
        value={p.shown === undefined || p.differs ? '' : formatNumber(p.shown)}
        placeholder={p.differs ? DIFFERS : undefined}
        onCommit={(raw) => {
          const r = parseNumberInput(p.f, raw);
          if (!r.ok) return p.onFail(r.message);
          if (r.value === undefined && p.f.required === true) return p.onFail(`${p.f.label}: a value is needed`);
          p.onEdit(p.path, r.value);
        }}
      />
      {range !== null && (
        <input
          type="range"
          aria-label={`${p.aria} slider`}
          min={range.min}
          max={range.max}
          step={range.step}
          value={slide ?? p.shown ?? range.min}
          onChange={(e) => setSlide(Number(e.target.value))}
          onPointerUp={commitSlide}
          onKeyUp={commitSlide}
        />
      )}
    </span>
  );
}

/**
 * One number box per part. An edit is a function of the stored value (`valueOf` reads its parts), so the other
 * parts are taken as stored when the edit is applied, not as last drawn.
 */
function VectorWidget(p: RowProps & { shown: readonly number[]; others: readonly unknown[]; valueOf: (stored: unknown) => number[]; aria: string; labels: readonly string[]; euler?: boolean; leaveLastOf?: (stored: unknown) => boolean }): JSX.Element {
  const f = p.f as { min?: number; max?: number; label: string };
  const others = p.others.map(p.valueOf);
  const text = (n: number | undefined): string => (n === undefined ? '' : formatNumber(n));
  const differs = p.labels.map((_, i) => others.some((o) => text(o[i]) !== text(p.shown[i])));
  const same = p.f.type === 'vec2' || p.f.type === 'vec3' ? p.f.same : undefined;
  return (
    <span className="tl-vec__nums">
      {p.labels.map((l, i) => (
        <CommitField
          key={i}
          className="tl-vec__num"
          label={`${p.aria} ${l}`}
          title={`${p.f.label} ${l}`}
          value={differs[i] === true ? '' : text(p.shown[i])}
          placeholder={differs[i] === true ? DIFFERS : undefined}
          onCommit={(raw) => {
            const n = Number(raw);
            if (raw.trim() === '' || !Number.isFinite(n)) return p.onFail(`${p.f.label} ${l}: a number`);
            if (p.euler !== true && ((f.min !== undefined && n < f.min) || (f.max !== undefined && n > f.max))) return p.onFail(`${p.f.label} ${l}: ${f.min ?? '…'} to ${f.max ?? '…'}`);
            p.onEdit(p.path, (stored: unknown) => {
              const next = p.valueOf(stored);
              next[i] = n;
              // Tied components (a cell's x and z) only ever hold one value; editing one moves them together.
              if (same?.includes(i) === true) for (const j of same) next[j] = n;
              // An optional last component left out (a 2D value of a 3D-capable field) stays out
              // unless it is the one edited, so editing x or y never writes a made-up z or depth.
              const out = p.leaveLastOf?.(stored) === true && i < next.length - 1 ? next.slice(0, -1) : next;
              return p.euler === true ? quatOf(out) : out;
            });
          }}
        />
      ))}
    </span>
  );
}

function ColorWidget(p: { aria: string; value: string; differs: boolean; onCommit: (v: string) => void }): JSX.Element {
  // The colour picked and not stored yet (null: none was picked).
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [p.value, p.differs]);
  return (
    <>
      <input
        type="color"
        aria-label={p.aria}
        value={draft ?? p.value}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== null && (p.differs || draft.toLowerCase() !== p.value.toLowerCase()) && p.onCommit(draft)}
      />
      {p.differs && draft === null && <span className="tl-inspector__hint">{DIFFERS_LABEL}</span>}
    </>
  );
}

function SelectWidget(p: { aria: string; value: string; differs: boolean; options: readonly { value: string; label: string }[]; none: string | null; onPick: (v: string) => void }): JSX.Element {
  const known = p.value === '' || p.options.some((o) => o.value === p.value);
  return (
    <select className="tl-input" aria-label={p.aria} value={p.differs ? DIFFERS_LABEL : p.value} onChange={(e) => p.onPick(e.target.value)}>
      {p.differs && DIFFERS_OPTION}
      {(p.none !== null || p.value === '') && <option value="">{p.none ?? '— choose —'}</option>}
      {!known && <option value={p.value}>{p.value}</option>}
      {p.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** One field: its widget, by type. */
export function FieldRow(p: RowProps): JSX.Element | null {
  const { f } = p;
  const aria = fieldAria(p.component, p.path);
  const stored = p.value;
  const shown = stored !== undefined ? stored : f.default;
  const others = useOtherValues(p.component)(p.path);
  const isDefault = stored === undefined && others.every((v) => v === undefined);
  // The chosen objects hold different values here (an absent one holds the default).
  const differs = others.some((v) => !deepEqual(v !== undefined ? v : f.default, shown));
  const optional = f.required !== true;
  const kind = widgetFor(f);
  const listId = useId();
  const clear = (): void => p.onEdit(p.path, f.nullable === true && !optional ? null : undefined);
  switch (kind) {
    case 'number':
    case 'int': {
      // A number with a list of allowed values is a select.
      const choices = intChoices(f);
      if (choices !== null)
        return (
          <Row f={f} label={p.label} isDefault={isDefault}>
            <SelectWidget
              aria={aria}
              differs={differs}
              value={typeof shown === 'number' ? String(shown) : ''}
              options={choices.map((v) => ({ value: String(v), label: intChoiceLabel(f, v) }))}
              none={optional && f.default === undefined ? '—' : null}
              onPick={(v) => (v === '' ? clear() : p.onEdit(p.path, Number(v)))}
            />
          </Row>
        );
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <NumberWidget {...p} aria={aria} shown={typeof shown === 'number' ? shown : undefined} differs={differs} />
        </Row>
      );
    }
    case 'mask': {
      // One checkbox per layer; a box whose removal the field's min refuses (an object's last layer) is disabled.
      // A skinned model's absent decal layers are none, not the field's every-layer default.
      const noneWhenAbsent = p.value === undefined && f.type === 'int' && f.mask === 'decalLayers' && p.component === 'model' && p.ctx.selfId !== undefined && p.ctx.modelSkinned?.(p.ctx.selfId) === true;
      const maskOf = (v: unknown): number => {
        if (v === undefined && noneWhenAbsent) return 0;
        const m = v !== undefined ? v : f.default;
        return typeof m === 'number' ? m : 0;
      };
      const mask = maskOf(stored);
      const masks = others.map(maskOf);
      const names = f.type === 'int' && f.mask === 'lightLayers' ? p.ctx.lightLayerNames : undefined;
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <span className="tl-desc__mask" role="group" aria-label={aria}>
            {Array.from({ length: maskBitCount(f) }, (_, bit) => {
              const label = lightLayerLabel(names, bit);
              const on = (mask & (1 << bit)) !== 0;
              const bitDiffers = masks.some((m) => ((m & (1 << bit)) !== 0) !== on);
              return (
                <label key={bit} className="tl-flag" title={`Layer ${bit + 1}`}>
                  <ValueCheckbox
                    label={`${aria} ${label}`}
                    checked={on}
                    differs={bitDiffers}
                    disabled={!bitDiffers && toggledMask(f, mask, bit, !on) === null}
                    onChange={(next) => p.onEdit(p.path, (v: unknown) => toggledMask(f, maskOf(v), bit, next) ?? v)}
                  />
                  <span>{label}</span>
                </label>
              );
            })}
          </span>
        </Row>
      );
    }
    case 'bool':
      return (
        <label className={`tl-flag tl-desc__row${isDefault ? ' is-default' : ''}`} title={f.tooltip} data-field={f.key}>
          <ValueCheckbox label={aria} checked={shown === true} differs={differs} onChange={(on) => p.onEdit(p.path, on)} />
          <span>{p.label ?? fieldLabel(f)}</span>
        </label>
      );
    case 'enum': {
      const options = f.type === 'enum' ? f.options : [];
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <SelectWidget aria={aria} differs={differs} value={typeof shown === 'string' ? shown : ''} options={options} none={optional && f.default === undefined ? '—' : null} onPick={(v) => (v === '' ? clear() : p.onEdit(p.path, v))} />
        </Row>
      );
    }
    case 'vector': {
      const labels = f.type === 'vec2' || f.type === 'vec3' ? f.labels : [];
      // A left-out last component (an optional z) shows as 0; editing stores all of them.
      const arrOf = (v: unknown): number[] => (Array.isArray(v) ? labels.map((_, i) => (v as number[])[i] ?? 0) : labels.map(() => 0));
      const orDefault = (s: unknown): unknown => (s !== undefined ? s : f.default);
      const leaveLastOf = (s: unknown): boolean => {
        const v = orDefault(s);
        return f.type === 'vec3' && f.optionalLast === true && Array.isArray(v) && v.length === 2;
      };
      return (
        <Row f={f} label={p.label} isDefault={isDefault} className="tl-vec">
          <VectorWidget {...p} aria={aria} shown={arrOf(shown)} others={others} valueOf={(s) => arrOf(orDefault(s))} labels={labels} leaveLastOf={leaveLastOf} />
        </Row>
      );
    }
    case 'euler': {
      const eulerFrom = (v: unknown): number[] => eulerOf(Array.isArray(v) ? (v as number[]) : [0, 0, 0, 1]);
      return (
        <Row f={f} label={`${p.label ?? f.label} (deg)`} isDefault={isDefault} className="tl-vec">
          <VectorWidget {...p} aria={aria} shown={eulerFrom(shown)} others={others} valueOf={(s) => eulerFrom(s !== undefined ? s : f.default)} labels={['x', 'y', 'z']} euler />
        </Row>
      );
    }
    case 'color':
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <ColorWidget aria={aria} differs={differs} value={typeof shown === 'string' ? shown : '#ffffff'} onCommit={(v) => p.onEdit(p.path, v)} />
        </Row>
      );
    case 'asset': {
      // The project's assets of these kinds, paged from the index (a part slot: the parts of the object's model only).
      const q = assetPickerQuery(f, p.ctx.selfModel);
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          {q === null ? (
            <span className="tl-hint">needs a model</span>
          ) : (
            <RefPicker aria={aria} differs={differs} kinds={q.kinds} {...(q.partFor !== undefined ? { partFor: q.partFor } : {})} value={typeof shown === 'string' ? shown : ''} none={optional || f.nullable === true ? 'none' : null} onPick={(v) => (v === '' ? clear() : p.onEdit(p.path, v))} />
          )}
        </Row>
      );
    }
    case 'entity': {
      const sceneName = (id: string | undefined): string => p.ctx.scenes.find((s) => s.sceneId === id)?.name ?? '';
      const anyScene = f.type === 'entityRef' && f.anyScene === true;
      const options = entityChoices(f, p.ctx.entities, p.ctx.sceneId).map((e) => ({ value: e.id, label: anyScene && e.sceneId !== undefined ? `${e.name} (${sceneName(e.sceneId)})` : e.name }));
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <SelectWidget aria={aria} differs={differs} value={typeof shown === 'string' ? shown : ''} options={options} none={optional || f.nullable === true ? 'none' : null} onPick={(v) => (v === '' ? clear() : p.onEdit(p.path, v))} />
        </Row>
      );
    }
    case 'scene':
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <SelectWidget aria={aria} differs={differs} value={typeof shown === 'string' ? shown : ''} options={p.ctx.scenes.map((s) => ({ value: s.sceneId, label: s.name }))} none={optional ? 'none' : null} onPick={(v) => (v === '' ? clear() : p.onEdit(p.path, v))} />
        </Row>
      );
    case 'ref': {
      const target = f.type === 'ref' ? f.target : 'material';
      if (INDEX_REF_TARGETS.has(target)) {
        return (
          <Row f={f} label={p.label} isDefault={isDefault}>
            <RefPicker aria={aria} differs={differs} kinds={[target]} value={typeof shown === 'string' ? shown : ''} none={optional ? 'none' : null} onPick={(v) => (v === '' ? clear() : p.onEdit(p.path, v))} />
          </Row>
        );
      }
      // A controller parameter: picked from the parameters of the controller this component names.
      if (target === 'animatorParameter') {
        let controller: unknown;
        for (let l: Level | undefined = p.level; l !== undefined && controller === undefined; l = l.parent) controller = l.value['controller'];
        const types = f.type === 'ref' ? f.paramTypes : undefined;
        const params = typeof controller === 'string' ? p.ctx.animatorParameters?.[controller]?.filter((x) => types === undefined || (types as readonly string[]).includes(x.type)) : undefined;
        if (params !== undefined)
          return (
            <Row f={f} label={p.label} isDefault={isDefault}>
              <SelectWidget aria={aria} differs={differs} value={typeof shown === 'string' ? shown : ''} options={params.map((x) => ({ value: x.name, label: x.name }))} none={optional ? 'none' : null} onPick={(v) => (v === '' ? clear() : p.onEdit(p.path, v))} />
            </Row>
          );
      }
      const list = p.ctx.refs[target as 'material'];
      if (list === undefined) {
        return (
          <Row f={f} label={p.label} isDefault={isDefault}>
            <CommitField label={aria} title={f.tooltip} value={typeof shown === 'string' && !differs ? shown : ''} placeholder={differs ? DIFFERS_LABEL : undefined} onCommit={(raw) => (raw.trim() === '' ? clear() : p.onEdit(p.path, raw.trim()))} />
          </Row>
        );
      }
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <span className="tl-ref">
            <SelectWidget aria={aria} differs={differs} value={typeof shown === 'string' ? shown : ''} options={list.map((r) => ({ value: r.id, label: r.name }))} none={optional ? 'none' : null} onPick={(v) => (v === '' ? clear() : p.onEdit(p.path, v))} />
            <OpenItemButton kind={target} id={typeof shown === 'string' ? shown : ''} aria={aria} />
          </span>
        </Row>
      );
    }
    case 'signal':
    case 'text':
    case 'multiline': {
      // A socket's node is picked from its target's model nodes, a bone of this object from its own model's
      // (typed while they load or without a model).
      if (f.type === 'string' && (f.format === 'socketNode' || f.format === 'ownBone')) {
        const target = f.format === 'ownBone' ? p.ctx.selfId : p.level?.value['target'];
        const nodes = typeof target === 'string' ? p.ctx.modelNodes?.(target) : undefined;
        if (Array.isArray(nodes) && nodes.length > 0) {
          return (
            <Row f={f} label={p.label} isDefault={isDefault}>
              <SelectWidget aria={aria} differs={differs} value={typeof shown === 'string' ? shown : ''} options={nodes.map((n) => ({ value: n, label: n }))} none={null} onPick={(v) => (v === '' ? undefined : p.onEdit(p.path, v))} />
            </Row>
          );
        }
      }
      // What a sprite shows is picked from its sheet; it plays an animation or shows a frame, so one takes the other's place.
      if (f.type === 'string' && (f.format === 'spriteAnimation' || f.format === 'spriteFrame')) {
        const sheetId = p.level?.value['sheet'];
        return (
          <Row f={f} label={p.label} isDefault={isDefault}>
            <SpriteShownField
              of={f.format === 'spriteFrame' ? 'frame' : 'animation'}
              sheetId={typeof sheetId === 'string' ? sheetId : null}
              value={typeof shown === 'string' ? shown : ''}
              differs={differs}
              label={aria}
              onPick={(name) => (name === null ? clear() : p.onEdit(p.path.slice(0, -1), (was: Record<string, unknown>) => ({ ...was, animation: undefined, frame: undefined, [f.key]: name })))}
            />
          </Row>
        );
      }
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <CommitField
            label={aria}
            title={f.tooltip}
            multiline={kind === 'multiline'}
            value={typeof shown === 'string' && !differs ? shown : ''}
            placeholder={differs ? DIFFERS_LABEL : undefined}
            {...(kind === 'signal' ? { list: listId } : {})}
            onCommit={(raw) => {
              const t = kind === 'multiline' ? raw : raw.trim();
              if (t === '') return optional ? clear() : p.onFail(`${f.label}: a value is needed`);
              p.onEdit(p.path, t);
            }}
          />
          {kind === 'signal' && (
            <datalist id={listId}>
              {p.ctx.signals.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          )}
        </Row>
      );
    }
    case 'object':
      return <ObjectWidget {...p} aria={aria} />;
    case 'list':
      return <ListWidget {...p} aria={aria} />;
    case 'map':
      return <MapWidget {...p} aria={aria} />;
    case 'readonly':
      return (
        <Row f={f} label={p.label} isDefault={isDefault}>
          <span className="tl-desc__readonly" aria-label={aria}>
            {differs ? DIFFERS_LABEL : shown === undefined ? '—' : typeof shown === 'string' || typeof shown === 'number' || typeof shown === 'boolean' ? String(shown) : JSON.stringify(shown).slice(0, 240)}
          </span>
        </Row>
      );
  }
}

function ObjectWidget(p: RowProps & { aria: string }): JSX.Element {
  const f = p.f as ObjectFieldDescriptor;
  const has = (v: unknown): boolean => v !== undefined && v !== null;
  const present = has(p.value);
  const some = useOtherValues(p.component)(p.path).some((v) => has(v) !== present);
  const optional = f.required !== true;
  const expanded = present || p.expandAbsent?.includes(f.key) === true || !optional;
  return (
    <fieldset className={`tl-desc__object${present ? '' : ' is-default'}`} aria-label={p.aria} title={f.tooltip} data-field={f.key}>
      <legend className="tl-desc__legend">
        {p.label ?? f.label}
        {optional && present && (
          <button type="button" className="tl-btn tl-btn--small" aria-label={`remove ${p.aria}`} title={`Remove ${f.label.toLowerCase()} (back to the engine default)`} onClick={() => p.onEdit(p.path, undefined)}>
            ×
          </button>
        )}
        {optional && some && <span className="tl-inspector__hint"> {present ? 'not on every chosen object' : 'on some of the chosen objects'}</span>}
      </legend>
      {expanded ? (
        <ObjectFields desc={f} value={present ? (p.value as Record<string, unknown>) : {}} parent={p.level} path={p.path} component={p.component} ctx={p.ctx} onEdit={p.onEdit} onFail={p.onFail} />
      ) : (
        <div className="tl-desc__absent">
          <span className="tl-inspector__hint">none</span>
          <button
            type="button"
            className="tl-btn tl-btn--small"
            aria-label={`add ${p.aria}`}
            onClick={() => {
              const start = startValue(f, p.level, { scene: p.ctx.scenes.find((s) => s.sceneId !== p.ctx.sceneId)?.sceneId ?? p.ctx.scenes[0]?.sceneId });
              // An object that has the part keeps its own.
              p.onEdit(p.path, (v: unknown) => (has(v) ? v : start));
            }}
          >
            + add
          </button>
        </div>
      )}
      {f.rules !== undefined && expanded && <p className="tl-inspector__hint">{f.rules.join(' ')}</p>}
    </fieldset>
  );
}

function ListWidget(p: RowProps & { aria: string }): JSX.Element {
  const f = p.f;
  const others = useOtherValues(p.component)(p.path);
  if (f.type !== 'list') return <></>;
  const listOf = (v: unknown): readonly unknown[] => (Array.isArray(v) ? (v as unknown[]) : Array.isArray(f.default) ? (f.default as unknown[]) : []);
  const items = listOf(p.value);
  const lengthsDiffer = others.some((v) => listOf(v).length !== items.length);
  const max = f.length ?? f.maxItems ?? Infinity;
  const min = f.length ?? f.minItems ?? 0;
  // An edit replaces the whole list, made from the list stored when it is applied (one shown from its default is then
  // stored); a list too short for it, or already at its limit, stays as it is.
  const edit = (fits: (list: readonly unknown[]) => boolean, make: (list: readonly unknown[]) => unknown): void =>
    p.onEdit(p.path, (v: unknown) => (fits(listOf(v)) ? make(listOf(v)) : v));
  // A list of references (a HUD's documents) starts a new item at the first choice; a listed scene at the first scene.
  const fresh = (): unknown =>
    startValue(f.item, undefined, { scene: p.ctx.scenes[0]?.sceneId }) ??
    (f.item.type === 'ref' ? firstReference(f.item, p.ctx) : undefined) ??
    (items.length > 0 ? JSON.parse(JSON.stringify(items[items.length - 1])) : undefined);
  return (
    <div className="tl-desc__list" aria-label={p.aria} title={f.tooltip} data-field={f.key}>
      <div className="tl-field__label">
        {fieldLabel(f)} ({items.length}){lengthsDiffer && ' — the other chosen objects have more or fewer'}
      </div>
      {items.map((x, i) => (
        <div className="tl-desc__item" key={i}>
          <FieldRow {...p} f={f.item} value={x} path={[...p.path, i]} label={String(i + 1)} onEdit={(at, next) => edit((list) => i < list.length, (list) => setAt(list, at.slice(p.path.length), next))} />
          {items.length > min && (
            <button type="button" className="tl-btn tl-btn--small" aria-label={`remove ${p.aria} ${i + 1}`} onClick={() => edit((list) => i < list.length && list.length > min, (list) => list.filter((_, j) => j !== i))}>
              ×
            </button>
          )}
        </div>
      ))}
      {items.length < max && fresh() !== undefined && (
        <button type="button" className="tl-btn tl-btn--small" aria-label={`add ${p.aria}`} onClick={() => edit((list) => list.length < max, (list) => [...list, fresh()])}>
          + add
        </button>
      )}
    </div>
  );
}

/**
 * An object's starting animator parameter values — one row per
 * parameter of its controller (triggers start unset, so they have none),
 * showing the controller's default until the object sets its own.
 */
function AnimatorParametersWidget(p: RowProps & { aria: string; params: readonly { name: string; type: string; default?: number | boolean }[] }): JSX.Element {
  const stored = p.value !== null && typeof p.value === 'object' && !Array.isArray(p.value) ? (p.value as Record<string, unknown>) : {};
  const known = new Set(p.params.map((x) => x.name));
  const settable = p.params.filter((x) => x.type !== 'trigger');
  const othersAt = useOtherValues(p.component);
  return (
    <div className="tl-desc__list" aria-label={p.aria} title={p.f.tooltip} data-field={p.f.key}>
      <div className="tl-field__label">{fieldLabel(p.f)}</div>
      {settable.length === 0 && <span className="tl-inspector__hint">the controller has no parameters with a starting value</span>}
      {settable.map((param) => {
        const v = stored[param.name];
        const others = othersAt([...p.path, param.name]);
        const isDefault = v === undefined && others.every((x) => x === undefined);
        const aria = `${p.aria} ${param.name}`;
        const reset = !isDefault && (
          <button type="button" className="tl-btn tl-btn--small" aria-label={`reset ${aria}`} title="Back to the controller's default" onClick={() => p.onEdit([...p.path, param.name], undefined)}>
            ×
          </button>
        );
        if (param.type === 'bool') {
          const onOf = (x: unknown): boolean => (typeof x === 'boolean' ? x : param.default === true);
          return (
            <div className={`tl-desc__item${isDefault ? ' is-default' : ''}`} key={param.name}>
              <label className="tl-flag">
                <ValueCheckbox label={aria} checked={onOf(v)} differs={others.some((x) => onOf(x) !== onOf(v))} onChange={(on) => p.onEdit([...p.path, param.name], on)} />
                <span>{param.name}</span>
              </label>
              {reset}
            </div>
          );
        }
        const numberOf = (x: unknown): string => formatNumber(typeof x === 'number' ? x : typeof param.default === 'number' ? param.default : 0);
        const differs = others.some((x) => numberOf(x) !== numberOf(v));
        return (
          <div className={`tl-desc__row${isDefault ? ' is-default' : ''}`} key={param.name} data-field={param.name}>
            <span className="tl-field__label">
              {param.name} <span className="tl-inspector__hint">({param.type})</span>
            </span>
            <div className="tl-desc__control">
              <CommitField
                value={differs ? '' : numberOf(v)}
                placeholder={differs ? DIFFERS : undefined}
                label={aria}
                onCommit={(raw) => {
                  const n = Number(raw.trim());
                  if (raw.trim() === '' || !Number.isFinite(n) || Math.abs(n) > 1e6) return p.onFail(`${param.name}: a number within ±1000000`);
                  if (param.type === 'int' && !Number.isInteger(n)) return p.onFail(`${param.name}: a whole number`);
                  p.onEdit([...p.path, param.name], n);
                }}
              />
              {reset}
            </div>
          </div>
        );
      })}
      {Object.keys(stored)
        .filter((k) => !known.has(k))
        .map((k) => (
          <div className="tl-desc__item" key={k}>
            <span className="tl-inspector__hint">{k}: not a parameter of the controller</span>
            <button type="button" className="tl-btn tl-btn--small" aria-label={`remove ${p.aria} ${k}`} onClick={() => p.onEdit([...p.path, k], undefined)}>
              ×
            </button>
          </div>
        ))}
    </div>
  );
}

/**
 * An object's overrides of its effect's public parameters — one
 * row per public parameter, showing the effect's default until the object
 * sets its own (× resets it).
 */
function EffectParametersWidget(p: RowProps & { aria: string; params: readonly { key: string; type: string; default: number | number[] | string; label?: string }[] }): JSX.Element {
  const stored = p.value !== null && typeof p.value === 'object' && !Array.isArray(p.value) ? (p.value as Record<string, unknown>) : {};
  const known = new Set(p.params.map((x) => x.key));
  const othersAt = useOtherValues(p.component);
  return (
    <div className="tl-desc__list" aria-label={p.aria} title={p.f.tooltip} data-field={p.f.key}>
      <div className="tl-field__label">{fieldLabel(p.f)}</div>
      {p.params.length === 0 && <span className="tl-inspector__hint">the effect has no public parameters</span>}
      {p.params.map((param) => {
        const v = stored[param.key];
        const others = othersAt([...p.path, param.key]);
        const isDefault = v === undefined && others.every((x) => x === undefined);
        const textOf = (x: unknown): string => {
          const value = x === undefined ? param.default : x;
          return param.type === 'color' ? String(value) : Array.isArray(value) ? value.map((n) => formatNumber(Number(n))).join(', ') : formatNumber(Number(value));
        };
        const differs = others.some((x) => textOf(x) !== textOf(v));
        const aria = `${p.aria} ${param.key}`;
        const set = (next: unknown): void => p.onEdit([...p.path, param.key], next);
        return (
          <div className={`tl-desc__row${isDefault ? ' is-default' : ''}`} key={param.key} data-field={param.key}>
            <span className="tl-field__label">
              {param.label ?? param.key} <span className="tl-inspector__hint">({param.type})</span>
            </span>
            <div className="tl-desc__control">
              {param.type === 'color' ? (
                <>
                  <input type="color" aria-label={aria} value={textOf(v)} onChange={(e) => set(e.target.value.toLowerCase())} />
                  {differs && <span className="tl-inspector__hint">{DIFFERS_LABEL}</span>}
                </>
              ) : (
                <CommitField
                  value={differs ? '' : textOf(v)}
                  placeholder={differs ? DIFFERS : undefined}
                  label={aria}
                  onCommit={(raw) => {
                    const parts = raw.split(',').map((x) => Number(x.trim()));
                    const n = param.type === 'vec3' ? 3 : 1;
                    if (parts.length !== n || parts.some((x) => !Number.isFinite(x))) return p.onFail(`${param.key}: ${n === 1 ? 'a number' : 'three numbers, comma separated'}`);
                    set(n === 1 ? parts[0] : parts);
                  }}
                />
              )}
              {!isDefault && (
                <button type="button" className="tl-btn tl-btn--small" aria-label={`reset ${aria}`} title="Back to the effect's value" onClick={() => set(undefined)}>
                  ×
                </button>
              )}
            </div>
          </div>
        );
      })}
      {Object.keys(stored)
        .filter((k) => !known.has(k))
        .map((k) => (
          <div className="tl-desc__item" key={k}>
            <span className="tl-inspector__hint">{k}: not a public parameter of the effect</span>
            <button type="button" className="tl-btn tl-btn--small" aria-label={`remove ${p.aria} ${k}`} onClick={() => p.onEdit([...p.path, k], undefined)}>
              ×
            </button>
          </div>
        ))}
    </div>
  );
}

function MapWidget(p: RowProps & { aria: string }): JSX.Element {
  const f = p.f;
  const [key, setKey] = useState('');
  if (f.type !== 'map') return <></>;
  // An effect's parameter overrides come from its public parameters.
  if (f.value.type === 'json' && f.value.typedBy === 'effectParameter') {
    const effectId = p.level?.value['effectId'];
    const params = typeof effectId === 'string' ? p.ctx.effectParameters?.[effectId] : undefined;
    if (params !== undefined) return <EffectParametersWidget {...p} params={params} />;
  }
  // Cell metadata is edited by the project's cell fields, each value by its field's type.
  // An animator's starting values come from its controller's parameter list.
  if (f.keyRef === 'animatorParameter') {
    const controller = p.level?.value['controller'];
    const params = typeof controller === 'string' ? p.ctx.animatorParameters?.[controller] : undefined;
    if (params !== undefined) return <AnimatorParametersWidget {...p} params={params} />;
  }
  const entries = p.value !== null && typeof p.value === 'object' ? Object.entries(p.value as Record<string, unknown>) : [];
  const editable = widgetFor(f.value) !== 'readonly';
  // Asked while drawing: the project index answers an indexed kind's first item later, so it is known by the click.
  if (editable && f.value.type === 'ref') firstReference(f.value, p.ctx);
  return (
    <div className="tl-desc__list" aria-label={p.aria} title={f.tooltip} data-field={f.key}>
      <div className="tl-field__label">{fieldLabel(f)}</div>
      {entries.length === 0 && <span className="tl-inspector__hint">none</span>}
      {entries.map(([k, v]) => (
        <div className="tl-desc__item" key={k}>
          <FieldRow {...p} f={f.value} value={v} path={[...p.path, k]} label={k} />
          {editable && (
            <button type="button" className="tl-btn tl-btn--small" aria-label={`remove ${p.aria} ${k}`} onClick={() => p.onEdit([...p.path, k], undefined)}>
              ×
            </button>
          )}
        </div>
      ))}
      {editable && (
        <div className="tl-desc__item">
          <input className="tl-input" aria-label={`new ${p.aria} ${f.keyLabel.toLowerCase()}`} placeholder={f.keyLabel} value={key} onChange={(e) => setKey(e.target.value)} />
          <button
            type="button"
            className="tl-btn tl-btn--small"
            aria-label={`add ${p.aria}`}
            disabled={key.trim() === ''}
            onClick={() => {
              // A map of references (a block type's materials by slot) starts the new entry at the first choice, as a
              // list does: the entry's own picker then changes it (there is no picker before the entry exists).
              const v = startValue(f.value) ?? (f.value.type === 'ref' ? firstReference(f.value, p.ctx) : undefined);
              if (v === undefined) return p.onFail(`${f.label}: nothing to pick yet`);
              // An object that has the entry keeps its own.
              p.onEdit([...p.path, key.trim()], (own: unknown) => (own !== undefined ? own : v));
              setKey('');
            }}
          >
            + add
          </button>
        </div>
      )}
    </div>
  );
}

/** An object's applicable fields, grouped (fields without a group first). */
export function ObjectFields(p: {
  desc: ObjectFieldDescriptor;
  value: Record<string, unknown>;
  parent?: Level | undefined;
  path: FieldPath;
  component: string;
  ctx: FieldContext;
  onEdit: Edit;
  onFail: Fail;
  expandAbsent?: readonly string[];
  /** Keys shown elsewhere (a custom widget). */
  skip?: readonly string[];
}): JSX.Element {
  const level: Level = { desc: p.desc, value: p.value, ...(p.parent !== undefined ? { parent: p.parent } : {}) };
  const marks = useContext(FieldMarksContext);
  const fields = visibleFields(level).filter((f) => !(p.skip ?? []).includes(f.key));
  return (
    <>
      {groupFields(fields).map((g) => (
        <div className="tl-desc__group" key={g.group ?? ''} {...(g.group !== null ? { 'aria-label': `${fieldAria(p.component, p.path)} ${g.group}`.trim() } : {})}>
          {g.group !== null && <div className="tl-desc__group-title">{g.group}</div>}
          {g.fields.map((f) => {
            const path = [...p.path, f.key];
            const row = (
              <FieldRow
                key={f.key}
                f={f}
                value={p.value[f.key]}
                level={level}
                path={path}
                component={p.component}
                ctx={p.ctx}
                onEdit={p.onEdit}
                onFail={p.onFail}
                {...(p.expandAbsent !== undefined ? { expandAbsent: p.expandAbsent } : {})}
              />
            );
            if (marks === null || !marks.overridden(p.component, path)) return row;
            // An overridden field of a prefab copy: marked, and its right-click reverts it or applies it to the prefab.
            return (
              <div
                key={f.key}
                className="tl-desc__overridden"
                data-overridden={f.key}
                title="Overridden on this copy (right-click: Revert, Apply to prefab)"
                onContextMenu={(ev) => {
                  ev.preventDefault();
                  ev.stopPropagation();
                  marks.menu(p.component, path, { x: ev.clientX, y: ev.clientY });
                }}
              >
                {row}
              </div>
            );
          })}
        </div>
      ))}
    </>
  );
}

/**
 * One component's section: its title and tooltip, its fields, its custom
 * extension (descriptor-keyed: the capsule's "Fit to model", an exit's
 * editor…), a remove button and its own input errors.
 */
export function ComponentSection(p: {
  desc: ComponentDescriptor;
  value: Record<string, unknown>;
  ctx: FieldContext;
  onEdit: Edit;
  /** Remove the component (absent: not removable). */
  onRemove?: () => void;
  readOnly?: boolean;
  expandAbsent?: readonly string[];
  skip?: readonly string[];
  /** Replaces the generic fields. */
  body?: ReactNode;
  /** Shown after the fields. */
  extension?: ReactNode;
  /** Extra attributes on the section (tests, styling). */
  data?: Record<string, string>;
  className?: string;
  /** Which of several chosen objects the section edits (absent: every one). */
  scope?: string;
}): JSX.Element {
  const [error, setError] = useState<string | null>(null);
  const valueKey = JSON.stringify(p.value);
  useEffect(() => setError(null), [valueKey]);
  const desc = p.desc.value;
  const marks = useContext(FieldMarksContext);
  // A prefab copy that overrides anything of this component marks its title; a right-click there names the whole component.
  const overridden = marks !== null && marks.overridden(p.desc.name, []);
  return (
    <div className={`tl-inspector__section tl-desc__section${p.className !== undefined ? ` ${p.className}` : ''}${overridden ? ' is-overridden' : ''}`} aria-label={`${p.desc.name} component`} data-component={p.desc.name} {...Object.fromEntries(Object.entries(p.data ?? {}).map(([k, v]) => [`data-${k}`, v]))}>
      <div
        className="tl-desc__head"
        title={overridden ? `${p.desc.tooltip ?? ''}\nOverridden on this copy (right-click: Revert, Apply to prefab)`.trim() : p.desc.tooltip}
        {...(overridden ? { onContextMenu: (ev: { preventDefault(): void; clientX: number; clientY: number }) => { ev.preventDefault(); marks.menu(p.desc.name, [], { x: ev.clientX, y: ev.clientY }); } } : {})}
      >
        <span className="tl-panel__title">{p.desc.label}</span>
        {p.scope !== undefined && <span className="tl-inspector__hint" data-scope="">{p.scope}</span>}
        {p.onRemove !== undefined && (
          <button type="button" className="tl-btn tl-btn--small" aria-label={`remove ${p.desc.name}`} title={`Remove ${p.desc.label}`} onClick={p.onRemove}>
            remove
          </button>
        )}
      </div>
      {p.body ??
        (desc.type === 'object' ? (
          <ObjectFields
            desc={desc}
            value={p.value}
            path={[]}
            component={p.desc.name}
            ctx={p.ctx}
            onEdit={p.readOnly === true ? () => undefined : (path, next) => { setError(null); p.onEdit(path, next); }}
            onFail={setError}
            {...(p.expandAbsent !== undefined ? { expandAbsent: p.expandAbsent } : {})}
            {...(p.skip !== undefined ? { skip: p.skip } : {})}
          />
        ) : (
          <FieldRow f={desc} value={p.value} level={undefined} path={[]} component={p.desc.name} ctx={p.ctx} onEdit={(path, next) => { setError(null); p.onEdit(path, next); }} onFail={setError} />
        ))}
      {p.extension}
      {desc.type === 'object' && desc.fields.length === 0 && p.body === undefined && <p className="tl-inspector__hint">{desc.tooltip}</p>}
      {p.desc.rules !== undefined && <p className="tl-inspector__hint">{p.desc.rules.join(' ')}</p>}
      {error !== null && (
        <div className="tl-prop__error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/**
 * "+ Add component": every component by category, with its presets; those
 * that cannot be added are listed disabled with the reason. A component
 * whose add needs a choice (a model's asset, a script, a controller…) opens
 * a small form with those fields first.
 */
/** An extra "+ Add component" action (listed after its category's entries). */
export interface AddExtra {
  readonly id: string;
  readonly label: string;
  readonly category: ComponentDescriptor['category'];
  readonly enabled: boolean;
  readonly reason: string | null;
  readonly run: () => void;
}

export function AddComponent<E extends AddEntry>(p: {
  entries: readonly E[];
  components: readonly ComponentDescriptor[];
  ctx: FieldContext;
  /** Add an entry's component with its value, or the one picked. */
  onAdd: (entry: E, value: Record<string, unknown>) => void;
  extras?: readonly AddExtra[];
}): JSX.Element {
  const [picking, setPicking] = useState<{ entry: E; draft: Record<string, unknown> } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const categories = [...new Set(p.entries.map((e) => e.category))];
  const desc = picking !== null ? p.components.find((c) => c.name === picking.entry.component) : undefined;
  return (
    <div className="tl-inspector__section tl-desc__add">
      <select
        className="tl-input"
        aria-label="add component"
        value=""
        onChange={(e) => {
          const extra = p.extras?.find((x) => `extra:${x.id}` === e.target.value);
          if (extra !== undefined) {
            if (extra.enabled) extra.run();
            return;
          }
          const entry = p.entries.find((x) => x.id === e.target.value);
          if (entry === undefined || !entry.enabled) return;
          setError(null);
          const value = (entry.value ?? {}) as Record<string, unknown>;
          if (entry.pick.length > 0) setPicking({ entry, draft: JSON.parse(JSON.stringify(value)) as Record<string, unknown> });
          else {
            setPicking(null);
            p.onAdd(entry, value);
          }
        }}
      >
        <option value="">+ Add component…</option>
        {categories.map((cat) => (
          <optgroup key={cat} label={cat}>
            {p.entries
              .filter((e) => e.category === cat)
              .map((e) => (
                <option key={e.id} value={e.id} disabled={!e.enabled} title={e.reason ?? undefined}>
                  {e.enabled ? e.label : `${e.label} — ${e.reason}`}
                </option>
              ))}
            {(p.extras ?? [])
              .filter((x) => x.category === cat)
              .map((x) => (
                <option key={`extra:${x.id}`} value={`extra:${x.id}`} disabled={!x.enabled} title={x.reason ?? undefined}>
                  {x.enabled ? x.label : `${x.label} — ${x.reason}`}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
      {picking !== null && desc !== undefined && (
        <div className="tl-desc__pick" aria-label={`add ${desc.name}`}>
          <div className="tl-field__label">{desc.label}: choose {desc.add.kind === 'pick' ? desc.add.pick.map((x) => x.split('/').pop()).join(', ') : ''}</div>
          {(desc.add.kind === 'pick' ? desc.add.pick : []).map((pick) => {
            const path = pick.split('/');
            const f = pickField(desc.value, path);
            if (f === null) return null;
            return (
              <FieldRow
                key={pick}
                f={{ ...f, required: true } as FieldDescriptor}
                value={getAt(picking.draft, path)}
                level={undefined}
                path={path}
                component={desc.name}
                ctx={p.ctx}
                onEdit={(at, next) => setPicking({ entry: picking.entry, draft: setAt(picking.draft, at, next) as Record<string, unknown> })}
                onFail={setError}
              />
            );
          })}
          <div className="tl-inspector__modes">
            <button
              type="button"
              className="tl-btn"
              onClick={() => {
                const r = pickedValue(desc, picking.draft);
                if (!r.ok) return setError(`choose ${r.missing.join(', ')} first`);
                setPicking(null);
                p.onAdd(picking.entry, r.value);
              }}
            >
              Add
            </button>
            <button type="button" className="tl-btn" onClick={() => setPicking(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {error !== null && (
        <div className="tl-prop__error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}

/** The field a pick path names (object keys, `*` for a map value). */
function pickField(root: FieldDescriptor, path: readonly string[]): FieldDescriptor | null {
  let f: FieldDescriptor | undefined = root;
  for (const p of path) {
    if (f === undefined) return null;
    if (f.type === 'object') f = f.fields.find((x: FieldDescriptor) => x.key === p);
    else if (f.type === 'map') f = f.value;
    else return null;
  }
  return f ?? null;
}
