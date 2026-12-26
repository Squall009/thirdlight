/**
 * The Players panel (Project Settings → Players): how many people play the
 * game together, how they join on this machine and what a joining player
 * plays as (`content.players`). Every edit is one `setPlayers` command (the
 * block panel's form).
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';
import type { DescriptorRegistry, PlayersConfig } from '@thirdlight/project-model';
import type { FieldContext } from '../DescriptorFields';
import { BlockPanel } from './BlockPanel';

interface Props {
  registry: DescriptorRegistry | null;
  players: PlayersConfig | null;
  fieldContext: FieldContext;
  error: string | null;
  /** `base`: the block the edit was made on (the edit is re-applied onto the block as it is at send time). */
  onSetPlayers: (next: PlayersConfig | null, base: PlayersConfig | null) => void;
}

/** What the add button makes: two players, the second joins with a press. */
export const NEW_PLAYERS: PlayersConfig = { max: 2 };

export function PlayersPanel(p: Props): JSX.Element {
  return (
    <BlockPanel<PlayersConfig>
      blockKey="players"
      title="Players"
      noun="players"
      hint={
        <>
          Several people in one game. All of them use the same input actions, each on their own devices: the first player has the keyboard, the mouse and one gamepad, the first they use, and each further player a gamepad of their own. Give each player a character with a player controller and set its <b>Player</b> number (1, 2, …); it waits outside the game until that player joins. Or name a prefab here, and every joining player gets a copy.
        </>
      }
      removeHint="Make it a game of one player again"
      added={NEW_PLAYERS}
      registry={p.registry}
      value={p.players}
      fieldContext={p.fieldContext}
      error={p.error}
      onSet={p.onSetPlayers}
    />
  );
}
