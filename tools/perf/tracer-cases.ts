/**
 * The tracer run's model case (tracer-run.ts): a field of imported static
 * models (the starter character and generated props) traced by their
 * distance-field bricks, built here as an import builds them. (Its district
 * of generated buildings went with generated architecture.)
 */
import { mulberry32 } from '@thirdlight/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { buildDistanceBricks, encodeDistanceBricks, readModelGeometry, type DistanceBricks } from '@thirdlight/project-model';

import { sceneView, traceRayCpu } from '../../packages/three-adapter/src/tracer-cpu';
import { TRACE_BRICKS, packTraceScene, worldToLocalOf } from '../../packages/three-adapter/src/tracer-scene';
import { traceModelInstancesOf } from '../../packages/three-adapter/src/tracer-sources';
import { REPO } from './backend';
import type { RaySource, TracerCaseSource } from './tracer-run';
import { propGlb } from './village-assets';

type V3 = [number, number, number];

/** A model's bricks as the import makes them, with what it took. */
function bricksOf(name: string, glb: Uint8Array): DistanceBricks {
  const g = readModelGeometry(glb);
  if (!g.ok) throw new Error(`tracer: ${name}: ${g.message}`);
  const t0 = performance.now();
  const b = buildDistanceBricks(g.geometry);
  const ms = performance.now() - t0;
  const tris = g.geometry.primitives.filter((p) => !p.collision && !p.higherLod && !p.occluder).reduce((n, p) => n + p.triangles.length, 0);
  const sets = b.sets.map((s) => `${s.piece || 'whole'} ${s.dims.join('×')} bricks of ${(s.voxel * 100).toFixed(1)} cm, ${s.samples.length / 729} filled`).join('; ');
  console.log(`tracer: bricks of ${name} (${tris} triangles): ${sets}; ${encodeDistanceBricks(b).byteLength} B, made in ${ms.toFixed(0)} ms`);
  return b;
}

/** 400 placed models (four kinds, rotated and scaled) on a 100 m square; sources found on their surfaces by tracing in to them. */
function modelField(): TracerCaseSource {
  const kinds = [
    bricksOf('character.glb', new Uint8Array(readFileSync(join(REPO, 'templates', 'starter', 'assets', 'Character.glb')))),
    bricksOf('prop (3 parts, 48 × 32)', new Uint8Array(propGlb(11, { parts: 3, rings: 48, sides: 32, textureSize: 0 }))),
    bricksOf('prop (1 part, 24 × 16)', new Uint8Array(propGlb(12, { parts: 1, rings: 24, sides: 16, textureSize: 0 }))),
    bricksOf('prop (2 parts, 32 × 24)', new Uint8Array(propGlb(13, { parts: 2, rings: 32, sides: 24, textureSize: 0 }))),
  ];
  const r = mulberry32(8);
  const instances = [];
  const sources: RaySource[] = [];
  const probes: { pos: number[]; ext: number }[] = [];
  for (let i = 0; i < 400; i += 1) {
    const b = kinds[i % kinds.length]!;
    const pos = [(i % 20) * 5 - 50 + r(), 0, Math.floor(i / 20) * 5 - 50 + r()];
    const a = r() * Math.PI;
    const s = 0.8 + r() * 1.6;
    const toLocal = worldToLocalOf(pos, [0, Math.sin(a / 2), 0, Math.cos(a / 2)], [s, s, s]);
    instances.push(...traceModelInstancesOf(b, toLocal));
    probes.push({ pos, ext: Math.max(...b.sets[0]!.dims) * 8 * b.sets[0]!.voxel * s });
  }
  // Texels on the models' surfaces: probe rays from round each model in to it, kept where they hit.
  const view = sceneView(packTraceScene({ bricks: instances }));
  for (const { pos, ext } of probes) {
    for (let k = 0; k < 64; k += 1) {
      const ang = r() * Math.PI * 2;
      const o: V3 = [pos[0]! + Math.cos(ang) * ext, pos[1]! + r() * ext * 0.7, pos[2]! + Math.sin(ang) * ext];
      const d: V3 = [-Math.cos(ang), -0.1, -Math.sin(ang)];
      const l = Math.hypot(...d);
      const hit = traceRayCpu(view, o, [d[0] / l, d[1] / l, d[2] / l], 0, ext * 2);
      if (hit.kind !== TRACE_BRICKS) continue;
      sources.push({ p: [o[0] + (d[0] / l) * hit.t, o[1] + (d[1] / l) * hit.t, o[2] + (d[2] / l) * hit.t], n: hit.normal, kind: TRACE_BRICKS });
    }
  }
  return { name: 'bricks', scene: { bricks: instances }, sources };
}

export function extraTracerCases(): TracerCaseSource[] {
  return [modelField()];
}
