/**
 * Players' input of a step as scripts read it: each player's own, nobody's (every action at rest) and everybody's as
 * one. A view is made once per frame, and a script that finds another machine's player using an action is noted for
 * whoever decides which machine works its objects.
 */
import type { ActionFrame } from './actions';
import { inputView, type BehaviorInputView } from './behavior';
import type { PlayerFrames } from './player-frames';
import type { PlayerRoster } from './player-roster';
import type { PlayersHost } from './runtime-players';

/** Everybody's input as one, in place of a player's number. */
export const EVERYBODY = -1;

export class PlayerInputViews {
  private readonly made = new Map<number | null, { frame: ActionFrame; view: BehaviorInputView }>();

  constructor(
    private readonly roster: PlayerRoster,
    private readonly frames: PlayerFrames,
    private readonly host: Pick<PlayersHost, 'setCursor' | 'inputStatus' | 'readElsewhere'>,
  ) {}

  /** A player's input this step (null: nobody's; `EVERYBODY`: everybody's as one). */
  of(player: number | null): BehaviorInputView {
    const all = player === EVERYBODY;
    const seat = player !== null && !all ? this.roster.get(player) : undefined;
    const frame = all ? this.frames.everybody() : this.frames.of(seat?.slot ?? null);
    const made = this.made.get(player);
    if (made !== undefined && made.frame === frame) return made.view;
    const elsewhere = all || seat?.local === false ? (action: string) => this.host.readElsewhere(this.usersOf(action, all ? null : seat!.slot)) : undefined;
    const view = inputView(frame, this.host.setCursor, this.host.inputStatus(seat?.slot ?? null), elsewhere);
    this.made.set(player, { frame, view });
    return view;
  }

  /** The players at other machines who use an action in this step ('': who pressed any key; `slot`: only this one is asked about). */
  private usersOf(action: string, slot: number | null): readonly number[] {
    if (slot !== null) return [slot];
    return this.roster.list.filter((s) => {
      const input = s.local ? undefined : this.frames.step.players?.[s.slot];
      const a = input?.actions?.[action];
      return action === '' ? input?.press !== undefined : a !== undefined && (a.v !== 0 || a.p !== 'none');
    }).map((s) => s.slot);
  }
}
