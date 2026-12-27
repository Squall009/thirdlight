/**
 * The project UI of a game with several players: which values and documents
 * are one player's and which are everybody's, whom an event reaches, and what
 * the host is told of each of them.
 */
import { describe, expect, it } from 'vitest';

import { applyUiOutputToModel, mergeUiOutput, readUiOver, type UiOutput } from './index';
import { GameUi } from './player-ui';

const ROWS = [
  { uiDocumentId: 'hud', layer: 0, modal: false, perPlayer: true as const },
  { uiDocumentId: 'hint', layer: 5, modal: false, perPlayer: true as const },
  { uiDocumentId: 'talk', layer: 0, modal: true },
];

/** A game of these players; `as(slot)` runs a call as a script on that player's character makes it (null: any other script). */
function game(slots: readonly number[]) {
  let calling: number | undefined;
  let here = slots;
  const players = { list: slots.map((slot) => ({ slot, id: `local-${slot}` })), here: () => here, calling: () => calling };
  const ui = new GameUi(ROWS, players);
  return {
    ui,
    as: <T>(slot: number | null, call: (ui: ReturnType<GameUi['mine']>) => T): T => {
      calling = slot ?? undefined;
      try {
        return call(ui.mine());
      } finally {
        calling = undefined;
      }
    },
    come: (slot: number, id = `local-${slot}`) => {
      players.list = [...players.list, { slot, id }].sort((a, b) => a.slot - b.slot);
      here = [...here, slot];
    },
    go: (slot: number) => {
      players.list = players.list.filter((p) => p.slot !== slot);
      here = here.filter((s) => s !== slot);
    },
  };
}

/** What a page has after each output, as the host keeps it. */
function page() {
  let all: Record<string, unknown> = {};
  let shown: readonly string[] = [];
  const own = new Map<number, { model: Record<string, unknown>; shown: readonly string[] }>();
  return {
    take: (out: UiOutput | null) => {
      if (out === null) return;
      if (out.reset === true) own.clear();
      all = applyUiOutputToModel(all, out);
      shown = out.shown?.map((s) => s.doc) ?? shown;
      for (const p of out.players ?? []) {
        if (p.gone === true) own.delete(p.slot);
        else own.set(p.slot, { model: applyUiOutputToModel(own.get(p.slot)?.model ?? {}, p), shown: p.shown?.map((s) => s.doc) ?? own.get(p.slot)?.shown ?? [] });
      }
    },
    read: (slot: number, path: string) => readUiOver([own.get(slot)?.model ?? {}, all], path.split('.')),
    shown: (slot: number) => own.get(slot)?.shown ?? null,
    everybodys: () => shown,
  };
}

describe('the UI of several players', () => {
  it('keeps what a script on a player\'s character publishes for that player, over what is everybody\'s', () => {
    const g = game([1, 2]);
    const p = page();
    g.as(null, (ui) => ui.set('hud', { found: 5, note: 'go' }));
    g.as(1, (ui) => ui.set('hud.hp', 80));
    g.as(2, (ui) => ui.set('hud.hp', 60));
    g.as(2, (ui) => ui.set('hud.note', 'yours'));
    expect([1, 2].map((s) => g.as(s, (ui) => [ui.get('hud.hp'), ui.get('hud.found'), ui.get('hud.note')]))).toEqual([[80, 5, 'go'], [60, 5, 'yours']]);
    expect(g.as(2, (ui) => ui.get('hud'))).toEqual({ found: 5, note: 'yours', hp: 60 });
    // Nobody's script reads the first of them who has one, as a game for one player would.
    expect(g.as(null, (ui) => [ui.get('hud.hp'), ui.get('hud.note'), ui.get('hud.no')])).toEqual([80, 'yours', null]);
    p.take(g.ui.takeOutput());
    expect([p.read(1, 'hud.hp'), p.read(2, 'hud.hp'), p.read(1, 'hud.note'), p.read(2, 'hud.note'), p.read(2, 'hud.found')]).toEqual([80, 60, 'go', 'yours', 5]);
    // A player's script takes away what is that player's.
    expect(g.as(2, (ui) => [ui.clear('hud.note'), ui.clear('hud.found'), ui.get('hud.note')])).toEqual([true, false, 'go']);
    // Each other's by the player: the same values.
    g.ui.controlOf(1).set('hud.note', 'first');
    expect([g.ui.controlOf(1).get('hud.note'), g.as(1, (ui) => ui.get('hud.note')), g.as(2, (ui) => ui.get('hud.note'))]).toEqual(['first', 'first', 'go']);
  });

  it('gives a value set for everybody to everybody: whoever set it last is read', () => {
    const g = game([1, 2]);
    const p = page();
    g.as(1, (ui) => ui.set('hud', { hp: 80, bag: ['a', 'b'] }));
    g.as(2, (ui) => ui.set('hud.hp', 60));
    p.take(g.ui.takeOutput());
    g.as(null, (ui) => ui.set('hud.hp', 100));
    expect([1, 2].map((s) => g.as(s, (ui) => ui.get('hud.hp')))).toEqual([100, 100]);
    // Inside a list of somebody's own the other items stay theirs.
    g.as(null, (ui) => ui.set('hud.bag', ['x', 'x', 'x']));
    g.as(1, (ui) => ui.set('hud.bag', ['a', 'b']));
    g.as(null, (ui) => ui.set('hud.bag.1', 'c'));
    expect([1, 2].map((s) => g.as(s, (ui) => ui.get('hud.bag')))).toEqual([['a', 'c'], ['x', 'c', 'x']]);
    p.take(g.ui.takeOutput());
    expect([1, 2].map((s) => [p.read(s, 'hud.hp'), p.read(s, 'hud.bag')])).toEqual([[100, ['a', 'c']], [100, ['x', 'c', 'x']]]);
    g.as(2, (ui) => ui.set('hud.hp', 99));
    expect(g.as(null, (ui) => ui.clear('hud'))).toBe(true);
    expect([1, 2].map((s) => g.as(s, (ui) => ui.get('hud')))).toEqual([null, null]);
  });

  it('shows a player\'s document to that player alone, and one that is there once to all', () => {
    const g = game([1, 2]);
    const p = page();
    g.as(null, (ui) => ui.show('hud'));
    g.as(2, (ui) => ui.show('hint'));
    expect(g.as(1, (ui) => ui.show('talk'))).toBe(true);
    p.take(g.ui.takeOutput());
    expect([p.shown(1), p.shown(2), p.everybodys()]).toEqual([['hud'], ['hud', 'hint'], ['hud', 'talk']]);
    expect([1, 2, null].map((s) => g.as(s, (ui) => [ui.isShown('hud'), ui.isShown('hint'), ui.isShown('talk')]))).toEqual([[true, false, true], [true, true, true], [true, true, true]]);
    // One of them puts it away; shown to everybody again it is back.
    expect(g.as(1, (ui) => [ui.hide('hud'), ui.hide('hud'), ui.isShown('hud')])).toEqual([true, false, false]);
    p.take(g.ui.takeOutput());
    expect([p.shown(1), p.shown(2)]).toEqual([[], ['hud', 'hint']]);
    g.as(null, (ui) => ui.show('hud'));
    p.take(g.ui.takeOutput());
    expect([p.shown(1), p.shown(2)]).toEqual([['hud'], ['hud', 'hint']]);
    // Hidden for everybody it is hidden for whoever was shown it alone, too.
    expect(g.as(null, (ui) => [ui.hide('hint'), ui.hide('hint')])).toEqual([true, false]);
    expect(g.as(2, (ui) => ui.isShown('hint'))).toBe(false);
    // Which lies above follows the order they were shown in, whoever showed them.
    g.as(1, (ui) => ui.show('hint', { layer: 0 }));
    g.as(null, (ui) => ui.hide('hud'));
    g.as(null, (ui) => ui.show('hud'));
    p.take(g.ui.takeOutput());
    expect(p.shown(1)).toEqual(['hint', 'hud']);
  });

  it('takes a document\'s events to its player and to scripts that are nobody\'s', () => {
    const g = game([1, 2]);
    const click = (doc: string, player?: number): any => ({ kind: 'click', doc, widget: 'b', name: `${doc}-${player ?? 'all'}`, ...(player !== undefined ? { player, own: true } : {}) });
    g.ui.deliver([{ kind: 'show', doc: 'hint', widget: '', name: '', player: 2, own: true }, click('talk'), click('hint', 2), { kind: 'toggle', doc: 'hud', widget: '', name: '', player: 1, own: true }]);
    const names = (slot: number | null): string[] => g.as(slot, (ui) => ui.events().filter((e) => e.kind === 'click').map((e) => e.name));
    expect([names(1), names(2), names(null)]).toEqual([['talk-all'], ['talk-all', 'hint-2'], ['talk-all', 'hint-2']]);
    expect([1, 2].map((s) => g.as(s, (ui) => [ui.isShown('hint'), ui.isShown('hud')]))).toEqual([[false, true], [true, false]]);
    // What one of them does in a document over the whole screen is everybody's to hear, and what it shows everybody's.
    g.ui.deliver([{ kind: 'show', doc: 'hint', widget: '', name: '', player: 2 }, { kind: 'click', doc: 'talk', widget: 'b', name: 'next', player: 2 }]);
    expect([1, 2, null].map((s) => g.as(s, (ui) => ui.events().map((e) => [e.name, e.player])))).toEqual([[['', 2], ['next', 2]], [['', 2], ['next', 2]], [['', 2], ['next', 2]]]);
    expect(g.as(1, (ui) => ui.isShown('hint'))).toBe(true);
    // A server hears what players at other machines did.
    g.ui.deliver(undefined);
    g.ui.hear({ kind: 'click', doc: 'talk', widget: 'b', name: 'buy' }, 5);
    expect(g.as(null, (ui) => ui.events())).toEqual([{ kind: 'click', doc: 'talk', widget: 'b', name: 'buy', player: 5 }]);
    g.ui.deliver(undefined);
    expect(names(2)).toEqual([]);
  });

  it('begins with everybody\'s for who comes, forgets who goes, and forgets everything in a new run', () => {
    const g = game([1]);
    const p = page();
    g.as(null, (ui) => ui.show('hud'));
    g.as(null, (ui) => ui.set('hud.found', 3));
    g.as(1, (ui) => ui.set('hud.hp', 80));
    p.take(g.ui.takeOutput());
    g.come(2);
    p.take(g.ui.takeOutput());
    expect([p.shown(2), p.read(2, 'hud.found'), p.read(2, 'hud.hp')]).toEqual([['hud'], 3, undefined]);
    const theirs = g.ui.controlOf(2);
    theirs.set('hud.hp', 60);
    p.take(g.ui.takeOutput());
    g.go(2);
    p.take(g.ui.takeOutput());
    expect([p.shown(2), theirs.set('hud.hp', 1), theirs.get('hud.found'), theirs.show('hint')]).toEqual([null, false, null, false]);
    // Somebody else with their number has nothing of theirs, also when the host was away meanwhile.
    g.come(2);
    g.as(2, (ui) => ui.set('hud.hp', 50));
    const waiting = g.ui.takeOutput();
    g.go(2);
    const meanwhile = mergeUiOutput(waiting, g.ui.takeOutput());
    g.come(2, 'somebody-else');
    p.take(mergeUiOutput(meanwhile, g.ui.takeOutput()));
    expect([p.read(2, 'hud.hp'), p.read(1, 'hud.hp'), p.shown(2)]).toEqual([undefined, 80, ['hud']]);
    g.ui.resetRun();
    p.take(g.ui.takeOutput());
    expect([1, 2].map((s) => [p.shown(s), p.read(s, 'hud.hp'), p.read(s, 'hud.found')])).toEqual([[[], undefined, undefined], [[], undefined, undefined]]);
    expect(g.ui.takeOutput()).toBeNull();
  });

  it('is somebody new\'s from nothing, also where they have the number and the id of who left just now', () => {
    const g = game([1, 2]);
    const p = page();
    g.as(null, (ui) => ui.show('hud'));
    g.as(2, (ui) => (ui.set('hud.hp', 60), ui.show('hint')));
    p.take(g.ui.takeOutput());
    expect([p.read(2, 'hud.hp'), p.shown(2)]).toEqual([60, ['hud', 'hint']]);
    g.ui.forget(new Set([2]));
    expect(g.as(2, (ui) => ui.get('hud.hp'))).toBeNull();
    p.take(g.ui.takeOutput());
    expect([p.read(2, 'hud.hp'), p.shown(2)]).toEqual([undefined, ['hud']]);
    // The first leaves and comes back with their number: a script of nobody's reads who is the first now.
    g.go(1);
    g.come(1);
    g.as(1, (ui) => ui.set('hud.hp', 10));
    expect(g.as(null, (ui) => ui.get('hud.hp'))).toBe(10);
    g.as(2, (ui) => ui.set('hud.hp', 20));
    expect(g.as(null, (ui) => ui.get('hud.hp'))).toBe(20);
  });

  it('merges several steps of one player as it merges everybody\'s', () => {
    const g = game([1, 2]);
    const p = page();
    p.take(g.ui.takeOutput());
    g.as(2, (ui) => [ui.set('hud.hp', 5), ui.set('hud.mp', 1), ui.show('hint')]);
    const a = g.ui.takeOutput();
    g.as(2, (ui) => [ui.set('hud.hp', 4), ui.clear('hud.mp'), ui.command('play', 'hint', 'pop', undefined)]);
    g.as(1, (ui) => ui.command('play', 'talk', 'pop', undefined));
    const both = mergeUiOutput(a, g.ui.takeOutput())!;
    expect(both.players).toHaveLength(1);
    expect(both.players![0]).toMatchObject({ slot: 2, set: [['hud.hp', 4], ['hud.mp']], shown: [{ doc: 'hint' }], commands: [{ op: 'play', doc: 'hint' }] });
    // A document that is there once plays for all.
    expect(both.commands).toMatchObject([{ op: 'play', doc: 'talk' }]);
    p.take(both);
    expect([p.read(2, 'hud.hp'), p.read(2, 'hud.mp'), p.shown(2), p.shown(1)]).toEqual([4, undefined, ['hint'], []]);
  });

  it('is one UI for everybody without player settings, whoever asks', () => {
    const ui = new GameUi(ROWS, null);
    ui.mine().set('hud.hp', 3);
    ui.mine().show('hud');
    expect(ui.takeOutput()).toEqual({ set: [['hud.hp', 3]], shown: [{ doc: 'hud', layer: 0, modal: false }], commands: [] });
    expect(ui.view()).toEqual({ model: { hud: { hp: 3 } }, shown: [{ doc: 'hud', layer: 0, modal: false }] });
    // `player.ui` of the one player: a script made for one player and for several needs no word about which it is.
    expect(ui.controlOf(1).get('hud.hp')).toBe(3);
    ui.controlOf(1).set('hud.hp', 2);
    ui.controlOf(1).hide('hud');
    expect(ui.view()).toEqual({ model: { hud: { hp: 2 } }, shown: [] });
  });
});
