/**
 * File → Export game…'s body: the web export, what to pack beside it (programs to play the game with, dedicated servers
 * for others to join), what one export made (each build with its size and a Download, what was pruned, a packaging
 * failure with its reason) and the builds kept from earlier exports.
 */
import type { JSX } from 'react';
import { askedBuilds, BUILD_PLATFORMS, buildLabel, PLATFORM_LABELS, type BuildChoice, type BuildKind, type BuildView } from '../../session/export-builds';
import { formatBytes } from '../../session/format-bytes';
import type { ExportDialogState } from './useEditorDialogs';

export interface ExportDialogBodyProps {
  state: ExportDialogState;
  /** The game is played online: it can have a server. */
  online: boolean;
  exportGame: (asked: BuildChoice) => Promise<void>;
  setBuild: (kind: BuildKind, platform: string, on: boolean) => void;
  downloadExport: (dir: string) => Promise<void>;
  downloadBuild: (file: string) => Promise<void>;
}

function BuildRows(p: { builds: readonly (BuildView & { revision?: number })[]; download: (file: string) => Promise<void>; label: string }): JSX.Element {
  return (
    <ul className="tl-dialog__list" aria-label={p.label}>
      {p.builds.map((b) => (
        <li key={b.file}>
          {buildLabel(b.kind, b.platform)}
          {b.revision !== undefined ? `, revision ${b.revision}` : ''}: <code>{b.file}</code> ({formatBytes(b.bytes)}){' '}
          <button className="tl-btn" onClick={() => void p.download(b.file)}>
            Download
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The platforms of one kind to tick. */
function PlatformChoice(p: { kind: BuildKind; legend: string; hint?: string; disabled: boolean; chosen: BuildChoice; set: ExportDialogBodyProps['setBuild'] }): JSX.Element {
  const chosen: readonly string[] = p.chosen[p.kind];
  return (
    <fieldset className="tl-field" disabled={p.disabled}>
      <legend className="tl-field__label">{p.legend}</legend>
      {BUILD_PLATFORMS[p.kind].map((platform) => (
        <label key={platform} className="tl-field">
          <input type="checkbox" aria-label={`${p.kind} ${platform}`} checked={chosen.includes(platform)} onChange={(e) => p.set(p.kind, platform, e.target.checked)} />
          <span className="tl-field__label">{PLATFORM_LABELS[p.kind][platform]}</span>
        </label>
      ))}
      {p.hint !== undefined ? <p className="tl-field__hint">{p.hint}</p> : null}
    </fieldset>
  );
}

export function ExportDialogBody(p: ExportDialogBodyProps): JSX.Element {
  const { state } = p;
  const outcome = state.outcome;
  const asked = askedBuilds(state.choice, p.online);
  const packaging = state.busy && asked.desktop.length + asked.server.length > 0;
  return (
    <>
      <p>Builds the current revision into a standalone web game: a folder of static files that runs from any web server without Thirdlight.</p>
      <PlatformChoice kind="desktop" legend="Desktop (also builds a program to unpack and run)" disabled={state.busy} chosen={asked} set={p.setBuild} />
      <PlatformChoice
        kind="server"
        legend="Dedicated server (also builds a folder that runs the game for others to join)"
        hint={p.online ? 'Players need the game from the same export as the server.' : 'For a game that is played online: turn it on in the project settings, under Online play.'}
        disabled={state.busy || !p.online}
        chosen={asked}
        set={p.setBuild}
      />
      <button className="tl-btn" disabled={state.busy} onClick={() => void p.exportGame(asked)}>
        {packaging ? 'Exporting and packaging (about a minute per platform)…' : state.busy ? 'Exporting…' : 'Export now'}
      </button>
      {outcome !== null && outcome.outputDir !== undefined ? (
        <div className="tl-dialog__result">
          <p>
            Exported revision {outcome.revision}: {outcome.files > 0 ? `${outcome.files} files in ` : ''}
            <code>{outcome.outputDir}</code> under the server's export root.
          </p>
          <button className="tl-btn" onClick={() => void p.downloadExport(outcome.outputDir!)}>
            Download zip
          </button>
          {outcome.builds.length > 0 ? <BuildRows builds={outcome.builds} download={p.downloadBuild} label="builds made" /> : null}
          {outcome.pruned.length > 0 ? (
            <p>
              Deleted older builds:{' '}
              {outcome.pruned.map((b) => `${b.file} (${formatBytes(b.bytes)})`).join(', ')}.
            </p>
          ) : null}
        </div>
      ) : null}
      {outcome?.error !== undefined ? (
        <p className="tl-connect__message" role="alert">
          {outcome.error.build !== undefined ? `${outcome.error.build} (${outcome.error.reason ?? outcome.error.code}): ` : ''}
          {outcome.error.message}
        </p>
      ) : null}
      {state.error ? <p className="tl-connect__message">{state.error}</p> : null}
      {state.listing !== null && state.listing.length > 0 ? (
        <>
          <p>Builds kept from the exports so far (the newest of each kind and platform):</p>
          <BuildRows builds={state.listing} download={p.downloadBuild} label="builds kept" />
        </>
      ) : null}
    </>
  );
}
