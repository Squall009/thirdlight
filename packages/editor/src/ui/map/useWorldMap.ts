/**
 * The world map as the editor's shell holds it: the Scene view's map state
 * (open, the kinds shown, the counts, the marker under the pointer) followed
 * from the view, and the actions the View menu, the M key and the map's
 * panel take. Nothing is saved: the map is the view's camera.
 */
import { useEffect, useRef, useState } from 'react';
import type { Viewport } from '../../viewport/viewport';
import type { WorldMapState } from '../../viewport/world-map';
import { ALL_MAP_MARKERS, type MapMarkerKind } from '../../viewport/world-map-markers';

export interface WorldMapModel {
  readonly state: WorldMapState;
  /** Opens or closes the map (a refusal is said in a notice). */
  toggle(): void;
  setShown(kind: MapMarkerKind, on: boolean): void;
  goTo(x: number, z: number): void;
}

const CLOSED: WorldMapState = { open: false, refused: null, shown: ALL_MAP_MARKERS, counts: { structure: 0, water: 0, fog: 0, prop: 0, plants: 0 }, hover: null };

export function useWorldMap(viewportRef: { readonly current: Viewport | null }, setNotice: (text: string | null) => void): WorldMapModel {
  const [state, setState] = useState<WorldMapState>(CLOSED);
  const bound = useRef<{ viewport: Viewport; off: () => void } | null>(null);
  // The view is made after the first render (and again on a backend change): followed whenever it is a new one.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs after every render on purpose: it subscribes only when the view is a new one, so its state set happens once a view
  useEffect(() => {
    const v = viewportRef.current;
    if (v === (bound.current?.viewport ?? null)) return;
    bound.current?.off();
    bound.current = v === null ? null : { viewport: v, off: v.views.map.listen(setState) };
  });
  useEffect(() => () => bound.current?.off(), []);
  // A refusal (asked from the menu, the panel or the M key) is said where the editor says things.
  useEffect(() => {
    if (state.refused !== null) setNotice(`Map: ${state.refused}.`);
  }, [state, setNotice]);
  return {
    state,
    toggle: () => toggleWorldMap(viewportRef.current),
    setShown: (kind, on) => viewportRef.current?.views.map.setShown(kind, on),
    goTo: (x, z) => viewportRef.current?.views.map.goTo(x, z),
  };
}

/** Opens the view's map, or closes it when open (a refusal reaches the map's listeners). */
export function toggleWorldMap(viewport: Viewport | null): void {
  const map = viewport?.views.map;
  if (map !== undefined) map.set(!map.isOpen);
}
