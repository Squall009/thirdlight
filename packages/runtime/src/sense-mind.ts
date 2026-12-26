/**
 * What somebody knows of somebody else (`senses.ts`): what of them shows, how
 * sure one is that they are there, and where they were last.
 *
 * Nobody notices everything at once. While somebody shows, one grows surer,
 * the sooner the nearer they are, the straighter one looks at them and the
 * more of them shows. Only when one is sure has one noticed them; a glimpse
 * fades again. Whom one has noticed one remembers for a while, and at once
 * knows again.
 *
 * Pure: whoever has a mind says what is seen from where they are.
 */
import type { SensesSettings } from '@thirdlight/project-model';

import type { SensedOther } from './sense-api';
import { SPOTS, SPOT_ORDER } from './seen-figures';

type Vec3 = [number, number, number];

/** s: who is out of sight for so long is lost; until then (they pass behind a post, they step round a corner) one knows where they are. */
const LOSES = 0.5;
/** How long it takes to notice somebody right before one's eyes, and how much longer at the end of one's sight: shares of `notices`, which is for half that far. */
const AT_ONCE = 0.2;
const FAR = 3.2;
/** Of somebody of whom hardly anything shows one takes this share of the usual speed to notice them. */
const LITTLE = 0.3;

/** Seconds until one notices somebody `far` metres away and `off` (0 straight ahead, 1 at the edge of what one sees), of whom `share` shows. */
export function secondsToNotice(s: SensesSettings, far: number, off: number, share: number): number {
  const away = s.sight > 0 ? far / s.sight : 0;
  return (s.notices * (AT_ONCE + FAR * away * away) * (1 + off * off)) / (LITTLE + (1 - LITTLE) * share);
}

export class Mind {
  /** The points of them that showed when they were looked for last, one bit each; and those of which one knows whether they show now. */
  private shows = 0;
  private known = 0;
  private spots = 1;
  private upNext = 0;
  /** The last look about in which it was seen to that they are looked for, or not (`senses.ts` counts them). */
  turn = 0;
  /** 0 to 1: at 1 they are noticed. At 0 they are only where one would see them if anything of them showed. */
  sure = 0;
  /** It has said that it noticed them, and not since that it lost them. */
  watched = false;
  /** Where their feet were last, how fast they went (m/s), the point of them seen last from there, and how tall they were. */
  readonly at: Vec3 = [0, 0, 0];
  readonly velocity: Vec3 = [0, 0, 0];
  readonly point: Vec3 = [0, 0, 0];
  height = 0;
  by: SensedOther['by'] = 'sight';
  /** m: how far away they were. */
  far = 0;
  /** The steps of the last news of them, and of the last look at them. */
  news: number;
  looked: number;

  constructor(readonly other: string, step: number) {
    this.news = this.looked = step;
  }

  get seen(): boolean {
    return this.shows !== 0;
  }

  get noticed(): boolean {
    return this.sure === 1;
  }

  /** How much of them shows: of the points one knows about. */
  get share(): number {
    return this.known === 0 ? 0 : many(this.shows & this.known) / many(this.known);
  }

  /** The point of them that shows best (0: none does, or the first). */
  get spot(): number {
    return this.shows === 0 ? 0 : lowest(this.shows);
  }

  /**
   * One looks for them: at one or two of the points of their body. What
   * showed last is looked at first, so somebody who is seen stays seen, and
   * everything that showed again before they count as hidden; meanwhile the
   * others have their turn.
   */
  look(spots: number, clear: (spot: number) => boolean): void {
    if (spots !== this.spots) {
      this.spots = spots;
      this.shows = this.known = this.upNext = 0;
    }
    const { shows, known } = this;
    const first = shows !== 0 ? this.spot : this.next();
    const there = this.test(first, clear);
    let now = 1 << first;
    if (spots > 1) {
      let second = !there && this.shows !== 0 ? this.spot : this.next();
      if (second === first) second = this.next();
      this.test(second, clear);
      now |= 1 << second;
    }
    // One of the points comes or goes: what is known of the others is of before.
    this.known = ((this.shows ^ shows) & known & now) !== 0 ? now : known | now;
  }

  /** They cannot be seen from there. */
  hides(): void {
    this.shows = this.known = 0;
  }

  /** Another machine looks for them: whether anything of them shows there. */
  shown(seen: boolean): void {
    this.shows = this.known = seen ? 1 : 0;
    this.watched = seen && this.noticed;
  }

  private next(): number {
    const spot = this.spots === SPOTS ? SPOT_ORDER[this.upNext]! : this.upNext;
    this.upNext = (this.upNext + 1) % this.spots;
    return spot;
  }

  private test(spot: number, clear: (spot: number) => boolean): boolean {
    const there = clear(spot);
    if (there) this.shows |= 1 << spot;
    else this.shows &= ~(1 << spot);
    return there;
  }

  /** They are seen at (x, y, z), a step in which one looks at them (`step`; `looked` is still the last one). */
  follows(step: number, hz: number, x: number, y: number, z: number, height: number): void {
    const { at, velocity: v } = this;
    const dt = (step - this.looked) / hz;
    // Whom one sees for the first time, or again, one has not seen moving yet.
    const known = this.by === 'sight' && this.height > 0 && dt > 0 && (this.news === this.looked || this.knows(step, hz));
    v[0] = known ? (x - at[0]) / dt : 0;
    v[1] = known ? (y - at[1]) / dt : 0;
    v[2] = known ? (z - at[2]) / dt : 0;
    at[0] = x;
    at[1] = y;
    at[2] = z;
    this.height = height;
  }

  /** One saw them for `dt` seconds, and it takes `seconds` to notice them: true when one notices them now. */
  sees(step: number, dt: number, seconds: number): boolean {
    this.news = step;
    this.by = 'sight';
    if (this.sure < 1) this.sure = dt >= (1 - this.sure) * seconds ? 1 : this.sure + dt / seconds;
    if (this.sure < 1 || this.watched) return false;
    return (this.watched = true);
  }

  /** Whether one still knows where they are, though one does not see them just now. */
  knows(step: number, hz: number): boolean {
    return this.by === 'sight' && step - this.news < LOSES * hz;
  }

  /** One did not see them for `dt` seconds: what becomes of that (`gone`: a glimpse is forgotten, and nobody hears of it). */
  misses(step: number, hz: number, dt: number, remembers: number): 'lost' | 'forgotten' | 'gone' | null {
    const since = (step - this.news) / hz;
    if (this.sure < 1) {
      this.sure -= remembers > 0 ? dt / remembers : 1;
      return this.sure <= 0 ? 'gone' : null;
    }
    if (this.watched && since >= LOSES) {
      this.watched = false;
      return 'lost';
    }
    return !this.watched && since >= remembers ? 'forgotten' : null;
  }

  /** One learns where they are, or may be, without seeing them. */
  learns(step: number, by: 'hearing' | 'told', x: number, y: number, z: number, sure: number): void {
    this.sure = Math.max(this.sure, sure);
    if (this.seen) return;
    this.at[0] = x;
    this.at[1] = y;
    this.at[2] = z;
    this.velocity.fill(0);
    this.news = step;
    this.by = by;
  }
}

/** The number of the lowest bit that is set, and how many are. */
const lowest = (bits: number): number => 31 - Math.clz32(bits & -bits);
function many(bits: number): number {
  let n = 0;
  for (let b = bits; b !== 0; b &= b - 1) n += 1;
  return n;
}
