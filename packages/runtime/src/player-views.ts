/**
 * What the views read of the players (`RuntimePlayers`), in a game with
 * player settings: who looks through a view of their own, and whose a camera,
 * an object held in a view and what a camera follows are.
 *
 * A camera that follows a player's character is every player's camera: in
 * another player's view their own character stands in its place, and in place
 * of something below it what is at the same place below theirs (the same
 * names), so one camera made for one player does for all of them.
 */
import type { ResolvedPlayers, ResolvedPlayerScreen } from '@thirdlight/project-model';

import type { ActionFrame, ActionValue, PointerSample } from './actions';
import type { PlayersHost, RuntimePlayers } from './runtime-players';
import type { ViewPlayers } from './views';

/** The pointer of a player who has none: held in the middle of their picture, as a locked one is. */
const AHEAD: PointerSample = Object.freeze({ x: 0.5, y: 0.5, locked: true });

const AT_REST = (a: ActionValue): boolean => a.v === 0 && (a.x ?? 0) === 0 && (a.y ?? 0) === 0 && a.p === 'none';

/** The first one's input with, for an action they leave at rest, that of the first of the others who does not. */
function togetherFrame(first: ActionFrame, others: readonly ActionFrame[]): ActionFrame {
  let actions: Record<string, ActionValue> | null = null;
  for (const f of others) {
    for (const [name, a] of Object.entries(f.actions ?? {})) {
      const own = (actions ?? first.actions)?.[name];
      if (AT_REST(a) || (own !== undefined && !AT_REST(own))) continue;
      actions ??= { ...first.actions };
      actions[name] = a;
    }
  }
  return actions === null ? first : { ...first, actions };
}

export class PlayerViews implements ViewPlayers {
  /** Each player at this machine looks through a view of their own. */
  readonly own: boolean;
  readonly joins: ResolvedPlayerScreen | null;
  private seated: { readonly list: unknown; readonly slots: readonly number[] } = { list: null, slots: [] };
  /** What stands for an object in a player's view, until objects come or go. */
  private readonly stands = new Map<string, string>();
  private order: readonly string[] | null = null;

  constructor(
    config: ResolvedPlayers,
    private readonly players: RuntimePlayers,
    private readonly host: Pick<PlayersHost, 'order' | 'parentOf' | 'document'>,
  ) {
    this.own = config.screen.mode !== 'shared';
    this.joins = config.screen.mode === 'dynamic' ? config.screen : null;
  }

  here(): readonly number[] {
    const list = this.players.roster.local;
    if (this.seated.list !== list) this.seated = { list, slots: list.map((s) => s.slot) };
    return this.seated.slots;
  }

  frameOf(slot: number | null): ActionFrame {
    // One picture for all of them: each turns its camera.
    return this.own || slot === null ? this.players.frames.of(slot) : this.together();
  }

  together(): ActionFrame {
    const { frames } = this.players;
    const [first, ...others] = this.here();
    return others.length === 0 ? frames.of(first ?? null) : togetherFrame(frames.of(first!), others.map((s) => frames.of(s)));
  }

  calling(): number | null | undefined {
    return this.players.calling();
  }

  pointer(): PointerSample | null {
    const slot = this.calling();
    const { pointer } = this.players.frames.of(slot === undefined ? this.players.roster.firstLocal : slot);
    // A gamepad points at nothing: what is ahead is what it aims at.
    return pointer ?? (typeof slot === 'number' && slot !== this.players.roster.firstLocal ? AHEAD : null);
  }

  ownerOf(id: string): number | null | undefined {
    return this.players.belongsTo(id).player;
  }

  drives(slot: number): boolean {
    return this.drivenBy(slot) !== undefined;
  }

  standsFor(id: string, slot: number | null): string {
    const { player, character } = this.players.belongsTo(id);
    const root = character ?? (player === undefined || player === null ? undefined : this.drivenBy(player));
    // Nobody's, or their own already.
    if (root === undefined || (player === slot && slot !== null)) return id;
    const own = slot === null ? undefined : this.drivenBy(slot);
    if (own === undefined || own === root) return id;
    return id === root ? own : this.sameUnder(id, root, own);
  }

  private drivenBy(slot: number): string | undefined {
    return this.players.view().find((p) => p.slot === slot)?.entityId ?? undefined;
  }

  /** What is below `to` where `id` is below `from`, by the names on the way (`to` itself where a name is missing). */
  private sameUnder(id: string, from: string, to: string): string {
    const order = this.host.order();
    if (order !== this.order) this.stands.clear();
    this.order = order;
    const key = `${id}>${to}`;
    const known = this.stands.get(key);
    if (known !== undefined) return known;
    const nameOf = (x: string): string | undefined => (this.host.document(x) as { name?: string } | undefined)?.name;
    const names: (string | undefined)[] = [];
    for (let x: string | null | undefined = id; typeof x === 'string' && x !== from; x = this.host.parentOf(x)) names.unshift(nameOf(x));
    let at = to;
    for (const name of names) {
      const next = name === undefined ? undefined : order.find((x) => this.host.parentOf(x) === at && nameOf(x) === name);
      if (next === undefined) {
        at = to;
        break;
      }
      at = next;
    }
    this.stands.set(key, at);
    return at;
  }
}
