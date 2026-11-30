/**
 * Which objects the vertex paint editor offers itself for: what the Scene view
 * draws with paint (a placed model, an instance set, a spline), not generated
 * architecture, a retired format nothing draws, where paint would land on
 * nothing.
 */
import { describe, expect, it } from 'vitest';

import type { ProjectedEntity } from '../../session/projection';
import { vertexPaintMode } from './vertex-paint-mode';

const object = (components: Record<string, unknown>): ProjectedEntity => ({ components }) as unknown as ProjectedEntity;

describe('the vertex paint editor’s objects', () => {
  it('paints models, instance sets and splines, not generated architecture', () => {
    expect(vertexPaintMode.applies(object({ model: { assetId: 'a' } }))).toBe(true);
    expect(vertexPaintMode.applies(object({ instances: { count: 3 } }))).toBe(true);
    expect(vertexPaintMode.applies(object({ spline: { points: [] } }))).toBe(true);
    expect(vertexPaintMode.applies(object({ architecture: { elements: [] } }))).toBe(false);
    expect(vertexPaintMode.applies(object({ architecture: { elements: [] }, vertexPaint: { paths: [] } }))).toBe(false);
  });
});
