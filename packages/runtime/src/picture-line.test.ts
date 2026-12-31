/**
 * How far the page gets ahead of the graphics card: the real pacing on a display, a page and a card of numbers. The
 * browser shows what is on the canvas with every animation frame and lets four pictures wait for the card.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FrameLoop } from './frame-loop';
import { FramePacer } from './frame-pacing';
import { PICTURE_LOG_HOOK, PICTURE_LOG_MARKS, PictureLog, pictureLogFromUrl, picturesAheadFromUrl } from './picture-line';

interface Machine {
  readonly hz: number;
  /** What the page needs for a picture (ms), a number for each or how to tell, and how much of that goes by before the card has the first of it. */
  readonly page: number | ((picture: number) => number);
  readonly first?: number;
  /** What the browser needs to hand on what the page told it, to the first of it and to the last (ms). */
  readonly way?: number;
  /** What the card needs for one (ms), a number for each or how to tell. */
  readonly card: number | ((picture: number) => number);
  /** How far the page may get ahead (absent: as the display decides; 'nothing tells': the page is not told what the card does). */
  readonly ahead?: number | null | 'nothing tells';
  /** What a simulation elsewhere needs to answer (ms), asked with a picture for the one after it; one answer is on its way at a time. `alone`: the line is not told of it. */
  readonly answers?: (asked: number) => number;
  readonly alone?: true;
}

interface Picture {
  readonly begun: number;
  /** When its animation frame showed it, and when the card was done with it. */
  shown: number;
  readonly done: number;
  readonly late: boolean;
  /** How many the card was not done with when it was begun. */
  readonly before: number;
  /** It shows an answer that no picture before it did. */
  readonly news: boolean;
}

/** `seconds` of play. Throws where a picture is drawn over one that was not shown yet. */
function play(m: Machine, seconds = 4): Picture[] {
  const refresh = 1000 / m.hz;
  const pacer = new FramePacer();
  const pictures: Picture[] = [];
  let now = 0;
  let cardFree = 0;
  /** What is to happen, by its time. */
  const events: { at: number; order: number; run: () => void }[] = [];
  let order = 0;
  const at = (time: number, run: () => void): void => void events.push({ at: Math.max(time, now), order: (order += 1), run });
  Object.assign(pacer.line, { now: () => now, soon: (run: () => void) => at(now, run), later: (run: () => void, ms: number) => at(now + ms, run) });
  let asked = 0;
  let onItsWay = false;
  let came = false;
  const ask = (): void => {
    if (m.answers === undefined || onItsWay) return;
    onItsWay = true;
    if (m.alone !== true) pacer.line.asked();
    at(now + m.answers(asked++), () => {
      onItsWay = false;
      came = true;
      if (m.alone !== true) pacer.line.answered();
    });
  };
  const draw = (_t: number, begun: number, draws: boolean): void => {
    if (!draws) return;
    const news = came;
    came = false;
    ask();
    if (pictures.some((p) => p.shown === Number.POSITIVE_INFINITY)) throw new Error(`a picture is drawn over one that was not shown at ${now}`);
    const late = !inFrame;
    const cardMs = typeof m.card === 'number' ? m.card : m.card(pictures.length);
    const pageMs = typeof m.page === 'number' ? m.page : m.page(pictures.length);
    const { way = 0 } = m;
    const before = pictures.filter((p) => p.done > now).length;
    // The card begins with what it has of a picture and is done once it has had all of it.
    const starts = Math.max(cardFree, now + (m.first ?? pageMs / 3) + way);
    now += pageMs;
    cardFree = Math.max(starts + cardMs, now + way + cardMs / 2);
    const p: Picture = { begun, shown: Number.POSITIVE_INFINITY, done: cardFree, late, before, news };
    pictures.push(p);
    pacer.worked(pageMs);
    if (m.ahead !== 'nothing tells') pacer.gpuNeeds({ nowMs: null, leastMs: null, ...(m.ahead !== undefined ? { ahead: m.ahead } : {}), done: { then: (over: () => void) => at(p.done, over) } as unknown as PromiseLike<unknown> });
  };
  let inFrame = false;
  const animationFrame = (n: number): void => {
    // (Held up by the page's own work it runs once that is done, for the last refresh gone by.)
    const k = Math.max(n, Math.floor(now / refresh));
    const waiting = pictures.filter((p) => p.done > now).length;
    if (waiting < 4) {
      inFrame = true;
      pacer.runs(k * refresh, now, draw);
      inFrame = false;
      for (let i = pictures.length - 1; i >= 0 && pictures[i]!.shown === Number.POSITIVE_INFINITY; i -= 1) pictures[i]!.shown = now;
    }
    at((k + 1) * refresh, () => animationFrame(k + 1));
  };
  at(0, () => animationFrame(0));
  while (now < seconds * 1000) {
    events.sort((a, b) => a.at - b.at || a.order - b.order);
    const e = events.shift()!;
    now = Math.max(now, e.at);
    e.run();
  }
  return pictures;
}

/** Over the second half: pictures a second, the time from a picture's begin to its end on the card (the longest and the mean), and between the ends and the begins of two (ms). */
function settled(pictures: readonly Picture[]) {
  const half = pictures.slice(pictures.length >> 1);
  const between = (key: 'done' | 'begun'): number[] => half.slice(1).map((p, i) => p[key] - half[i]![key]);
  const takes = half.map((p) => p.done - p.begun);
  return {
    fps: ((half.length - 1) * 1000) / (half.at(-1)!.done - half[0]!.done),
    takes: Math.max(...takes),
    mean: takes.reduce((a, b) => a + b, 0) / takes.length,
    done: between('done'),
    begun: between('begun'),
    late: half.filter((p) => p.late).length / half.length,
  };
}

/** The line by hand: a page that draws a picture in 2 ms, its animation frames, its timers, and when the card is done. */
function byHand() {
  const { line } = new FramePacer();
  let now = 100;
  const timers: { at: number; run: () => void }[] = [];
  const soon: (() => void)[] = [];
  Object.assign(line, { now: () => now, soon: (run: () => void) => soon.push(run), later: (run: () => void, ms: number) => timers.push({ at: now + ms, run }) });
  /** When each picture was begun, and whether within its animation frame. */
  const drawn: { readonly at: number; readonly inFrame: boolean }[] = [];
  const settle: (() => void)[] = [];
  const draw = (late: number | null): void => {
    drawn.push({ at: now, inFrame: late === null });
    now += 2;
    line.handed({ then: (over: () => void) => settle.push(over) } as unknown as PromiseLike<unknown>);
  };
  const rest = (): void => {
    for (const run of soon.splice(0)) run();
  };
  const by = {
    line, timers, drawn,
    /** An animation frame, and what lies behind it but `first`. */
    frame: (at: number, first: () => void = () => undefined): void => {
      now = at;
      if (!line.taken(now, 8)) line.begin(now, draw);
      first();
      rest();
    },
    asked: (at: number): void => {
      now = at;
      line.asked();
    },
    answered: (at: number): void => {
      now = at;
      line.answered();
    },
    /** The card is done with another. */
    over: (at: number): void => {
      now = at;
      settle.shift()!();
    },
    /** (A timer counts whole milliseconds and may come a little early.) */
    timer: (): void => {
      const t = timers.shift()!;
      now = t.at - 0.4;
      t.run();
    },
  };
  // One every 10 ms, asked for 8 ms before it is here, and the card is done with it before the next: that is what is usual.
  for (let i = 0; i < 40; i += 1) {
    by.frame(100 + 10 * i);
    by.asked(100 + 10 * i);
    by.answered(108 + 10 * i);
    by.over(109 + 10 * i);
  }
  return by;
}

describe('how far the page gets ahead of the graphics card', () => {
  it('a card slower than the page has one picture before it when the next is begun, and is never without work', () => {
    const slow = { hz: 120, page: 4, first: 1.5, card: 9.1 };
    const alone = settled(play({ ...slow, ahead: 'nothing tells' }));
    const line = settled(play(slow));
    expect(line.fps).toBeCloseTo(1000 / 9.1, 1);
    expect(line.fps).toBeCloseTo(alone.fps, 1);
    // Four in line take four times as long as each does.
    expect(alone.takes).toBeGreaterThan(3.5 * 9.1);
    expect(line.takes).toBeLessThan(2.1 * 9.1);
    // They are begun as evenly as the card is done with them: no refresh is waited for.
    for (const ms of line.begun) expect(ms).toBeCloseTo(9.1, 3);
    expect(settled(play({ ...slow, ahead: 2 })).takes).toBeLessThan(3.1 * 9.1);
    expect(settled(play({ ...slow, ahead: null })).takes).toBe(alone.takes);
  });

  it('a card that is done in time changes nothing: every picture is drawn in its animation frame', () => {
    for (const m of [{ hz: 120, page: 4, card: 6 }, { hz: 60, page: 8, card: 14 }, { hz: 60, page: 14, card: 15 }]) {
      const r = settled(play(m));
      expect(r.late).toBe(0);
      expect(r.fps).toBeCloseTo(m.hz, 3);
    }
  });

  it('a page slower than the card waits for nothing', () => {
    const r = settled(play({ hz: 120, page: 13, card: 8 }));
    expect(r.fps).toBeCloseTo(settled(play({ hz: 120, page: 13, card: 8, ahead: 'nothing tells' })).fps, 3);
  });

  /** Both need about as long, one picture not quite as the next, and the browser as long again to hand on what the page told it. */
  const alike = { hz: 120, way: 5.8, page: (n: number): number => 7.2 + Math.sin(n * 1.3), card: (n: number): number => 8.7 + Math.sin(n * 0.7) };

  it('a page about as slow as the card is not kept waiting: its picture is begun before the card is done with the last but one', () => {
    const slower = { ...alike, page: (n: number): number => 8.8 + Math.sin(n * 1.3), way: 7 };
    for (const m of [alike, slower]) {
      const free = settled(play({ ...m, ahead: 'nothing tells' }));
      const pinned = play({ ...m, ahead: 1 });
      const one = settled(pinned);
      const line = settled(play(m));
      // Never more than one before it: the card is done with that and has nothing of the next yet.
      expect(pinned.slice(20).every((q) => q.before <= 1)).toBe(true);
      expect(one.fps).toBeLessThan(0.975 * free.fps);
      expect(line.fps).toBeGreaterThan(0.99 * free.fps);
      // What the player does is seen a little later for it, not by a whole picture.
      expect(line.mean).toBeLessThan(one.mean + 3.5);
    }
    // (Where the page is the slower one two before it make no line either.)
    expect(settled(play(alike)).mean).toBeLessThan(settled(play({ ...alike, ahead: 2 })).mean - 4);
  });

  it('no line builds up behind a card that is done while the page draws and cannot tell it when', () => {
    const p = play({ hz: 120, page: 5.5, first: 2, way: 3, card: 9.1 }, 8);
    const from = p.length >> 1;
    // Some are begun sooner than the card is done with the last but one, by no more than the way needs; and it stays so.
    expect(p.slice(from).some((q) => q.before === 2)).toBe(true);
    for (const q of p.slice(from)) expect(q.done - q.begun).toBeLessThan(2 * 9.1 + 1.4);
    expect(settled(p).fps).toBeCloseTo(1000 / 9.1, 1);
  });

  it('one the card will need takes in first what it is to show', () => {
    // The answer is there long before the page is done with the picture it was asked with, but the animation frame may come before it is read.
    const m = { ...alike, answers: () => 3 };
    const p = play(m, 8).slice(40);
    expect(p.filter((q) => q.before === 2).length).toBeGreaterThan(0.2 * p.length);
    expect(p.every((q) => q.news)).toBe(true);
    // It is begun no later for that.
    expect(settled(p).fps).toBeCloseTo(settled(play({ ...m, alone: true }, 8).slice(40)).fps, 0);
  });

  it('what waits is looked at once more when the card will need it, and begun then', () => {
    const { line, timers, drawn, frame, over, timer, asked, answered } = byHand();
    expect([timers.length, drawn.length]).toEqual([0, 40]);
    expect(line.stats()).toMatchObject({ before: 0, waited: 0, ahead: 0 });
    // Then it has two and says nothing: the next is begun 20 ms after it was last heard of, less 2 for the page and 1.6 for the way.
    frame(500);
    frame(510);
    frame(513);
    expect(timers.map((t) => t.at)).toEqual([expect.closeTo(499 + 20 - 3.6, 6)]);
    timer();
    expect(drawn.at(-1)!.at).toBeCloseTo(499 + 20 - 3.6 - 0.4, 6);
    expect(line.stats()).toMatchObject({ before: 3, waited: 1, ahead: 1, forAnswer: 0 });
    // With three it waits for the card, and once there are two again until it is needed or there is one.
    frame(518);
    expect(timers).toHaveLength(0);
    over(520);
    // (Whatever else happens meanwhile, it is looked at once.)
    answered(520);
    expect([timers.length, drawn.length]).toEqual([1, 43]);
    over(524);
    expect([timers.length, drawn.length, drawn.at(-1)!.at]).toEqual([1, 44, 524]);
    timer();
    expect([timers.length, drawn.length]).toEqual([0, 44]);
    expect(line.stats()).toMatchObject({ before: 2, waited: 2, ahead: 1 });
    // What it is to show is not here yet when the card will need it, 20 ms after 524: that is waited for a moment.
    asked(534);
    frame(534);
    timer();
    expect([timers.length, drawn.length]).toEqual([1, 44]);
    answered(542);
    expect([drawn.length, drawn.at(-1)!.at]).toEqual([45, 542]);
    expect(line.stats()).toMatchObject({ before: 3, waited: 3, ahead: 2, forAnswer: 1 });
  });

  it('one the card will need already is begun behind its animation frame, once what lies there is read', () => {
    const { line, drawn, frame, asked, answered } = byHand();
    frame(500);
    frame(510);
    asked(510);
    frame(516, () => {
      expect(drawn).toHaveLength(42);
      answered(516);
    });
    expect(drawn.slice(40)).toEqual([{ at: 500, inFrame: true }, { at: 510, inFrame: true }, { at: 516, inFrame: false }]);
    expect(line.stats()).toMatchObject({ before: 3, waited: 0, ahead: 1, forAnswer: 0 });
  });

  it('after a picture that took the card long, the line is short again', () => {
    const hitch = (n: number): number => (n === 40 ? 60 : 7.9);
    const alone = play({ hz: 120, page: 5.5, first: 2, card: hitch, ahead: 'nothing tells' }, 1.5);
    const line = play({ hz: 120, page: 5.5, first: 2, card: hitch }, 1.5);
    const takes = (p: readonly Picture[], from: number): number => Math.max(...p.slice(from, from + 20).map((q) => q.done - q.begun));
    expect(takes(alone, 45)).toBeGreaterThan(24);
    expect(takes(line, 45)).toBeLessThan(18);
  });

  it('on a slower display a picture that was late takes one animation frame, and the next are drawn in theirs', () => {
    const p = play({ hz: 60, page: 6, card: (n) => (n === 30 ? 90 : 9) }, 1.5);
    expect(p.filter((q) => q.late).length).toBeGreaterThan(0);
    expect(p.slice(40).some((q) => q.late)).toBe(false);
    // (Drawn in the animation frame they are shown with, not a whole refresh before it.)
    for (const q of p.slice(40)) expect(q.shown - q.begun).toBeCloseTo(6, 6);
  });

  it('a card that says nothing holds up one picture, and the ones after it only once it is heard of again', () => {
    const line = new FramePacer().line;
    let now = 0;
    const tasks: (() => void)[] = [];
    Object.assign(line, { now: () => now, soon: (run: () => void) => tasks.push(run) });
    const drawn: number[] = [];
    const settle: (() => void)[] = [];
    const draw = (): void => {
      drawn.push(now);
      line.handed({ then: (over: () => void) => settle.push(over) } as unknown as PromiseLike<unknown>);
    };
    const frame = (): void => {
      now += 8;
      if (!line.taken(now, 8)) line.begin(now, draw);
      for (const t of tasks.splice(0)) t();
    };
    for (let i = 0; i < 100; i += 1) frame();
    // Two at first, the third a quarter of a second later, and then one with every animation frame.
    expect(drawn.slice(0, 2)).toEqual([8, 16]);
    expect(drawn[2]! - 24).toBeGreaterThanOrEqual(250);
    expect(drawn[2]! - 24).toBeLessThan(260);
    expect(drawn.slice(3).every((t, i) => t - drawn[i + 2]! === 8)).toBe(true);
    expect(line.stats()).toMatchObject({ unheard: 1, waited: 1, ahead: 0 });
    // Heard of again: it is waited for again.
    for (const over of settle.splice(0, 3)) over();
    const before = drawn.length;
    for (let i = 0; i < 20; i += 1) frame();
    expect(drawn.length).toBe(before);
  });

  /** A card that is done now sooner, now later: every second picture is begun right behind the last, before an answer of 8 ms is here. */
  const uneven = { hz: 120, page: 4, first: 1.5, card: (n: number): number => (n % 2 === 0 ? 7 : 11) };

  it('a picture waits for what it shows where that is about to come, and none goes without', () => {
    const half = (m: Machine): Picture[] => play({ ...uneven, ...m }).slice(100);
    const alone = half({ ...uneven, answers: () => 8, alone: true });
    const line = half({ ...uneven, answers: () => 8 });
    expect(alone.filter((p) => !p.news).length / alone.length).toBeGreaterThan(0.2);
    expect(line.every((p) => p.news)).toBe(true);
    // The card has the picture before it to do meanwhile.
    expect(settled(line).fps).toBeCloseTo(settled(alone).fps, 1);
  });

  it('it waits a moment only, and once for the same answer', () => {
    const calm = { hz: 120, page: 4, first: 1.5, card: 9.1 };
    const stall = (n: number): number => (n === 60 ? 70 : 6);
    const without = play({ ...calm, answers: stall, alone: true });
    const line = play({ ...calm, answers: stall });
    const longest = (p: readonly Picture[]): number => Math.max(...p.slice(20).map((q, i) => q.begun - p[i + 19]!.begun));
    expect(longest(without)).toBeCloseTo(9.1, 3);
    expect(longest(line)).toBeCloseTo(9.1 + 4, 3);
    // One of the seven the answer keeps waiting is begun later, and the card makes up for it.
    expect(line.filter((p, i) => i > 20 && p.begun - line[i - 1]!.begun > 9.2)).toHaveLength(1);
    expect(settled(line).fps).toBeCloseTo(settled(without).fps, 1);
  });

  it('answers that usually take longer are not waited for', () => {
    const quick = { hz: 120, page: 5.5, first: 2, card: 6, answers: () => 14 };
    // (One picture a little long for the card puts the ones after it between the animation frames.)
    const card = (n: number): number => (n === 20 ? 30 : 6);
    const line = play({ ...quick, card });
    expect(line.slice(60).some((p) => p.late)).toBe(true);
    expect(settled(line).fps).toBeCloseTo(120, 0);
    expect(settled(line).begun).toEqual(settled(play({ ...quick, card, alone: true })).begun);
  });

  it('writes down what every picture waited for where the page asks for it, the newest of them', () => {
    const { frame, frameShows, begun, begunBehind, waitsForCard, waitsForAnswer, handed, done, asked, answered } = PICTURE_LOG_MARKS;
    const by = byHand();
    expect(by.line.log).toBeNull();
    by.line.log = new PictureLog();
    // Drawn in its animation frame, 2 ms long; the card is done with it 6 ms later.
    by.frame(1000);
    by.asked(1002);
    by.over(1008);
    by.answered(1009);
    // The next two are ahead of the card; the third waits for it.
    by.frame(1010);
    by.frame(1014);
    by.frame(1018);
    by.over(1021);
    const { log } = by.line;
    const marks = log.read();
    const pairs = Array.from({ length: marks.length / 2 }, (_, i) => [marks[2 * i]!, marks[2 * i + 1]!]);
    expect(pairs.slice(0, 7)).toEqual([[frame, 1000], [begun, 1000], [handed, 1002], [asked, 1002], [done, 1008], [answered, 1009], [frame, 1010]]);
    const of = (what: number): number[] => pairs.filter(([k]) => k === what).map(([, at]) => at!);
    expect(of(waitsForCard)).toEqual([1018]);
    expect(of(begunBehind)).toEqual([1021]);
    expect(of(done)).toEqual([1008, 1021]);
    expect(of(handed)).toHaveLength(4);
    expect(of(waitsForAnswer)).toEqual([]);
    by.frame(1040);
    // The one begun behind its frame goes out with the next.
    expect(log.read(1040).slice(0, 2)).toEqual([frameShows, 1040]);
    // Only the newest are kept.
    const full = new PictureLog();
    for (let i = 0; i < 70_000; i += 1) full.add(frame, i);
    const kept = full.read();
    expect(kept).toHaveLength(2 * 65_536);
    expect(kept[1]).toBe(70_000 - 65_536);
    expect(kept.at(-1)).toBe(69_999);
  });

  it('is written down by the page flag alone, where a reader finds it', () => {
    const page: Record<string, unknown> = {};
    expect(pictureLogFromUrl('?pictureLog=off', page)).toBeNull();
    expect(page).toEqual({});
    const log = pictureLogFromUrl('?a=b&pictureLog=on', page);
    expect(log).toBeInstanceOf(PictureLog);
    expect(page[PICTURE_LOG_HOOK]).toBe(log);
  });

  it('is pinned by the page flag', () => {
    expect(['?picturesAhead=2', '?a=b&picturesAhead=0', '?picturesAhead=off', '?picturesAhead=x', ''].map(picturesAheadFromUrl)).toEqual([2, 0, null, undefined, undefined]);
  });
});

describe('the loop of a page that simulates on its own thread', () => {
  afterEach(() => void vi.unstubAllGlobals());

  it('runs a frame that waited for the card at the time it is drawn, and none once it has ended', () => {
    const asked: ((ts: number) => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (fn: (ts: number) => void) => asked.push(fn));
    vi.stubGlobal('cancelAnimationFrame', () => void asked.splice(0));
    let clock = 0;
    let running = true;
    const ran: number[] = [];
    const settle: (() => void)[] = [];
    const loop: FrameLoop = new FrameLoop(null, {
      running: () => running,
      clock: () => clock,
      runFrame: (t) => {
        ran.push(t);
        loop.pacer.gpuNeeds({ nowMs: null, leastMs: null, ahead: 1, done: { then: (over: () => void) => settle.push(over) } as unknown as PromiseLike<unknown> });
      },
      visibility: () => undefined,
    }, 2);
    const animationFrame = (at: number): void => {
      clock = at;
      asked.shift()!(at * 1000);
    };
    loop.start(null);
    for (const at of [0.01, 0.02, 0.03, 0.04]) animationFrame(at);
    // Two are with the card: the third waits, and the animation frame after it asks for no other.
    expect(ran).toEqual([0.01, 0.02]);
    clock = 0.045;
    settle.shift()!();
    expect(ran).toEqual([0.01, 0.02, 0.045]);
    animationFrame(0.05);
    running = false;
    settle.shift()!();
    expect(ran).toHaveLength(3);
  });
});
