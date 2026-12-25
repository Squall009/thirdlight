/** Ctrl in the Scene view: a click for one object, a drag for a box of them. */
import { describe, expect, it } from 'vitest';

import { SelectTool } from './select-tool';

function rig(free = true) {
  const calls: unknown[] = [];
  const canvas = { parentElement: null } as unknown as HTMLElement;
  const tool = new SelectTool({ canvas: () => canvas, free: () => free, clicked: (e) => calls.push(['click', e.clientX, e.clientY]), boxed: (box, add) => calls.push(['box', box, add]) });
  return { tool, calls };
}

const at = (clientX: number, clientY: number, keys: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean } = { ctrlKey: true }): PointerEvent => ({ clientX, clientY, ctrlKey: false, metaKey: false, shiftKey: false, ...keys }) as unknown as PointerEvent;

describe('choosing with Ctrl held', () => {
  it('takes a press with Ctrl or Cmd, and only while clicks choose objects', () => {
    expect(rig().tool.pointerDown(at(5, 5))).toBe('capture');
    expect(rig().tool.pointerDown(at(5, 5, { metaKey: true }))).toBe('capture');
    expect(rig().tool.pointerDown(at(5, 5, { shiftKey: true }))).toBeNull();
    expect(rig(false).tool.pointerDown(at(5, 5))).toBeNull();
  });

  it('clicks where the pointer hardly moved, and draws a box where it did, whichever way', () => {
    const { tool, calls } = rig();
    tool.pointerDown(at(50, 50));
    expect(tool.pointerMove(at(51, 50))).toBe(true);
    expect(tool.pointerUp(at(51, 50))).toBe('stop');
    tool.pointerDown(at(50, 50));
    tool.pointerMove(at(10, 80));
    expect(tool.pointerUp(at(20, 90))).toBe('stop');
    tool.pointerDown(at(0, 0));
    tool.pointerMove(at(30, 30));
    tool.pointerUp(at(30, 30, { ctrlKey: true, shiftKey: true }));
    expect(calls).toEqual([
      ['click', 51, 50],
      ['box', { left: 20, top: 50, right: 50, bottom: 90 }, false],
      ['box', { left: 0, top: 0, right: 30, bottom: 30 }, true],
    ]);
  });

  it('draws a box for a drag that came back to where it began', () => {
    const { tool, calls } = rig();
    tool.pointerDown(at(50, 50));
    tool.pointerMove(at(90, 90));
    tool.pointerUp(at(50, 50));
    expect(calls).toEqual([['box', { left: 50, top: 50, right: 50, bottom: 50 }, false]]);
  });

  it('forgets a drag Esc ended, and leaves moves and releases that are not its own', () => {
    const { tool, calls } = rig();
    expect([tool.pointerMove(at(5, 5)), tool.pointerUp(at(5, 5)), tool.cancel()]).toEqual([false, null, false]);
    tool.pointerDown(at(0, 0));
    tool.pointerMove(at(40, 40));
    expect(tool.cancel()).toBe(true);
    expect(tool.pointerUp(at(40, 40))).toBeNull();
    expect(calls).toEqual([]);
  });
});
