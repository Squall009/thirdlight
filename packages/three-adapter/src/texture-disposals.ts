import type * as THREE from 'three';

/** How often a texture was disposed: what holds its GPU texture binds it again after one. */
export interface DisposalCounter {
  count: number;
}

const disposals = new WeakMap<THREE.Texture, DisposalCounter>();

/** The counter of `t`'s disposals, or of its render target's where it is one's picture. */
export function textureDisposals(t: THREE.Texture): DisposalCounter {
  let c = disposals.get(t);
  if (c !== undefined) return c;
  c = { count: 0 };
  disposals.set(t, c);
  const target = (t as { renderTarget?: THREE.EventDispatcher<{ dispose: object }> | null }).renderTarget ?? null;
  const counter = c;
  const bump = (): void => {
    counter.count += 1;
  };
  if (target !== null) target.addEventListener('dispose', bump);
  else t.addEventListener('dispose', bump);
  return c;
}
