/**
 * The engine's graphics menu over a running game: `graphics-menu`, drawn by a layer of its own above the project's
 * documents. A player finds it in the engine's pause panel, and a project opens it with the `graphics` action of a
 * button of its own.
 */
import { createEngineLayer, type EngineLayerParts } from './engine-layer';
import type { GraphicsConfig } from './graphics';
import { GraphicsMenu, type GraphicsMenuDeps } from './graphics-menu';
import { graphicsDocuments, graphicsLayout, graphicsReference } from './graphics-menu-docs';
import { pageUiView } from './ui-layer';

export interface HostGraphicsParts extends EngineLayerParts, Pick<GraphicsMenuDeps, 'graphics' | 'cost' | 'turned'> {
  readonly config: GraphicsConfig;
}

export function createHostGraphics(parts: HostGraphicsParts): GraphicsMenu {
  const { graphics, config, cost, turned, drawn } = parts;
  return new GraphicsMenu({
    layer: (hooks) =>
      createEngineLayer(parts, 'data-tl-graphics', graphicsDocuments(config.levels.length, drawn.themes), {
        ...hooks,
        reference: (own, height, view) => graphicsReference(graphicsLayout(view), own, height, view),
      }),
    graphics,
    config,
    cost,
    view: () => drawn.viewport?.() ?? pageUiView(),
    turned,
  });
}
