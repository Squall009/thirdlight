/** The Scene view's pointer: the right button's menu and flight beside the left one's clicks, and where the pointer is. */
import { describe, expect, it } from 'vitest';

import { ViewPointer, type ViewPointerHost } from './view-pointer';

/** What the view's canvas is told, and what its host was asked for. `flight`: what the right button's release was (null: no flight). */
function rig(o: { flight?: 'click' | 'flown'; mode?: boolean; voxel?: (picked: string | null) => Promise<string | null> | null } = {}) {
  const listeners = new Map<string, (e: never) => void>();
  const root = { addEventListener: (type: string, l: (e: never) => void) => void listeners.set(type, l), removeEventListener: (type: string) => void listeners.delete(type) };
  const asked: unknown[][] = [];
  let right = false;
  const pointer = new ViewPointer({
    root: () => root,
    tools: { router: { leave: () => undefined, pointerDown: () => false, pointerMove: () => false, pointerUp: () => false } },
    fly: {
      pointerDown: (e: { button: number }) => (right = e.button === 2),
      pointerMove: () => right,
      pointerUp: () => (right ? ((right = false), o.flight ?? 'click') : null),
      end: () => undefined,
    },
    menuAsked: (...a: unknown[]) => asked.push(['menu', ...a]),
    gizmo: () => ({ dragging: false, axis: null }),
    isolation: { active: o.mode === true },
    onlySelected: () => null,
    synced: new Map(),
    queries: { pick: () => 'box' },
    voxelPick: (_x: number, _y: number, picked: string | null) => o.voxel?.(picked) ?? null,
    picked: (...a: unknown[]) => asked.push(['picked', ...a]),
  } as unknown as ViewPointerHost);
  pointer.bindCanvas();
  const send = (type: string, e: Record<string, unknown> = {}): boolean => {
    let kept = false;
    listeners.get(type)!({ button: 0, clientX: 40, clientY: 30, shiftKey: false, ctrlKey: false, metaKey: false, ...e, stopImmediatePropagation: () => (kept = true) } as never);
    return kept;
  };
  const press = (button: number): boolean[] => [send('pointerdown', { button }), send('pointerup', { button })];
  return { pointer, asked, send, press };
}

describe('the right button over the Scene view', () => {
  it('asks for the menu of what is under it when only clicked; the orbit controls never hear of it', () => {
    const v = rig();
    expect(v.press(2)).toEqual([true, true]);
    expect(v.asked).toEqual([['menu', 40, 30, 'box']]);
    v.press(0);
    expect(v.asked[1]!.slice(0, 2)).toEqual(['picked', 'box']);
  });

  it("waits for the voxel worlds' answer: a building's own cells are its object", async () => {
    const v = rig({ voxel: () => Promise.resolve('house') });
    v.press(2);
    expect(v.asked).toEqual([]);
    await Promise.resolve();
    expect(v.asked).toEqual([['menu', 40, 30, 'house']]);
  });

  it('asks for none after a flight, or in an edit mode', () => {
    for (const v of [rig({ flight: 'flown' }), rig({ mode: true })]) {
      v.press(2);
      expect(v.asked).toEqual([]);
    }
  });
});

describe('where the pointer is', () => {
  it('is known while it is over the view, a flight included, and not once it left or the view went', () => {
    const { pointer, send } = rig();
    expect(pointer.over).toBeNull();
    send('pointermove', { clientX: 5, clientY: 6 });
    expect(pointer.over).toEqual({ x: 5, y: 6 });
    send('pointerdown', { button: 2 });
    send('pointermove', { clientX: 9, clientY: 6 });
    expect(pointer.over).toEqual({ x: 9, y: 6 });
    send('pointerleave');
    expect(pointer.over).toBeNull();
    send('pointermove');
    pointer.unbindCanvas();
    expect(pointer.over).toBeNull();
  });
});
