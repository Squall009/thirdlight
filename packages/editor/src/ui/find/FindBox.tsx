/**
 * The find box (Ctrl/Cmd+K): one text finds the objects of every scene and
 * the items of the project of every kind, the closest names first
 * (session/find.ts). The arrows choose a row and Enter goes there: to the
 * object in the Scene view, into the item's editor. With Shift the row is
 * shown in its list instead, the Hierarchy or the project window. The last
 * row of each side leads to all it found there.
 *
 * Enter pressed before the answer to what was just typed is there waits for
 * it: what is chosen is always the first row of the text in the box.
 *
 * Display and intent only. Browser-only (React).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX, type KeyboardEvent } from 'react';

import type { SessionClient } from '../../session/client';
import { objectPlace, type FindRow, type FindSection } from '../../session/find';
import { kindIcon } from '../../session/item-icons';
import { shownKind } from '../../session/project-search';
import { iconSrc, objectIconFor, type IconTable } from '../../viewport/icons';
import type { FindBoxActions } from './useFindBox';
import { useFound } from './useFound';

export interface FindBoxProps {
  client: SessionClient;
  find: FindBoxActions;
  icons: IconTable;
  /** An item is open in front: of an object and an item of the same name, the item comes first. */
  itemsFirst: boolean;
}

const HEADINGS: Readonly<Record<FindSection['of'], string>> = { objects: 'Objects', items: 'Project' };
const count = (n: number): string => n.toLocaleString('en-US');
const rowKey = (r: FindRow): string => (r.type === 'object' ? `object:${r.object.id}` : r.type === 'item' ? `${r.item.kind}:${r.item.id}` : r.type);

export function FindBox({ client, find, icons, itemsFirst }: FindBoxProps): JSX.Element {
  const [typed, setTyped] = useState('');
  const [active, setActive] = useState(0);
  const { projection } = client;
  const { open: openScenes } = client.getSceneView();
  const found = useFound(typed, { objects: projection.listEntities(), openScenes, itemsFirst });
  const rows = useMemo(() => found.sections.flatMap((s) => s.rows), [found]);
  const at = Math.min(active, rows.length - 1);
  useEffect(() => setActive(0), [found.typed]);

  // The box takes the keyboard, and gives it back when it closes unless what was chosen took it.
  const input = useRef<HTMLInputElement | null>(null);
  useLayoutEffect(() => {
    const before = document.activeElement;
    input.current?.focus();
    return () => find.closed(before instanceof HTMLElement && before.isConnected ? before : null);
  }, [find]);

  const choose = (row: FindRow | undefined, inList: boolean): void => {
    if (row === undefined) return;
    if (row.type === 'object') find.object(row.object.id, inList);
    else if (row.type === 'item') find.item(row.item, inList);
    else find.all(row.type === 'allObjects' ? 'objects' : 'items', typed);
  };
  /** Enter pressed for a text whose answer is not there yet. */
  const waiting = useRef<{ typed: string; inList: boolean } | null>(null);
  useEffect(() => {
    const w = waiting.current;
    if (w === null || found.typed !== typed) return;
    waiting.current = null;
    if (w.typed === typed) choose(rows[0], w.inList);
  });

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (rows.length > 0) setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length);
    } else if (e.key === 'Enter') {
      if (found.typed === typed) choose(rows[at], e.shiftKey);
      else waiting.current = { typed, inList: e.shiftKey };
    } else if (e.key === 'Escape') find.close();
    // The box keeps the keyboard until it closes.
    else if (e.key !== 'Tab') return;
    e.preventDefault();
    e.stopPropagation();
  };

  const activeRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    // Not returned: a browser may answer a scroll with a promise, which is no cleanup.
    void activeRef.current?.scrollIntoView({ block: 'nearest' });
  }, [at, found]);

  let n = 0;
  return (
    <div className="tl-find__backdrop" onMouseDown={(e) => e.target === e.currentTarget && find.close()}>
      <div className="tl-find" role="dialog" aria-modal="true" aria-label="Find">
        <input
          ref={input}
          className="tl-find__input"
          role="combobox"
          aria-label="find an object or a project item"
          aria-expanded={rows.length > 0}
          aria-controls="tl-find-list"
          aria-autocomplete="list"
          {...(rows.length > 0 ? { 'aria-activedescendant': `tl-find-row-${at}` } : {})}
          placeholder="Find an object, script, material, scene…"
          spellCheck={false}
          autoComplete="off"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <div className="tl-find__list" id="tl-find-list" role="listbox" aria-label="found">
          {found.sections.map((s) => (
            <div key={s.of} role="group" aria-label={HEADINGS[s.of]}>
              <div className="tl-find__head" aria-hidden="true">
                {HEADINGS[s.of]} <span>{count(s.total)}</span>
              </div>
              {s.rows.map((row) => {
                const i = n++;
                return (
                  <div
                    key={rowKey(row)}
                    id={`tl-find-row-${i}`}
                    ref={i === at ? activeRef : undefined}
                    className={`tl-find__row${i === at ? ' is-active' : ''}`}
                    role="option"
                    aria-selected={i === at}
                    data-find={rowKey(row)}
                    // The box keeps the keyboard.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) => choose(row, e.shiftKey)}
                  >
                    <RowBody row={row} client={client} icons={icons} />
                  </div>
                );
              })}
            </div>
          ))}
          {found.error !== null && <div className="tl-find__note is-error" role="alert">The project’s items could not be searched: {found.error}</div>}
          {found.typed.trim() === '' ? (
            <div className="tl-find__note">
              Type part of a name: objects of every scene, and everything in the project. <kbd>t:material</kbd> or <kbd>t:object</kbd> keeps to one kind, <kbd>l:</kbd> to a label.
            </div>
          ) : (
            rows.length === 0 && found.error === null && <div className="tl-find__note">Nothing has “{found.typed.trim()}” in its name, id or file.</div>
          )}
        </div>
        <div className="tl-find__foot" aria-hidden="true">
          <span><kbd>↑</kbd> <kbd>↓</kbd> choose</span>
          <span><kbd>Enter</kbd> go there</span>
          <span><kbd>Shift+Enter</kbd> show it in its list</span>
          <span><kbd>Esc</kbd> close</span>
        </div>
      </div>
    </div>
  );
}

/** What a row says: the picture, the name, where it is, and what it is. */
function RowBody({ row, client, icons }: { row: FindRow; client: SessionClient; icons: IconTable }): JSX.Element {
  const { projection } = client;
  if (row.type === 'object') {
    const icon = objectIconFor(row.object, icons);
    // The scene is named where there are several.
    const scene = projection.scenes.length > 1 ? (projection.scenes.find((s) => s.sceneId === row.object.sceneId)?.name ?? null) : null;
    const folder = row.object.kind === 'folder';
    return (
      <>
        <img className="tl-find__icon" src={folder ? kindIcon('folder') : iconSrc(icon.kind)} alt="" />
        <span className="tl-find__name">{row.object.name}</span>
        <span className="tl-find__place">{objectPlace(row.object, (id) => projection.getEntity(id), scene)}</span>
        <span className="tl-find__kind">{folder ? 'folder' : icon.label.toLowerCase()}</span>
      </>
    );
  }
  if (row.type === 'item') {
    return (
      <>
        <img className="tl-find__icon" src={kindIcon(row.item.kind)} alt="" />
        <span className="tl-find__name">{row.item.name}</span>
        <span className="tl-find__place">{row.item.path ?? ''}</span>
        <span className="tl-find__kind">{shownKind(row.item.kind)}</span>
      </>
    );
  }
  return <span className="tl-find__all">{row.type === 'allObjects' ? `All ${count(row.count)} of the open scenes, in the Hierarchy` : `All ${count(row.count)}, in the Project window`}</span>;
}
