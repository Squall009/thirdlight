/**
 * When each animator runs. Near somebody who plays (`near-players.ts`) it runs
 * in every step. Farther away it runs when its turn comes, a few times a
 * second, for all the time since it ran last: what a level's people cost is
 * then what those near a player do, however many there are.
 *
 * Nothing is left out for it: the same states follow each other, and the same
 * events are sent. What a clip's events tell happened at some moment of the
 * time that has gone by, so they are told a turn later, each as long after the
 * other as it was: steps keep their beat.
 */
import { NearList, type Nearby, type NearListHost, type NearPlayers } from './near-players';

/** One that has turns. */
export interface Turning extends Nearby {
  /** The step it ran in last. */
  ran: number;
}

export class AnimatorTurns<T extends Turning, E> {
  private readonly list: NearList<T>;
  /** Those far away whose turn it is in this step. */
  private readonly due: T[] = [];
  private now = 0;
  /** What is told later, by the step it is told in. */
  private readonly later = new Map<number, E[]>();

  constructor(players: NearPlayers, host: Pick<NearListHost<T>, 'see' | 'reach' | 'busy'>) {
    this.list = new NearList<T>(players, { ...host, passes: (one) => void this.due.push(one) });
  }

  /** It runs in the next step, wherever it is. */
  add(one: T): void {
    one.ran = this.now;
    this.list.add(one);
  }

  remove(one: T): void {
    this.list.remove(one);
  }

  /** Something begins to go on with it: it runs in every step from this one on. */
  joins(one: T): void {
    this.list.joins(one);
  }

  /** What is still to be told is forgotten. */
  forget(): void {
    this.later.clear();
  }

  /** How many steps ago it ran last. */
  ago(one: T): number {
    return this.now - one.ran;
  }

  /** A step begins: `run` whoever's turn it is, for so many steps. */
  step(run: (one: T, steps: number) => void): void {
    this.now += 1;
    this.due.length = 0;
    this.list.step();
    for (const one of this.list.here) this.run(one, run);
    for (const one of this.due) this.run(one, run);
  }

  private run(one: T, run: (one: T, steps: number) => void): void {
    const steps = this.ago(one);
    // (It came into the game in this step and had its turn, too.)
    if (steps === 0) return;
    one.ran = this.now;
    run(one, steps);
  }

  /** Tell `what` in `steps` steps. */
  tell(what: E, steps: number): void {
    const then = this.now + steps;
    const those = this.later.get(then);
    if (those === undefined) this.later.set(then, [what]);
    else those.push(what);
  }

  /** What is told in this step. */
  told(): readonly E[] {
    const those = this.later.get(this.now);
    if (those === undefined) return [];
    this.later.delete(this.now);
    return those;
  }
}
