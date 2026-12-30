import { describe, expect, it } from 'vitest';

import { nothingSet, setDraw, type DrawnWith, type PassEncoder } from './recorded-draw';

/** A pass that writes down what vertex buffer is set where, and from which byte on. */
function written(): { pass: PassEncoder; vertices: string[] } {
  const vertices: string[] = [];
  const pass = {
    setPipeline: () => undefined,
    setBindGroup: () => undefined,
    setIndexBuffer: () => undefined,
    setVertexBuffer: (i: number, b: { name: string }, from = 0) => vertices.push(`${i}: ${b.name} from ${from}`),
  } as unknown as PassEncoder;
  return { pass, vertices };
}

describe('the vertex buffers of draws made after each other', () => {
  const own = { name: 'positions' };
  const copies = { name: 'copies' };
  const drawn: DrawnWith = { pipeline: {}, index: null, vertices: [own, own] };

  it('are set once where the next draw reads the same', () => {
    const { pass, vertices } = written();
    const sets = nothingSet();
    setDraw(pass, sets, drawn, [], 1, copies);
    setDraw(pass, sets, drawn, [], 1, copies);
    expect(vertices).toEqual(['0: positions from 0', '1: copies from 0']);
  });

  it('are set again after one that read the shared copies from a place of its own', () => {
    const { pass, vertices } = written();
    const sets = nothingSet();
    setDraw(pass, sets, drawn, [], 1, copies, 640);
    // From the start, and from another place: neither may read where the first did.
    setDraw(pass, sets, drawn, [], 1, copies);
    setDraw(pass, sets, drawn, [], 1, copies, 128);
    expect(vertices).toEqual(['0: positions from 0', '1: copies from 640', '1: copies from 0', '1: copies from 128']);
  });
});
