/**
 * The Lighting window's far light: the bakes of the scene's voxel worlds' far view (one for the scene's own look, one
 * an environment preset), how old they are and what they lack, "Bake far light" and Clear. The run is
 * viewport/far-light-run.ts; its progress and message are the window's.
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import { farLightBehind, farLightSummary, type FarLightInfo } from '../viewport/far-light-run';
import type { ClientRef } from './shell/commands';

interface Props {
  clientRef: ClientRef;
  worlds: readonly string[];
  sceneId: string;
  presets: readonly { readonly presetId: string; readonly name: string }[];
  busy: boolean;
  onBake: (near: boolean) => void;
  onClear: () => Promise<void>;
}

/** How often (ms) the bakes are asked for while the window shows. */
const READ_MS = 5000;

export function FarLightSection(p: Props): JSX.Element {
  const [infos, setInfos] = useState<readonly FarLightInfo[] | null>(null);
  const [reads, setReads] = useState(0);
  /** The near light's tick (null: as the scene's bakes have it). */
  const [near, setNear] = useState<boolean | null>(null);
  const names = p.worlds.join('\n');
  useEffect(() => {
    let gone = false;
    const read = async (): Promise<void> => {
      const c = p.clientRef.current;
      if (c === null) return;
      const got = await Promise.all(names.split('\n').map((w) => c.farLight(w)));
      if (!gone) setInfos(got.filter((i): i is FarLightInfo => typeof i !== 'string'));
    };
    void read();
    const t = setInterval(() => void read(), READ_MS);
    return () => {
      gone = true;
      clearInterval(t);
    };
  }, [p.clientRef, names, p.busy, reads]);
  const summary = infos === null ? null : farLightSummary(infos, p.sceneId);
  const behind = infos === null || summary === null ? null : farLightBehind(infos, p.sceneId, p.presets.map((x) => ({ id: x.presetId, name: x.name })));
  const withNear = near ?? infos?.some((i) => i.manifest?.bakes.some((b) => b.sceneId === p.sceneId && b.near !== undefined)) ?? false;
  const made = infos?.flatMap((i) => i.manifest?.bakes ?? []).filter((b) => b.sceneId === p.sceneId).map((b) => b.createdAt).sort()[0];
  return (
    <section className="tl-lighting__far" aria-label="far light">
      <div className="tl-panel__subtitle">Far view of voxel worlds</div>
      <p className="tl-hint">Shadows and indirect light of everything past the near field, baked once for the scene&apos;s own look and once for each environment preset. Drawn at every quality level.</p>
      <div className="tl-lighting__status" aria-label="far light status">
        {infos === null ? 'Reading…' : summary === null ? 'No far light baked for this scene.' : `Far light from ${(made ?? '').replace('T', ' ').slice(0, 16)}: ${summary}.`}
        {behind !== null && <b className="tl-lighting__stale"> — {behind}; bake again</b>}
      </div>
      <label className="tl-field tl-field--check" title="Bakes the bounced light of near ground, walls and rooms as well, lamps included: right from the first picture, and traced again only where the game changes the world. Takes far longer and more disk.">
        <input type="checkbox" aria-label="bake near light" checked={withNear} disabled={p.busy} onChange={(e) => setNear(e.target.checked)} />
        <span>Near light too</span>
      </label>
      <div className="tl-lighting__actions">
        <button type="button" className="tl-button" disabled={p.busy} title="Show each look in turn, then bake the light of the far view for all of them (on this computer's processor, in the background)" onClick={() => p.onBake(withNear)}>
          Bake far light
        </button>
        <button type="button" className="tl-button" disabled={p.busy || summary === null} onClick={() => void p.onClear().then(() => setReads((n) => n + 1))}>
          Clear far light
        </button>
      </div>
    </section>
  );
}
