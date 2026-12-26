/**
 * File → Export game…'s body: the web export, the desktop platforms to build with it, what one export made (each
 * build with its size and a Download, what was pruned, a packaging failure with its reason) and the desktop builds
 * already on the server.
 */
import type { JSX } from 'react';
import { DESKTOP_PLATFORMS } from '@thirdlight/protocol';
import { DESKTOP_PLATFORM_LABELS, type DesktopBuildView, type DesktopPlatform } from '../../session/desktop-export';
import { formatBytes } from '../../session/format-bytes';
import type { ExportDialogState } from './useEditorDialogs';

export interface ExportDialogBodyProps {
  state: ExportDialogState;
  exportGame: () => Promise<void>;
  setDesktopPlatform: (platform: DesktopPlatform, on: boolean) => void;
  downloadExport: (dir: string) => Promise<void>;
  downloadDesktopBuild: (file: string) => Promise<void>;
}

function BuildRows(p: { builds: readonly (DesktopBuildView & { revision?: number })[]; download: (file: string) => Promise<void>; label: string }): JSX.Element {
  return (
    <ul className="tl-dialog__list" aria-label={p.label}>
      {p.builds.map((b) => (
        <li key={b.file}>
          {DESKTOP_PLATFORM_LABELS[b.platform]}
          {b.revision !== undefined ? `, revision ${b.revision}` : ''}: <code>{b.file}</code> ({formatBytes(b.bytes)}){' '}
          <button className="tl-btn" onClick={() => void p.download(b.file)}>
            Download
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ExportDialogBody(p: ExportDialogBodyProps): JSX.Element {
  const { state } = p;
  const outcome = state.outcome;
  const packaging = state.busy && state.choice.length > 0;
  return (
    <>
      <p>Builds the current revision into a standalone web game: a folder of static files that runs from any web server without Thirdlight.</p>
      <fieldset className="tl-field" disabled={state.busy}>
        <legend className="tl-field__label">Desktop (also builds a program to unpack and run)</legend>
        {DESKTOP_PLATFORMS.map((platform) => (
          <label key={platform} className="tl-field">
            <input type="checkbox" aria-label={`desktop ${platform}`} checked={state.choice.includes(platform)} onChange={(e) => p.setDesktopPlatform(platform, e.target.checked)} />
            <span className="tl-field__label">{DESKTOP_PLATFORM_LABELS[platform]}</span>
          </label>
        ))}
      </fieldset>
      <button className="tl-btn" disabled={state.busy} onClick={() => void p.exportGame()}>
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
          {outcome.desktop.length > 0 ? <BuildRows builds={outcome.desktop} download={p.downloadDesktopBuild} label="desktop builds made" /> : null}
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
          {outcome.error.platform !== undefined ? `${DESKTOP_PLATFORM_LABELS[outcome.error.platform]} (${outcome.error.reason ?? outcome.error.code}): ` : ''}
          {outcome.error.message}
        </p>
      ) : null}
      {state.error ? <p className="tl-connect__message">{state.error}</p> : null}
      {state.listing !== null && state.listing.length > 0 ? (
        <>
          <p>Desktop builds on the server (the newest of each platform is kept):</p>
          <BuildRows builds={state.listing} download={p.downloadDesktopBuild} label="desktop builds on the server" />
        </>
      ) : null}
    </>
  );
}
