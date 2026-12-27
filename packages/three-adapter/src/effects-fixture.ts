/** Effects written in a line each, a renderer that records what it computes, and a camera: what the effect player's tests share. */
import * as THREE from 'three/webgpu';

import type { EffectDefLike } from './effects-player';

export type Block = { type: string; data?: Record<string, unknown> };
export function graph(chains: Partial<Record<'spawn' | 'initialize' | 'update' | 'output', Block[]>>): EffectDefLike['systems'][number]['graph'] {
  const nodes: { id: string; type: string; position: [number, number]; data?: Record<string, unknown> }[] = ['spawn', 'initialize', 'update', 'output'].map((c) => ({ id: c, type: c, position: [0, 0] }));
  const edges: { id: string; from: { node: string; port: string }; to: { node: string; port: string } }[] = [];
  let n = 0;
  for (const [ctx, blocks] of Object.entries(chains)) {
    let prev = ctx;
    for (const b of blocks ?? []) {
      const id = `b${n++}`;
      nodes.push({ id, type: b.type, position: [0, 0], ...(b.data !== undefined ? { data: b.data } : {}) });
      edges.push({ id: `e${edges.length}`, from: { node: prev, port: 'then' }, to: { node: id, port: 'in' } });
      prev = id;
    }
  }
  return { nodes, edges } as never;
}
export const fx = (effectId: string, chains: Parameters<typeof graph>[0], o: { loop?: boolean; maxParticles?: number } = {}): EffectDefLike => ({
  effectId,
  name: effectId,
  duration: 1,
  loop: o.loop ?? false,
  seed: 1,
  bounds: { center: [0, 0, 0], size: [100, 100, 100] },
  systems: [{ systemId: 's', name: 'S', maxParticles: o.maxParticles ?? 100, space: 'world', graph: graph(chains) }],
});
/** A stub renderer: WebGL coordinates; records compute passes (the WebGPU executor's). */
export function stubRenderer(): { r: THREE.WebGPURenderer; computes: { node: unknown; count: number | null }[] } {
  const computes: { node: unknown; count: number | null }[] = [];
  const r = {
    coordinateSystem: THREE.WebGLCoordinateSystem,
    compute: (node: unknown, count: number | null = null) => void computes.push({ node, count }),
    getArrayBufferAsync: async () => new Int32Array([0]).buffer,
  } as unknown as THREE.WebGPURenderer;
  return { r, computes };
}
export const camera = (): THREE.PerspectiveCamera => {
  const c = new THREE.PerspectiveCamera(50, 1, 0.1, 500);
  c.position.set(0, 0, 20);
  c.lookAt(0, 0, 0);
  return c;
};
export const play = (effectId: string, handle: number, position: [number, number, number] = [0, 0, 0]) => ({ op: 'play' as const, effectId, handle, entityId: null, position, params: null, source: 'script' });
