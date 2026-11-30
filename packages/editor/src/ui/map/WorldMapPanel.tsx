/**
 * The world map's panel over the Scene view while the map is open: a switch
 * a kind of marker with how many there are, a field to jump to a typed
 * place (`x, z` in metres), how the map is used, and the name of the marker
 * under the pointer beside it.
 */
import { useState, type JSX } from 'react';
import { MAP_MARKER_KINDS, type MapMarkerKind } from '../../viewport/world-map-markers';
import { parseMapPlace } from '../../viewport/world-map-pose';
import type { WorldMapModel } from './useWorldMap';

const KIND_LABEL: Readonly<Record<MapMarkerKind, string>> = { structure: 'Structures', water: 'Water bodies', fog: 'Fog bodies', prop: 'Stamped props', plants: 'Large plants (tiles read)' };

export function WorldMapPanel(p: { map: WorldMapModel }): JSX.Element | null {
  const { state } = p.map;
  const [place, setPlace] = useState('');
  if (!state.open) return null;
  const typed = parseMapPlace(place);
  return (
    <>
      <div className="tl-world-map" role="region" aria-label="world map">
        <div className="tl-world-map__title">Map</div>
        {MAP_MARKER_KINDS.map((k) => (
          <label key={k} className="tl-world-map__kind">
            <input type="checkbox" aria-label={`map ${KIND_LABEL[k]}`} checked={state.shown[k]} onChange={(e) => p.map.setShown(k, e.target.checked)} />
            <span className={`tl-world-map__swatch tl-world-map__swatch--${k}`} />
            {KIND_LABEL[k]} ({state.counts[k]})
          </label>
        ))}
        <form
          className="tl-world-map__go"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed !== null) p.map.goTo(typed[0], typed[1]);
          }}
        >
          <input aria-label="map go to x, z" placeholder="x, z (m)" value={place} onChange={(e) => setPlace(e.target.value)} />
          <button className="tl-btn tl-btn--small" type="submit" disabled={typed === null}>
            Go
          </button>
        </form>
        <div className="tl-world-map__hint">Drag to pan, wheel to zoom, click the ground to go there, click a marker to select it. M or Esc closes.</div>
        <button className="tl-btn tl-btn--small" onClick={() => p.map.toggle()}>
          Close map
        </button>
      </div>
      {state.hover !== null && (
        <div className="tl-world-map__label" style={{ left: state.hover.x + 12, top: state.hover.y + 12 }}>
          {state.hover.name}
        </div>
      )}
    </>
  );
}
