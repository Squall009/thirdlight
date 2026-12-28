/**
 * The quality presets as one table (Project Settings → Quality): every graphics setting of the engine's table against
 * every level of the project, the lowest first, with what each comes to there, and whether players may change it in
 * the engine's graphics menu.
 *
 * A setting a level leaves out follows its lighting tier, the project's own settings or the scene's look: it is shown
 * dimmed with the value that gives, and picking one makes it the level's own.
 */
import { useState, type JSX, type ReactNode } from 'react';
import type { EnvironmentConfig, GraphicsBase, GraphicsSetting, GraphicsValue, QualityLevelConfig } from '@thirdlight/project-model';
import { GRAPHICS_GROUPS, GRAPHICS_SETTINGS, graphicsText, graphicsValue, graphicsValueName, graphicsValueOf, levelSetsGraphics, qualityLevelsOf, sameGraphicsValue } from '@thirdlight/project-model/limits';
import { addLevel, editLevel, isOffered, moveLevel, removeLevel, setLevelGraphics, setOffered, withLevels } from '../../session/quality-presets';
import { CommitField } from '../CommitField';
import { ValueCheckbox } from '../ValueCheckbox';

interface Props {
  environment: EnvironmentConfig | null;
  /** What the project's own settings give where a level leaves a setting out. */
  base: GraphicsBase;
  onSave: (next: EnvironmentConfig) => void;
}

const nameOf = (l: QualityLevelConfig): string => l.name ?? l.id;

/** A choice of a cell that opens a box for a value none of the others is. */
const OTHER = 'other';

function Cell(p: { setting: GraphicsSetting; level: QualityLevelConfig; base: GraphicsBase; own: boolean; onSet: (value: GraphicsValue | undefined) => void }): JSX.Element {
  const { setting, level, own, onSet } = p;
  const { key, choices, range } = setting;
  const [typing, setTyping] = useState(false);
  const value = graphicsValue(key, level, p.base);
  const listed = choices.findIndex((c) => sameGraphicsValue(c.value, value));
  const label = `${setting.label} at ${nameOf(level)}`;
  return (
    <td className={`tl-presets__cell${own ? ' is-own' : ''}`}>
      <span>
        {typing && range !== undefined ? (
          <span onBlur={() => setTyping(false)}>
            <CommitField
              label={label}
              className="tl-input"
              title={`${range.min} to ${range.max}`}
              value={graphicsValueName(key, value)}
              onCommit={(text) => {
                const next = graphicsValueOf(key, text.trim());
                if (next !== undefined) onSet(next);
              }}
            />
          </span>
        ) : (
          <select
            className="tl-input"
            aria-label={label}
            value={listed < 0 ? '' : String(listed)}
            onChange={(e) => (e.target.value === OTHER ? setTyping(true) : onSet(choices[Number(e.target.value)]!.value))}
          >
            {listed < 0 && <option value="">{graphicsText(key, value)}</option>}
            {choices.map((c, i) => (
              <option key={c.label} value={String(i)}>
                {c.label}
              </option>
            ))}
            {range !== undefined && <option value={OTHER}>Other…</option>}
          </select>
        )}
        <span className="tl-presets__clear">
          {own && (
            <button type="button" aria-label={`clear ${label}`} title="Follow the lighting tier, the project's settings or the scene again" onClick={() => onSet(undefined)}>
              ×
            </button>
          )}
        </span>
      </span>
    </td>
  );
}

/** One preset's name over its column, its place among the others, and its removal. */
function LevelHead(p: { level: QualityLevelConfig; at: number; count: number; onRename: (name: string) => void; onMove: (by: -1 | 1) => void; onRemove: () => void }): JSX.Element {
  const name = nameOf(p.level);
  const tool = (label: string, sign: string, disabled: boolean, onClick: () => void): JSX.Element => (
    <button type="button" className="tl-btn tl-btn--small" aria-label={`${label}: ${name}`} title={label} disabled={disabled} onClick={onClick}>
      {sign}
    </button>
  );
  return (
    <th scope="col" data-level={p.level.id}>
      <CommitField label={`preset ${p.at + 1} name`} value={name} maxLength={64} title="The name players see" onCommit={p.onRename} />
      <span className="tl-presets__tools">
        {tool('Lower preset', '‹', p.at === 0, () => p.onMove(-1))}
        {tool('Higher preset', '›', p.at === p.count - 1, () => p.onMove(1))}
        {tool('Remove this preset', '×', p.count <= 1, p.onRemove)}
      </span>
    </th>
  );
}

export function QualityPresets({ environment: env, base, onSave }: Props): JSX.Element {
  const levels = qualityLevelsOf(env);
  const offered = (settings: readonly GraphicsSetting[], label: string): ReactNode => {
    const on = settings.filter((s) => isOffered(env, s.key)).length;
    return (
      <td className="tl-presets__offered">
        <ValueCheckbox label={label} checked={on > 0} differs={on > 0 && on < settings.length} onChange={(next) => onSave(setOffered(env, settings.map((s) => s.key), next))} />
      </td>
    );
  };
  return (
    <section aria-label="quality presets">
      <table className="tl-presets">
        <thead>
          <tr>
            <th scope="col">Setting</th>
            {levels.map((l, i) => (
              <LevelHead
                key={l.id}
                level={l}
                at={i}
                count={levels.length}
                onRename={(name) => onSave(editLevel(env, l.id, ({ name: _name, ...rest }) => (name.trim() === '' ? rest : { ...rest, name: name.trim() })))}
                onMove={(by) => onSave(moveLevel(env, l.id, by))}
                onRemove={() => onSave(removeLevel(env, l.id))}
              />
            ))}
            <th scope="col" title="Players change it in the engine's graphics menu, in a game that has a use for it">
              Players
              <br />
              change it
            </th>
            <th scope="col">What it does</th>
          </tr>
        </thead>
        {GRAPHICS_GROUPS.map((g) => {
          const settings = GRAPHICS_SETTINGS.filter((s) => s.group === g.id);
          return (
            <tbody key={g.id} aria-label={g.label}>
              <tr className="tl-presets__group">
                <th scope="rowgroup" colSpan={levels.length + 1}>
                  {g.label}
                </th>
                {offered(settings, `players change: ${g.label}`)}
                <td />
              </tr>
              {settings.map((s) => (
                <tr key={s.key} data-setting={s.key}>
                  <th scope="row">{s.label}</th>
                  {s.inLevel ? (
                    levels.map((l) => <Cell key={l.id} setting={s} level={l} base={base} own={levelSetsGraphics(s.key, l)} onSet={(v) => onSave(setLevelGraphics(env, l.id, s.key, v, base))} />)
                  ) : (
                    <td className="tl-presets__same" colSpan={levels.length}>
                      {graphicsText(s.key, graphicsValue(s.key, levels[0]!, base))} at every preset, until the player changes it
                    </td>
                  )}
                  {offered([s], `players change: ${s.label}`)}
                  <td className="tl-presets__help">{s.help}</td>
                </tr>
              ))}
            </tbody>
          );
        })}
      </table>
      <div className="tl-quality__actions">
        <button type="button" className="tl-btn" onClick={() => onSave(addLevel(env, base))}>
          + Preset
        </button>
        <button type="button" className="tl-btn" disabled={env?.qualityLevels === undefined} title="Remove the project's presets: the engine's Low, Medium and High again" onClick={() => onSave(withLevels(env, null))}>
          Use the engine&apos;s presets
        </button>
      </div>
    </section>
  );
}
