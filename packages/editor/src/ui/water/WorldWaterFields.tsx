/**
 * A voxel world's sea and water table in the Inspector, under the world
 * object's settings: each on or off, its level in metres (the ring over the
 * world object in the Scene view drags it too) and its liquid (a picker of
 * the project's liquid voxel materials). The sea is the open water joined
 * to the world's edge under its level; the water table fills ground the
 * game digs open under its level (in the editor only strokes made with its
 * preview on: the world mode's Sculpt rail). Each change is one
 * `setComponent` of the field it changes (`session/world-water.ts`).
 *
 * Browser-only (React).
 */
import { useState, type JSX } from 'react';

import type { NewWorldHost } from '../../session/voxel-world-create';
import { WORLD_WATER_KEYS, worldWaterOf, worldWaterPatch, worldWaterStart, type WorldWaterKey } from '../../session/world-water';
import type { StructureMaterialChoice } from '../../session/structure-shape';
import { CommitField } from '../CommitField';

const WORDS: Readonly<Record<WorldWaterKey, { readonly label: string; readonly hint: string }>> = Object.freeze({
  sea: { label: 'Sea', hint: 'Open water joined to the world’s edge under its level (never stored as cells). Ground under the level the sea does not reach stays dry; a breach the game digs fills from it.' },
  waterTable: { label: 'Water table', hint: 'Ground the game digs open under its level fills with its liquid; open cells the world already has (a dry lake bed, a cave) stay dry. In the editor only strokes made with its preview on (Sculpt rail).' },
});

export function WorldWaterFields(p: { entityId: string; component: Readonly<Record<string, unknown>>; heightM: number; liquids: readonly StructureMaterialChoice[]; host: NewWorldHost }): JSX.Element {
  const [problem, setProblem] = useState<string | null>(null);
  const send = (next: Record<string, unknown>): void => {
    setProblem(null);
    void p.host.command('setComponent', { entityId: p.entityId, component: 'voxelWorld', value: next }).then((r) => {
      if (!r.ok && r.code !== 'no_change') setProblem(`Water: ${r.message ?? r.code ?? 'refused'}`);
    });
  };
  return (
    <div className="tl-water" aria-label="world water">
      {WORLD_WATER_KEYS.map((key) => {
        const w = worldWaterOf(p.component, key);
        const known = w === null || p.liquids.some((m) => m.id === w.material);
        return (
          <div key={key} className="tl-water__row" data-world-water={key} data-on={w === null ? '0' : '1'}>
            <label className="tl-field" title={WORDS[key].hint}>
              <span className="tl-field__label">{WORDS[key].label}</span>
              <input
                type="checkbox"
                aria-label={`world ${key}`}
                checked={w !== null}
                onChange={(e) => {
                  if (!e.target.checked) return send(worldWaterPatch(key, null));
                  const start = worldWaterStart(p.heightM, p.liquids);
                  if (start === null) return setProblem('A sea or water table needs a liquid voxel material: make a material whose voxel use is liquid first.');
                  send(worldWaterPatch(key, start));
                }}
              />
            </label>
            {w !== null && (
              <>
                <label className="tl-field" title="Its surface's height in the scene (metres, on the half metre).">
                  <span className="tl-field__label">Level (m)</span>
                  <CommitField
                    className="tl-input"
                    label={`world ${key} level`}
                    type="number"
                    step={0.5}
                    value={String(w.level)}
                    onCommit={(raw) => {
                      const m = Number(raw);
                      if (!Number.isFinite(m)) return setProblem('The level is a number of metres.');
                      send(worldWaterPatch(key, { ...w, level: m }));
                    }}
                  />
                </label>
                <label className="tl-field" title="Its liquid voxel material.">
                  <span className="tl-field__label">Liquid</span>
                  <select className="tl-input" aria-label={`world ${key} liquid`} value={w.material} onChange={(e) => send(worldWaterPatch(key, { ...w, material: Number(e.target.value) }))}>
                    {!known && <option value={w.material}>voxel id {w.material} (no liquid material names it)</option>}
                    {p.liquids.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} · {m.id}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            )}
          </div>
        );
      })}
      {problem !== null && (
        <p className="tl-prop__error" role="alert" aria-label="world water refused">
          {problem}
        </p>
      )}
    </div>
  );
}
