import { describe, expect, it } from 'vitest';

import { SetBuffers } from './set-buffers';

interface Ref {
  readonly buffer: string;
  readonly paint?: { readonly copies: string; readonly meshes: readonly { readonly paint: string }[] };
}

function world() {
  const sets = new Map<string, Ref>();
  const modelPaint = new Map<string, readonly { readonly paint: string }[]>();
  const holds = new Set<{ readonly buffers: ReadonlySet<string> }>();
  const away = new Set<string>();
  let asked = 0;
  const b = new SetBuffers<Ref>({ sets, wants: (id) => (asked++, !away.has(id)), paintOf: (r) => r.paint as never, modelPaint, holds });
  return { sets, modelPaint, holds, away, b, asked: () => asked };
}

describe('the buffers sets read', () => {
  it('keeps what a wanted set, its paint, a painted model or a hold reads, and drops the rest', () => {
    const w = world();
    for (const d of ['set', 'copies', 'mesh', 'model', 'held', 'away', 'none']) w.b.set(d, new Float32Array(1));
    w.sets.set('a', { buffer: 'set', paint: { copies: 'copies', meshes: [{ paint: 'mesh' }] } });
    w.sets.set('far', { buffer: 'away' });
    w.away.add('far');
    w.modelPaint.set('m', [{ paint: 'model' }]);
    const hold = { buffers: new Set(['held']) };
    w.holds.add(hold);
    // The walk of all and the question of one agree on every buffer.
    const used = [...w.b.keys()].filter((d) => w.b.inUse(d));
    w.b.dropUnused();
    expect([...w.b.keys()]).toEqual(used);
    expect(used).toEqual(['set', 'copies', 'mesh', 'model', 'held']);
    w.holds.delete(hold);
    w.b.dropUnused();
    expect(w.b.has('held')).toBe(false);
  });

  it('asks each set once however many buffers there are', () => {
    const w = world();
    for (let i = 0; i < 200; i += 1) {
      w.sets.set(`s${i}`, { buffer: `b${i}` });
      w.b.set(`b${i}`, new Float32Array(1));
    }
    w.b.dropUnused();
    expect(w.asked()).toBe(200);
    expect(w.b.size).toBe(200);
  });
});
