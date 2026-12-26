/**
 * The Game shell panel — the menus around a game that plays as
 * a scene and its HUD, as the project's UI documents (`content.shell`): the
 * title, pause, settings, controls, save and load screens, the HUD documents
 * shown while playing, the scene list (each scene's player spawn), whether
 * the pause may open and a debug status line. Every edit is one `setShell`
 * command (the block panel's form).
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';
import type { DescriptorRegistry, GameShell } from '@thirdlight/project-model';
import type { FieldContext } from './DescriptorFields';
import { BlockPanel } from './settings/BlockPanel';

interface Props {
  registry: DescriptorRegistry | null;
  shell: GameShell | null;
  fieldContext: FieldContext;
  error: string | null;
  /** `base`: the shell the edit was made on (the edit is re-applied onto the shell as it is at send time). */
  onSetShell: (next: GameShell | null, base: GameShell | null) => void;
}

export function ShellPanel(p: Props): JSX.Element {
  return (
    <BlockPanel<GameShell>
      blockKey="shell"
      title="Game shell"
      noun="game shell"
      hint={
        <>
          The menus around the game and its HUD, drawn with the project&apos;s UI documents (make them in the project window: create ▾ → UI document). A title shows before play; pause, settings, controls, save and load screens open from buttons with engine actions; the HUD documents show while the game plays and bind to <code>$flow.counters</code>, <code>$flow.health</code>, <code>$flow.prompts</code> or script values.
        </>
      }
      removeHint="Remove the shell (the game starts at once, with no menus)"
      added={{}}
      registry={p.registry}
      value={p.shell}
      fieldContext={p.fieldContext}
      error={p.error}
      onSet={p.onSetShell}
    />
  );
}
