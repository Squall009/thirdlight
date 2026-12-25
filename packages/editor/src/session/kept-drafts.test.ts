/** The edits not published yet that this browser keeps. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KEEP_DRAFT_AFTER_MS, KeptDrafts, type DraftForm } from './kept-drafts';

interface Note {
  readonly text: string;
  readonly published: string;
}

const NOTE: DraftForm<Note> = {
  edited: (d) => d.text !== d.published,
  read: (raw) => {
    const { text, published } = (raw ?? {}) as { text?: unknown; published?: unknown };
    return typeof text === 'string' && typeof published === 'string' ? { text, published } : null;
  },
};

function store(first: Record<string, string> = {}) {
  const held = new Map(Object.entries(first));
  const state = { writes: 0, full: false };
  const storage = {
    get length() {
      return held.size;
    },
    key: (i: number) => [...held.keys()][i] ?? null,
    getItem: (k: string) => held.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (state.full) throw new Error('the storage is full');
      state.writes += 1;
      held.set(k, v);
    },
    removeItem: (k: string) => void held.delete(k),
  };
  return { storage, held, state };
}

const open = (s: ReturnType<typeof store>, changed = () => undefined as void) => new KeptDrafts(s.storage, 'draft.one.', NOTE, changed);
const edit = (text: string): Note => ({ text, published: 'old' });

describe('edits not published yet', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('come back when the page opens again, each item its own', () => {
    const s = store();
    const first = open(s);
    first.set('a', edit('new'));
    first.set('b', edit('other'));
    vi.advanceTimersByTime(KEEP_DRAFT_AFTER_MS);
    const again = open(s);
    expect(again.get('a')).toEqual(edit('new'));
    expect(again.editedIds()).toEqual(['a', 'b']);
    expect(new KeptDrafts(s.storage, 'draft.two.', NOTE, () => undefined).editedIds()).toEqual([]);
  });

  it('are written while the typing goes on, once in a while and not at every key', () => {
    const s = store();
    const drafts = open(s);
    for (let i = 1; i <= 20; i += 1) {
      drafts.set('a', edit(`text ${i}`));
      vi.advanceTimersByTime(KEEP_DRAFT_AFTER_MS / 10);
    }
    expect(s.state.writes).toBe(2);
    expect(JSON.parse(s.held.get('draft.one.a')!)).toEqual(edit('text 20'));
  });

  it('are forgotten once published or taken back, and an item only opened keeps nothing', () => {
    const s = store();
    const drafts = open(s);
    drafts.set('b', edit('old'));
    drafts.set('a', edit('new'));
    drafts.keepNow();
    expect([...s.held.keys()]).toEqual(['draft.one.a']);
    drafts.set('a', { text: 'new', published: 'new' });
    expect(s.held.size).toBe(0);
    drafts.set('a', { text: 'newer', published: 'new' });
    drafts.set('a', { text: 'new', published: 'new' });
    vi.advanceTimersByTime(KEEP_DRAFT_AFTER_MS);
    expect(s.held.size).toBe(0);
  });

  it('say when an item becomes edited or is no longer, not at every edit', () => {
    let said = 0;
    const drafts = open(store(), () => void (said += 1));
    drafts.set('a', edit('old'));
    expect(said).toBe(0);
    drafts.set('a', edit('new'));
    drafts.set('a', edit('newer'));
    expect(said).toBe(1);
    drafts.set('a', edit('old'));
    expect(said).toBe(2);
  });

  it('that this browser cannot store are told apart, and stored once it can', () => {
    const s = store();
    const drafts = open(s);
    expect(drafts.keepNow()).toBe(true);
    s.state.full = true;
    drafts.set('a', edit('new'));
    expect(drafts.keepNow()).toBe(false);
    s.state.full = false;
    expect(drafts.keepNow()).toBe(true);
    expect(open(s).get('a')).toEqual(edit('new'));
    const nowhere = new KeptDrafts(null, 'draft.one.', NOTE, () => undefined);
    nowhere.set('a', edit('new'));
    expect(nowhere.keepNow()).toBe(false);
    expect(nowhere.get('a')).toEqual(edit('new'));
  });

  it('that cannot be read back are left out, and the rest comes back', () => {
    const s = store({ 'draft.one.a': '{"text":', 'draft.one.b': '{"text":1}', 'draft.one.c': JSON.stringify(edit('new')), other: 'x' });
    expect(open(s).editedIds()).toEqual(['c']);
  });
});
