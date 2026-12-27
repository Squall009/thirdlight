/**
 * Which input maps are in effect in a game, and the cursor that goes with them.
 *
 * A focused UI document's action map wins over the current game mode's maps; without either every map is active. In a
 * game of several players a document in one player's own part of the screen changes the maps of that player alone, and
 * the others play on. While a document over the whole screen has the focus, its map is everybody's.
 */
import type { Runtime } from '@thirdlight/runtime';

import { resolveCursorMode, type InputConfigLike } from './bindings';
import type { HostInputOwner } from './host-types';

type Maps = readonly string[] | null;

const keyOf = (maps: Maps): string => (maps === null ? '*' : maps.join(','));

export class HostMaps {
  private modes: Maps = null;
  private everybodys: Maps = null;
  /** The maps of players who have a document of their own in focus, by their number. */
  private readonly own = new Map<number, Maps>();
  /** What the input was told last (absent: every map; the player's: what everybody has). */
  private readonly told = new Map<number | undefined, string>();

  constructor(
    private readonly o: {
      readonly input: Pick<HostInputOwner, 'setActiveMaps' | 'applyCursor'>;
      readonly config: InputConfigLike | undefined;
      /** What is pressed now is not for the game, which goes on under a menu (one played on a server). */
      readonly held: () => boolean;
      /** The first player at this machine, whose the mouse is (null: nobody plays here). */
      readonly first: () => number | null;
    },
  ) {}

  /** The current game mode's maps (null: the game has no modes, or this one names none). */
  get mode(): Maps {
    return this.modes;
  }

  setMode(maps: Maps): void {
    if (keyOf(maps) === keyOf(this.modes)) return;
    this.modes = maps;
    this.apply();
  }

  /** A document has the focus, with its map (null: none has, or it has no map); `player`: it is in that player's own part of the screen. */
  setUi(maps: Maps, player?: number): void {
    if (player === undefined) this.everybodys = maps;
    else if (maps === null) this.own.delete(player);
    else this.own.set(player, maps);
    this.apply();
  }

  /** Tell the input what changed. */
  apply(): void {
    const held = this.o.held();
    const whole = held || this.everybodys !== null;
    this.tell(held ? [] : (this.everybodys ?? this.modes));
    for (const player of [...this.told.keys()]) if (player !== undefined && (whole || !this.own.has(player))) this.tell(null, player);
    if (!whole) for (const [player, maps] of this.own) this.tell(maps, player);
  }

  private tell(maps: Maps, player?: number): void {
    const key = keyOf(maps);
    if (key === (this.told.get(player) ?? '*')) return;
    if (maps === null) this.told.delete(player);
    else this.told.set(player, key);
    this.o.input.setActiveMaps?.(maps, player);
  }

  /**
   * The cursor, told to the input every frame: the ui map's setting while a menu is open or the game is paused, else a
   * script's request or the setting of the maps the first player has.
   */
  cursor(rt: Runtime): void {
    if (this.o.input.applyCursor === undefined) return;
    const first = this.o.first();
    const maps = this.everybodys ?? (first === null ? undefined : this.own.get(first)) ?? this.modes;
    this.o.input.applyCursor(resolveCursorMode(this.o.config, rt.isPaused === true ? 'menu' : maps, rt.cursorRequest?.() ?? null));
  }

  /** Every map again (the input outlives the host). */
  dispose(): void {
    for (const player of [...this.told.keys()]) this.tell(null, player);
  }
}
