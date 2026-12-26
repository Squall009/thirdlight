/**
 * The Online play panel (Project Settings → Online play): that the game is
 * played online, where a server listens, and what whoever runs a server may
 * choose (`content.online`). Every edit is one `setOnline` command (the block
 * panel's form).
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';
import type { DescriptorRegistry, OnlineConfig, PlayersConfig } from '@thirdlight/project-model';
import type { FieldContext } from '../DescriptorFields';
import { BlockPanel } from './BlockPanel';

interface Props {
  registry: DescriptorRegistry | null;
  online: OnlineConfig | null;
  /** Who the game is for: online play needs several. */
  players: PlayersConfig | null;
  fieldContext: FieldContext;
  error: string | null;
  /** `base`: the block the edit was made on (the edit is re-applied onto the block as it is at send time). */
  onSetOnline: (next: OnlineConfig | null, base: OnlineConfig | null) => void;
}

export function OnlinePanel(p: Props): JSX.Element {
  const several = (p.players?.max ?? 1) >= 2;
  return (
    <BlockPanel<OnlineConfig>
      blockKey="online"
      title="Online play"
      noun="online play"
      hint={
        several || p.online !== null ? (
          <>
            Players on different machines in one game: on a server of its own (<b>File → Export game…</b> makes one), or on a home network with one of them hosting. How many can play is <b>Players → Most players</b>. The server decides what everybody shares; an object says who decides it with the component <b>Online sharing</b>.
          </>
        ) : (
          <>
            Online play is for a game of several players: say how many under <b>Players</b> first.
          </>
        )
      }
      removeHint="Make it a game played on one machine again"
      added={{}}
      registry={p.registry}
      value={p.online}
      fieldContext={p.fieldContext}
      error={p.error}
      onSet={p.onSetOnline}
    />
  );
}
