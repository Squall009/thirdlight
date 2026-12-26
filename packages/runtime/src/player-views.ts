/**
 * What the view at this machine reads of the players (`RuntimePlayers`), in a
 * game with player settings: whose a camera is, whose something held in the
 * view, and what a camera follows here.
 *
 * A camera that follows a player's character is every player's camera: where
 * others play at machines of their own, the character of the player at this
 * one stands in its place, and in place of something below it what is at the
 * same place below theirs (the same names). So one camera made for one player
 * does for all of them. A camera that is itself on another player's character
 * is that player's, and stays out of this view, as does what they hold in
 * theirs.
 */
import type { PlayersHost, RuntimePlayers } from './runtime-players';
import type { ViewPlayers } from './views';

export class PlayerViews implements ViewPlayers {
  /** What stands for an object in this view, until objects come or go. */
  private readonly stands = new Map<string, string>();
  private order: readonly string[] | null = null;

  constructor(
    private readonly players: RuntimePlayers,
    private readonly host: Pick<PlayersHost, 'order' | 'parentOf' | 'document'>,
  ) {}

  character(): string | undefined {
    const { firstLocal } = this.players.roster;
    return firstLocal === null ? undefined : this.drivenBy(firstLocal);
  }

  shows(cameraId: string): boolean {
    return !this.away(cameraId);
  }

  holds(id: string): boolean {
    return !this.away(id);
  }

  asked(): boolean {
    return this.isHere(this.players.calling());
  }

  follows(id: string): string {
    if (!this.away(id)) return id;
    const { player, character } = this.players.belongsTo(id);
    const root = character ?? (typeof player === 'number' ? this.drivenBy(player) : undefined);
    const own = this.character();
    if (root === undefined || own === undefined || own === root) return id;
    return id === root ? own : this.sameUnder(id, root, own);
  }

  /** Whether an object is a player's who does not play at this machine, or waits for one who does not play at all. */
  private away(id: string): boolean {
    const { player, character } = this.players.belongsTo(id);
    if (player === undefined) return false;
    return player === null ? character !== undefined && this.players.waits(character) : !this.isHere(player);
  }

  private isHere(slot: number | null | undefined): boolean {
    return this.players.roster.local.some((s) => s.slot === slot);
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
