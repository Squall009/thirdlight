/**
 * A layer for screens of the engine's own, over the project's documents and the engine's pause panel: they are UI
 * documents like a project's, drawn with what the project's are (its themes, pictures, fonts and sounds, and the
 * pad's keyboard).
 */
import type { UiDocument } from '@thirdlight/project-model';

import { styleNode, type HostDom, type HostDomNode } from './dom';
import { createUiLayer, type UiLayer, type UiLayerDeps } from './ui-layer';

export interface EngineLayerParts {
  readonly dom: HostDom;
  readonly container: HostDomNode;
  /** What the project's own documents are drawn with. */
  readonly drawn: Omit<UiLayerDeps, 'dom' | 'container' | 'documents' | 'queueEvent' | 'engineAction' | 'flowValues'>;
}

/** `name`: the attribute its place on the page is found by. */
export function createEngineLayer(parts: EngineLayerParts, name: string, documents: readonly UiDocument[], own: Pick<UiLayerDeps, 'queueEvent' | 'flowValues' | 'reference'>): UiLayer {
  const { dom, container, drawn } = parts;
  const place = dom.createElement('div');
  place.setAttribute?.(name, '');
  // What is in it takes the pointer itself.
  styleNode(place, 'position:fixed;inset:0;pointer-events:none;z-index:7');
  container.appendChild(place);
  const layer = createUiLayer({ ...drawn, dom, container: place, documents, engineAction: () => undefined, ...own });
  const end = layer.dispose.bind(layer);
  return Object.assign(layer, {
    dispose: () => {
      end();
      place.remove();
    },
  });
}
