/**
 * The Scene view's voxel views as the editor's shell holds them: the View menu's Cut-away preview, the previews'
 * pin (P: the subject at the voxel point under the cursor) and the Voxels debug views (Regions, Walk graph, Roles),
 * told to the view whenever they change or the view is a new one. `?voxelViews=regions,walk,roles` and `?cutaway=1`
 * on the editor page turn them on from the start (a bench's, a link's). Nothing is saved.
 */
import { useEffect, useRef, useState } from 'react';
import { pageSearch } from '@thirdlight/three-adapter';
import type { Viewport } from '../../viewport/viewport';
import { voxelViewsFromUrl } from '../../viewport/scene-voxel-views';
import type { VoxelViewKind, VoxelViewsOn } from '../../voxel-world/scene-voxels-wire';

/** The page query turning the Cut-away preview on from the start (`?cutaway=1`). */
export const CUT_AWAY_URL_PARAM = 'cutaway';

export interface VoxelViewsModel {
  readonly views: VoxelViewsOn;
  toggleView(kind: VoxelViewKind): void;
  readonly cutAway: boolean;
  toggleCutAway(): void;
  /** Where the previews' subject is pinned (world metres; null: it follows the selection). */
  readonly pinned: readonly [number, number, number] | null;
  togglePin(): void;
}

export function useVoxelViews(viewportRef: { readonly current: Viewport | null }, setNotice: (text: string | null) => void): VoxelViewsModel {
  const [views, setViews] = useState<VoxelViewsOn>(() => voxelViewsFromUrl(pageSearch()));
  const [cutAway, setCutAway] = useState(() => new URLSearchParams(pageSearch()).get(CUT_AWAY_URL_PARAM) === '1');
  const [pinned, setPinned] = useState<readonly [number, number, number] | null>(null);
  const bound = useRef<{ viewport: Viewport; off: () => void } | null>(null);
  // The view is made after the first render (and again on a backend change): told everything whenever it is a new one.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs after every render on purpose: it binds only when the view is a new one
  useEffect(() => {
    const v = viewportRef.current;
    if (v === (bound.current?.viewport ?? null)) return;
    bound.current?.off();
    bound.current = v === null ? null : { viewport: v, off: v.views.listenPin(setPinned) };
    v?.views.setCutAway(cutAway);
    v?.views.setVoxelViews(views);
  });
  useEffect(() => () => bound.current?.off(), []);
  useEffect(() => viewportRef.current?.views.setCutAway(cutAway), [viewportRef, cutAway]);
  useEffect(() => viewportRef.current?.views.setVoxelViews(views), [viewportRef, views]);
  return {
    views,
    toggleView: (kind) => setViews((v) => ({ ...v, [kind]: !v[kind] })),
    cutAway,
    toggleCutAway: () => setCutAway((c) => !c),
    pinned,
    togglePin: () => void togglePreviewPin(viewportRef.current, setNotice),
  };
}

/** Pins the previews' subject at the voxel point under the cursor, or unpins it (a refusal is said in a notice). */
export async function togglePreviewPin(viewport: Viewport | null, setNotice: (text: string | null) => void): Promise<void> {
  const r = await viewport?.views.togglePin();
  if (r !== undefined && 'refused' in r) setNotice(`Preview pin: ${r.refused}.`);
}
