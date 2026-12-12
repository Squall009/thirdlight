/**
 * The network endpoints (project settings): the servers the game may connect
 * to. A script opens a connection by an endpoint's id, never by an address;
 * Play connects to the Play address when one is set, an export to the
 * address (written to network.json beside index.html, where it can be
 * changed on the server). "Player chooses" lets the game pass the address a
 * player typed (`ctx.net.open(id, { url })`); the address fields are then
 * only its default. A field commits on Enter or when it loses focus;
 * every edit is one `setNetEndpoints` command (the whole list), and the
 * backend checks the addresses.
 */
import { useState, type JSX } from 'react';
import type { NetEndpoint } from '@thirdlight/project-model';
import { NET_ADDRESS_PLAYER } from '@thirdlight/project-model/net-endpoints';

interface Props {
  endpoints: readonly NetEndpoint[];
  error: string | null;
  onSetEndpoints: (endpoints: NetEndpoint[]) => void;
}

type Field = 'id' | 'url' | 'playUrl';

/** The list with one field of one row changed (an empty Play address, or an empty default of a player-chosen endpoint, removes it). */
export function editedEndpoints(list: readonly NetEndpoint[], row: number, field: Field, value: string): NetEndpoint[] {
  return list.map((e, i) => {
    if (i !== row) return { ...e };
    const v = value.trim();
    if (field === 'playUrl' || (field === 'url' && e.address === NET_ADDRESS_PLAYER)) {
      const rest = { ...e };
      delete rest[field];
      return v === '' ? rest : { ...rest, [field]: v };
    }
    return { ...e, [field]: v };
  });
}

/** The list with one row's address chosen by the player (on) or fixed (off). */
export function withPlayerChooses(list: readonly NetEndpoint[], row: number, on: boolean): NetEndpoint[] {
  return list.map((e, i) => {
    if (i !== row) return { ...e };
    const rest = { ...e };
    delete rest.address;
    return on ? { ...rest, address: NET_ADDRESS_PLAYER } : rest;
  });
}

/** A free id for a new row (`server`, `server-2`, …). */
export function newEndpointId(list: readonly NetEndpoint[]): string {
  const ids = new Set(list.map((e) => e.id));
  if (!ids.has('server')) return 'server';
  for (let n = 2; ; n += 1) if (!ids.has(`server-${n}`)) return `server-${n}`;
}

export function NetEndpointsPanel({ endpoints, error, onSetEndpoints }: Props): JSX.Element {
  // Only the fields being typed in ("row:field" → text); the others show the stored values.
  const [drafts, setDrafts] = useState<ReadonlyMap<string, string>>(new Map());
  const keyOf = (row: number, field: Field): string => `${row}:${field}`;
  const drop = (key: string): void => {
    const rest = new Map(drafts);
    rest.delete(key);
    setDrafts(rest);
  };
  const commit = (row: number, field: Field): void => {
    const key = keyOf(row, field);
    const draft = drafts.get(key);
    if (draft === undefined) return;
    drop(key);
    if (draft.trim() === (endpoints[row]?.[field] ?? '')) return;
    onSetEndpoints(editedEndpoints(endpoints, row, field, draft));
  };
  const input = (row: number, field: Field, label: string, placeholder: string): JSX.Element => (
    <input
      className="tl-tags__name-input"
      aria-label={`${label} of endpoint ${row + 1}`}
      placeholder={placeholder}
      value={drafts.get(keyOf(row, field)) ?? endpoints[row]?.[field] ?? ''}
      onChange={(e) => setDrafts(new Map(drafts).set(keyOf(row, field), e.target.value))}
      onBlur={() => commit(row, field)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit(row, field);
        if (e.key === 'Escape') drop(keyOf(row, field));
      }}
    />
  );
  return (
    <div className="tl-panel tl-tags" aria-label="network endpoints">
      <div className="tl-panel__title">Network endpoints — {endpoints.length}</div>
      <p className="tl-tags__hint">
        The servers the game may connect to. A script opens one by its id (ctx.net.open). Play connects to the Play address when there is one (wss://, or ws:// for localhost and private addresses); an exported game connects to the address (wss:// only), written to network.json beside index.html, where it can be changed without exporting again. With "Player chooses" the game passes the address a player typed (ctx.net.open(id, &#123; url &#125;): wss://, in Play also ws:// to localhost or 127.0.0.1); the addresses are then only the default.
      </p>
      <ul className="tl-tags__list">
        {endpoints.map((e, row) => (
          <li key={`${row}:${e.id}`} className="tl-tags__row" data-net-endpoint={e.id}>
            {input(row, 'id', 'Id', 'id')}
            {input(row, 'url', 'Address', e.address === NET_ADDRESS_PLAYER ? 'default (optional)' : 'wss://game.example.com/socket')}
            {input(row, 'playUrl', 'Play address', e.address === NET_ADDRESS_PLAYER ? 'Play default (optional)' : 'Play address (optional)')}
            <label className="tl-tags__hint">
              <input type="checkbox" aria-label={`Player chooses the address of endpoint ${row + 1}`} checked={e.address === NET_ADDRESS_PLAYER} onChange={(ev) => onSetEndpoints(withPlayerChooses(endpoints, row, ev.target.checked))} />
              Player chooses
            </label>
            <button type="button" className="tl-btn" aria-label={`Remove endpoint ${e.id}`} onClick={() => onSetEndpoints(endpoints.filter((_, i) => i !== row).map((x) => ({ ...x })))}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="tl-btn" onClick={() => onSetEndpoints([...endpoints.map((x) => ({ ...x })), { id: newEndpointId(endpoints), url: 'wss://localhost/' }])}>
        Add endpoint
      </button>
      {error !== null && <div className="tl-prop__error">{error}</div>}
    </div>
  );
}
