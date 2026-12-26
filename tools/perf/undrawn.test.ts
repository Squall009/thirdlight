import { afterEach, expect, it, vi } from 'vitest';

import { installDrawSwitch, switchDraws } from './undrawn';

afterEach(() => {
  vi.unstubAllGlobals();
  switchDraws(true);
});

it('keeps the draws of a pass from the card while the drawing is off, and nothing else of it', () => {
  const went: unknown[][] = [];
  class GPURenderPassEncoder {
    setPipeline(...a: unknown[]): void {
      went.push(['setPipeline', ...a]);
    }
    draw(...a: unknown[]): void {
      went.push(['draw', ...a]);
    }
    drawIndexedIndirect(...a: unknown[]): void {
      went.push(['drawIndexedIndirect', ...a]);
    }
  }
  vi.stubGlobal('GPURenderPassEncoder', GPURenderPassEncoder);
  installDrawSwitch();
  const pass = new GPURenderPassEncoder();
  const frame = (n: number): void => {
    pass.setPipeline(n);
    pass.draw(n, 1);
    pass.drawIndexedIndirect(n, 0);
  };
  frame(1);
  switchDraws(false);
  frame(2);
  switchDraws(true);
  frame(3);
  expect(went).toEqual([['setPipeline', 1], ['draw', 1, 1], ['drawIndexedIndirect', 1, 0], ['setPipeline', 2], ['setPipeline', 3], ['draw', 3, 1], ['drawIndexedIndirect', 3, 0]]);
});
