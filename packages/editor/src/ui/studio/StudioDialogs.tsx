/**
 * What the editor asks and says about Thirdlight Studio in dialogs: the
 * question before an update that would lose something, what an update could
 * not do, and where Studio is.
 *
 * Browser-only (React).
 */
import { useEffect, useState, type JSX } from 'react';

import type { StudioSetting } from '@thirdlight/protocol';

import type { SessionClient } from '../../session/client';
import { asSentence } from '../../session/studio-assets';
import { Dialog } from '../Dialog';
import type { StudioDialogsModel, StudioTalk } from './useStudio';

function Question(p: { ask: Extract<StudioTalk, { kind: 'ask' }>; dialogs: StudioDialogsModel }): JSX.Element {
  const { ask, dialogs } = p;
  const others = ask.paths.length - ask.concerns.length;
  return (
    <Dialog title="Before this update" onClose={dialogs.close}>
      <p>Nothing has been changed yet. With the update, this would happen:</p>
      {ask.concerns.map((c) => (
        <div key={c.path} className="tl-studio__concern">
          <b>{dialogs.nameOf(c.path)}</b>
          <ul>
            {c.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ))}
      <div className="tl-dialog__actions">
        <button className="tl-btn" onClick={dialogs.close}>
          Cancel
        </button>
        {others > 0 && (
          <button className="tl-btn" onClick={() => dialogs.goOn('others')}>
            Update only the other {others === 1 ? 'one' : others}
          </button>
        )}
        <button className="tl-btn tl-btn--primary" onClick={() => dialogs.goOn('all')}>
          Update {ask.paths.length === 1 ? 'it' : 'all'} anyway
        </button>
      </div>
    </Dialog>
  );
}

function Report(p: { report: Extract<StudioTalk, { kind: 'report' }>; onClose: () => void }): JSX.Element {
  const { done, lines } = p.report;
  return (
    <Dialog title="Update from Studio" onClose={p.onClose}>
      {done !== null && <p>{done}</p>}
      <ul>
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <div className="tl-dialog__actions">
        <button className="tl-btn" onClick={p.onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}

/** Where Studio is, for every project of this server. */
function Setting(p: { client: SessionClient; onClose: () => void }): JSX.Element {
  const { client } = p;
  const [now, setNow] = useState<StudioSetting | null>(null);
  const [text, setText] = useState('');
  const [said, setSaid] = useState<{ text: string; tone: 'ok' | 'bad' } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    void client.studio.setting().then((r) => {
      if (!live) return;
      if (!r.ok) return setSaid({ text: `The address could not be read: ${r.error.message}`, tone: 'bad' });
      setNow(r.studio);
      setText(r.studio.url ?? '');
    });
    return () => {
      live = false;
    };
  }, [client]);
  const set = async (url: string | null): Promise<void> => {
    setBusy(true);
    const r = await client.studio.set(url);
    setBusy(false);
    if (!r.ok) return setSaid({ text: asSentence(r.error.message), tone: 'bad' });
    setNow(r.studio);
    setText(r.studio.url ?? '');
    const { problem } = r.studio;
    if (r.studio.url === null) setSaid({ text: 'The editor asks no Studio any more.', tone: 'ok' });
    else setSaid(problem !== undefined && problem !== null ? { text: `The address is kept. ${asSentence(problem)}`, tone: 'bad' } : { text: 'Studio answers. What came from it is listed in the Studio tab at the bottom.', tone: 'ok' });
  };
  const fixed = now?.fixed === true;
  return (
    <Dialog title="Thirdlight Studio" onClose={p.onClose}>
      <p>Thirdlight Studio makes assets for your games. With its address, the editor shows which of them are out of date and brings them up to date. Without one, everything else works the same.</p>
      <form
        className="tl-studio__setting"
        onSubmit={(e) => {
          e.preventDefault();
          void set(text.trim() === '' ? null : text);
        }}
      >
        <label className="tl-field">
          <span className="tl-field__label">Its address, as in the browser (for every project of this server)</span>
          <input className="tl-input" aria-label="address of Thirdlight Studio" type="text" inputMode="url" placeholder="http://192.168.1.20:8080" value={text} disabled={now === null || fixed} onChange={(e) => setText(e.target.value)} />
        </label>
        {fixed && <p className="tl-note">This server's own settings name it, so it is changed there.</p>}
        {said !== null && <p className={said.tone === 'bad' ? 'tl-dialog__error' : 'tl-note'} role={said.tone === 'bad' ? 'alert' : 'status'}>{said.text}</p>}
        <div className="tl-dialog__actions">
          {now?.url !== null && now !== null && !fixed && (
            <button type="button" className="tl-btn" disabled={busy} onClick={() => void set(null)}>
              Use no Studio
            </button>
          )}
          <button type="submit" className="tl-btn tl-btn--primary" disabled={now === null || fixed || busy || text.trim() === (now.url ?? '')}>
            {busy ? 'Asking…' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function StudioDialogs(p: { dialogs: StudioDialogsModel; client: SessionClient | null }): JSX.Element {
  const { dialogs, client } = p;
  const { talk } = dialogs;
  return (
    <>
      {talk?.kind === 'ask' && <Question ask={talk} dialogs={dialogs} />}
      {talk?.kind === 'report' && <Report report={talk} onClose={dialogs.close} />}
      {dialogs.setting && client !== null && <Setting client={client} onClose={dialogs.closeSetting} />}
    </>
  );
}
