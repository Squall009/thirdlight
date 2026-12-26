/**
 * Importing what is chosen in the project window again, with other settings:
 * thousands of pictures encoded to KTX2, the images of every model in a
 * folder taken out, in one command and one undo. A setting left as it is
 * keeps each file's own. The backend works on the files for as long as they
 * take (the status bar counts them) and the editor stays usable meanwhile;
 * what could not be imported stays as it was, and is listed with the reason.
 *
 * Browser-only (React).
 */
import { useRef, useState, type JSX } from 'react';

import { describeReimport, reimportChoices, type AssetUpdateView, type ReimportSettings } from '../../session/asset-reimport';
import { countOf, type ProjectItem, type ProjectSelection } from '../../session/project-items';
import type { ItemActions } from './useItemActions';

export interface ImportAgainDeps {
  readonly actions: ItemActions | undefined;
  /** Show an asset that stayed as it was. */
  readonly onShow: (item: ProjectItem) => void;
  /** The files are imported (or refused): the window shows what it says. */
  readonly onError: (message: string | null) => void;
}

export interface ImportAgain {
  /** Ask how to import a selection again. */
  start(sel: ProjectSelection): void;
  /** Whether a question or a result shows; `close` puts it away. */
  readonly open: boolean;
  close(): void;
  readonly panel: JSX.Element | null;
}

type Step = { readonly at: 'ask'; readonly sel: ProjectSelection } | { readonly at: 'busy'; readonly what: string } | { readonly at: 'done'; readonly report: AssetUpdateView };

/** How many of the assets that stay as they were are listed. */
const LISTED = 256;

/** The setting's values as the menus offer them; '' keeps each file's own. */
type Yes = '' | 'yes' | 'no';
const yes = (v: Yes): boolean | undefined => (v === '' ? undefined : v === 'yes');

export function useImportAgain(d: ImportAgainDeps): ImportAgain {
  const [step, setStep] = useState<Step | null>(null);
  /** What shows now, for an import that ends while something else does. */
  const shown = useRef<Step | null>(null);
  /** Results of imports that ended meanwhile: each shows once what is open is closed. */
  const waiting = useRef<Step[]>([]);
  const show = (s: Step | null): void => {
    shown.current = s;
    setStep(s);
  };
  const close = (): void => show(waiting.current.shift() ?? null);
  const [ktx2, setKtx2] = useState<'' | NonNullable<ReimportSettings['ktx2']>>('');
  const [extract, setExtract] = useState<Yes>('');
  const [levels, setLevels] = useState<Yes>('');

  const start = (sel: ProjectSelection): void => {
    if (d.actions === undefined || !reimportChoices(sel).any) return;
    setKtx2('');
    setExtract('');
    setLevels('');
    show({ at: 'ask', sel });
  };

  const importNow = async (sel: ProjectSelection): Promise<void> => {
    if (d.actions === undefined) return;
    const { textures, models } = reimportChoices(sel);
    const [extractTextures, generateLods] = [yes(extract), yes(levels)];
    d.onError(null);
    const working: Step = { at: 'busy', what: countOf(sel) };
    show(working);
    const r = await d.actions.importAgain(sel, {
      ...(textures && ktx2 !== '' ? { ktx2 } : {}),
      ...(models && extractTextures !== undefined ? { extractTextures } : {}),
      ...(models && generateLods !== undefined ? { generateLods } : {}),
    });
    if (r.ok) waiting.current.push({ at: 'done', report: r.report });
    else d.onError(r.message);
    if (shown.current === working || shown.current === null) close();
  };

  const yesNo = (label: string, hint: string, value: Yes, set: (v: Yes) => void): JSX.Element => (
    <label title={hint}>
      {label}
      <select className="tl-input tl-input--small" aria-label={label} value={value} onChange={(e) => set(e.target.value as Yes)}>
        <option value="">as each is now</option>
        <option value="yes">yes</option>
        <option value="no">no</option>
      </select>
    </label>
  );

  const ask = (sel: ProjectSelection): JSX.Element => {
    const { textures, models } = reimportChoices(sel);
    return (
      <div className="tl-project__batch-line">
        <strong>Import {countOf(sel)} again</strong>
        {textures && (
          <label title="How the PNG, JPEG and WebP pictures are imported from now on; KTX2 takes far less video memory and streams, and encoding takes seconds a picture">
            pictures
            <select className="tl-input tl-input--small" aria-label="pictures" autoFocus value={ktx2} onChange={(e) => setKtx2(e.target.value as typeof ktx2)}>
              <option value="">as each is now</option>
              <option value="color">KTX2: colour</option>
              <option value="normal">KTX2: normal maps</option>
              <option value="data">KTX2: masks and data</option>
              <option value="none">as the files are</option>
            </select>
          </label>
        )}
        {models && yesNo('textures out of models', 'The images inside the GLB models become texture assets the models share', extract, setExtract)}
        {models && yesNo('levels of detail', 'Coarser versions made for the GLB models that have none of their own, each drawn from where it cannot be told from the full model; characters drawn by the dozen need them', levels, setLevels)}
        <button className="tl-btn tl-btn--small" onClick={() => void importNow(sel)}>
          import again
        </button>
        <button className="tl-btn tl-btn--small" onClick={close}>
          cancel
        </button>
        <span>With nothing changed here, only files that changed on disk are read again.</span>
      </div>
    );
  };

  const panel = step !== null && (
    <div className="tl-project__batch" role="group" aria-label="import again" data-testid="project-import-again">
      {step.at === 'ask' && ask(step.sel)}
      {step.at === 'busy' && <div className="tl-project__batch-line">Importing {step.what} again… You can keep working; the status bar counts the files.</div>}
      {step.at === 'done' && (
        <>
          <div className="tl-project__batch-line">
            <strong>{describeReimport(step.report)}</strong>
            {step.report.failed.length > 0 && <span>{step.report.failed.length.toLocaleString('en-US')} stay{step.report.failed.length === 1 ? 's' : ''} as {step.report.failed.length === 1 ? 'it was' : 'they were'}:</span>}
            <button className="tl-btn tl-btn--small" onClick={close}>
              close
            </button>
          </div>
          {step.report.failed.length > 0 && (
            <ul className="tl-project__kept" aria-label="what stays as it was and why">
              {step.report.failed.slice(0, LISTED).map((f) => (
                <li key={f.assetId}>
                  <button onClick={() => d.onShow({ kind: 'asset', id: f.assetId })} title={f.file ?? 'Show it in the Inspector'}>
                    {f.assetId}
                  </button>
                  <span title={f.message}>{f.message}</span>
                </li>
              ))}
              {step.report.failed.length > LISTED && <li>and {(step.report.failed.length - LISTED).toLocaleString('en-US')} more</li>}
            </ul>
          )}
        </>
      )}
    </div>
  );
  return { start, open: step !== null && step.at !== 'busy', close: () => void (shown.current?.at !== 'busy' && close()), panel: panel === false ? null : panel };
}
