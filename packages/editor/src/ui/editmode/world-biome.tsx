/**
 * The world editor's biome controls: the Rules rail's "Biome here" section
 * (the biome a world's biome layer gives the held point, the rule that won
 * and why each earlier one did not, read from the backend's fold job) and
 * the Layers panel's biome picker (what a biome layer's brush paints into
 * its map).
 *
 * The probe is read for a held point only: each read is a fold of the
 * chunk column on the backend.
 *
 * Browser-only (React).
 */
import { useEffect, useMemo, useState, type JSX } from 'react';
import type { BiomeDef, MaterialDef } from '@thirdlight/project-model';

import type { VoxelBrushTools } from '../shell/useVoxelBrush';
import { biomeProbeColumn, biomeRulesText, type BiomeProbeRead } from '../../session/biome-rules';
import { Section } from './controls';

/** The Rules rail's biome section for the held point (nothing drawn while no point is held). */
export function BiomeHereSection({ tools, world, at, held, materials }: { tools: VoxelBrushTools; world: string | null; at: readonly [number, number, number] | null; held: boolean; materials: readonly MaterialDef[] }): JSX.Element | null {
  const [read, setRead] = useState<BiomeProbeRead | null>(null);
  const col = at === null || !held ? null : biomeProbeColumn(at[0], at[2]);
  const key = world === null || col === null ? null : `${world}|${col.x}|${col.z}`;
  const { biomeProbe, strokes } = tools;
  useEffect(() => {
    setRead(null);
    if (key === null || world === null || col === null) return;
    let live = true;
    void biomeProbe(world, col.x, col.z).then((r) => {
      if (live) setRead(r);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names the world and column; read again after each stroke
  }, [key, biomeProbe, strokes]);
  const answer = useMemo(() => (read === null ? null : biomeRulesText(read, tools.biomes, materials)), [read, tools.biomes, materials]);
  if (world === null || !held) return null;
  return (
    <Section title="Biome here" aside={<span className="tl-sec__note">{answer?.biome ?? ''}</span>}>
      <div aria-label="biome at the held point" data-biome-probe={read === null ? '' : JSON.stringify({ x: read.x, z: read.z, biome: read.biome, won: read.probe?.won ?? null, material: read.probe?.material ?? 0 })}>
        {answer === null ? (
          <p className="tl-hint">Reading the biome layer here…</p>
        ) : (
          <>
            <p className="tl-hint">{answer.note}</p>
            {answer.rules.length > 0 && (
              <ul className="tl-world-rules" aria-label="biome rules at the held point">
                {answer.rules.map((r) => (
                  <li key={r.index} className={`tl-world-rules__species${r.won ? ' is-growing' : ''}`} data-won={r.won ? '1' : '0'}>
                    <b>
                      {r.won ? '✓' : '✗'} {r.index + 1}.
                    </b>{' '}
                    {r.text}
                  </li>
                ))}
              </ul>
            )}
            {answer.biome !== null && <p className="tl-hint">A biome's rules are edited on its card (Project → Biomes); where each biome lies is painted with the Paint rail on the biome layer.</p>}
          </>
        )}
      </div>
    </Section>
  );
}

/** The biome a biome layer's brush paints: the project's biomes, as a list. */
export function BiomePicker({ biomes, value, onChange }: { biomes: readonly BiomeDef[]; value: string | null; onChange(id: string | null): void }): JSX.Element {
  if (biomes.length === 0) return <p className="tl-hint">The project has no biomes yet: make one (Project → Biomes) to paint it here.</p>;
  return (
    <label className="tl-field" title="The biome the brush paints into the layer's map (a biome the layer lacks is added to it on the first stroke).">
      <span className="tl-field__label">biome</span>
      <select className="tl-input" aria-label="biome the brush paints" value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}>
        <option value="">(pick one)</option>
        {biomes.map((b) => (
          <option key={b.biomeId} value={b.biomeId}>
            {b.name}
          </option>
        ))}
      </select>
    </label>
  );
}
