/**
 * The project window's questions about many files at once (delete, import
 * again), above its list: one at a time, asking the one puts the other away.
 *
 * Browser-only (React).
 */
import type { JSX } from 'react';

import type { ProjectSelection } from '../../session/project-items';
import { useDeleteChosen, type DeleteDeps } from './useDeleteChosen';
import { useImportAgain, type ImportAgainDeps } from './useImportAgain';

export interface BatchPanels {
  askDelete(sel: ProjectSelection): void;
  askImportAgain(sel: ProjectSelection): void;
  /** Whether a question or a result shows; `close` puts it away. */
  readonly open: boolean;
  close(): void;
  readonly panels: JSX.Element;
}

export function useBatchPanels(d: DeleteDeps & ImportAgainDeps): BatchPanels {
  const deleting = useDeleteChosen(d);
  const importing = useImportAgain(d);
  return {
    askDelete: (sel) => {
      importing.close();
      deleting.start(sel);
    },
    askImportAgain: (sel) => {
      deleting.close();
      importing.start(sel);
    },
    open: deleting.open || importing.open,
    close: () => (deleting.open ? deleting.close() : importing.close()),
    panels: (
      <>
        {deleting.panel}
        {importing.panel}
      </>
    ),
  };
}
