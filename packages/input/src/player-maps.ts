/**
 * The action maps each player at this machine may use now: everybody's, or a player's own while they have some (one
 * reading a menu of their own while the others play on).
 */

const names = (maps: readonly string[] | null): ReadonlySet<string> | null => (maps === null ? null : new Set(maps));

export function createPlayerMaps(players: {
  /** The first player here (null: nobody plays here yet), and the others. */
  first(): number | null;
  others(): readonly number[];
  /** A player is back in the game: a key or button still held from the menu must be let go before it moves or jumps. */
  back(player: number | null): void;
}) {
  /** Everybody's (null: every map). */
  let all: ReadonlySet<string> | null = null;
  const own = new Map<number, ReadonlySet<string>>();

  const of = (player: number | null): ReadonlySet<string> | null => (player === null ? undefined : own.get(player)) ?? all;
  const inGame = (player: number | null): boolean => of(player)?.has('gameplay') ?? true;

  return {
    /** Whether a player may use an action (undefined: every one). */
    active(player: number | null): ((action: { map: string }) => boolean) | undefined {
      const maps = of(player);
      return maps === null ? undefined : (action) => maps.has(action.map);
    },
    /** The maps for everybody (null: all of them), or with a `player` theirs alone (null: everybody's again). */
    set(maps: readonly string[] | null, player?: number): void {
      const here = [players.first(), ...players.others()];
      const away = here.filter((p) => !inGame(p));
      const now = names(maps);
      if (player === undefined) all = now;
      else if (now === null) own.delete(player);
      else own.set(player, now);
      for (const p of away) if (inGame(p)) players.back(p);
    },
  };
}
