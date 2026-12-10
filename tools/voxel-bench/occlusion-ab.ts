/**
 * What a bench keeps of a view to compare occlusion culling's paths at it (the depth pyramid's against none, one
 * Play each, `&occlusion=off`): the page's draws and triangles a frame over the profile's window, and the culler's
 * own facts (its path, what it tested and left out, its main-thread and compute time). Read from the profile's
 * counters and the adapter's diagnostics the page already gives; the benches only keep them beside each shot.
 */
import type { ProfileReport } from '@thirdlight/game-host';

/** The page's draw calls and triangles a frame over a profile's window (means and the largest; null: no frame counted). */
export interface FrameDraws {
  readonly frames: number;
  readonly drawCalls: number;
  readonly triangles: number;
  readonly drawCallsMax: number;
  readonly trianglesMax: number;
}

export function frameDraws(report: Pick<ProfileReport, 'counters'> | null): FrameDraws | null {
  const frames = report?.counters.frames ?? [];
  if (frames.length === 0) return null;
  let calls = 0;
  let tris = 0;
  let callsMax = 0;
  let trisMax = 0;
  for (const f of frames) {
    calls += f.drawCalls;
    tris += f.triangles;
    callsMax = Math.max(callsMax, f.drawCalls);
    trisMax = Math.max(trisMax, f.triangles);
  }
  return { frames: frames.length, drawCalls: Math.round(calls / frames.length), triangles: Math.round(tris / frames.length), drawCallsMax: callsMax, trianglesMax: trisMax };
}

/** The culler's facts at a view (null: the page has no culler). */
export interface OcclusionFacts {
  readonly path: string;
  readonly source: string;
  readonly setting: string;
  readonly occludees: number;
  readonly tested: number;
  readonly culled: number;
  readonly pass1Culled: number;
  readonly pass2Drawn: number;
  /** The second render's skipped subtrees, their draws and the scene's draws (null: one pass). */
  readonly secondSkipped: { readonly subtrees: number; readonly draws: number; readonly of: number } | null;
  readonly ms: number;
  readonly gpuMs: number | null;
  readonly pyramidFrames: number | null;
  /** The culled table's copies in view and drawn by the view (null: no table). */
  readonly copiesInView: number | null;
  readonly copiesDrawn: number | null;
}

/** The culler's facts from the adapter's diagnostics (`__tlVoxelPlay.adapterDiagnostics()`). */
export function occlusionFacts(diagnostics: Record<string, unknown> | null): OcclusionFacts | null {
  const o = diagnostics?.['occlusion'] as Record<string, unknown> | undefined | null;
  if (o === undefined || o === null) return null;
  const n = (v: unknown): number => (typeof v === 'number' ? v : 0);
  const copies = o['copies'] as { inView?: number; drawn?: number } | null | undefined;
  const pyramid = o['pyramid'] as { frames?: number } | null | undefined;
  return {
    path: String(o['path']),
    source: String(o['source']),
    setting: String(o['setting']),
    occludees: n(o['occludees']),
    tested: n(o['tested']),
    culled: n(o['culled']),
    pass1Culled: n(o['pass1Culled']),
    pass2Drawn: n(o['pass2Drawn']),
    secondSkipped: (o['secondSkipped'] as OcclusionFacts['secondSkipped'] | undefined) ?? null,
    ms: n(o['ms']),
    gpuMs: typeof o['gpuMs'] === 'number' ? o['gpuMs'] : null,
    pyramidFrames: pyramid === null || pyramid === undefined ? null : n(pyramid.frames),
    copiesInView: copies === null || copies === undefined ? null : n(copies.inView),
    copiesDrawn: copies === null || copies === undefined ? null : n(copies.drawn),
  };
}
