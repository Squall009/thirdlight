import type * as THREE from 'three';

/** How often a texture's GPU texture was exchanged with every bind group that names it. */
const EXCHANGES = Symbol('exchanges');
type Exchanged = THREE.Texture & { [EXCHANGES]?: number };

/** `t` has another version, and all who bind it have what came with it: its draws have nothing to do. */
export function exchanged(t: THREE.Texture): void {
  t.needsUpdate = true;
  (t as Exchanged)[EXCHANGES] = ((t as Exchanged)[EXCHANGES] ?? 0) + 1;
}

/** The version of `t` as its draws ask for it: another one says they are to bind or send it again. (Who copies its picture asks for `version`.) */
export const boundVersion = (t: THREE.Texture): number => t.version - ((t as Exchanged)[EXCHANGES] ?? 0);

/** How often a texture was disposed: what holds its GPU texture binds it again after one. */
export interface DisposalCounter {
  count: number;
}

/** On a texture: its counter (every material's maps are asked for theirs once a frame). */
const DISPOSALS = Symbol('disposals');
type Counted = THREE.Texture & { [DISPOSALS]?: DisposalCounter };

/** The counter of `t`'s disposals, or of its render target's where it is one's picture. */
export function textureDisposals(t: THREE.Texture): DisposalCounter {
  const held = (t as Counted)[DISPOSALS];
  if (held !== undefined) return held;
  const c: DisposalCounter = { count: 0 };
  (t as Counted)[DISPOSALS] = c;
  const target = (t as { renderTarget?: THREE.EventDispatcher<{ dispose: object }> | null }).renderTarget ?? null;
  const bump = (): void => {
    c.count += 1;
  };
  if (target !== null) target.addEventListener('dispose', bump);
  else t.addEventListener('dispose', bump);
  return c;
}
