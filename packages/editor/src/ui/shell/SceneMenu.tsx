/** The Scene view's right-click menu, while it is open (the click chose what was under it: `onMenu` in the mount). */
import { useCallback, type JSX } from 'react';
import { ContextMenu } from '../ContextMenu';
import { hierarchyContextMenu, sceneContextMenu } from './menus';
import type { EditorModel } from './useEditorModel';

export function SceneMenu({ m }: { m: EditorModel }): JSX.Element | null {
  const { sceneMenuAt: at, setSceneMenuAt, viewportRef, selection, playControls, sceneEditing, prefab } = m;
  const close = useCallback(() => setSceneMenuAt(null), [setSceneMenuAt]);
  if (at === null) return null;
  const items = sceneContextMenu({
    playHere: () => void playControls.here(at),
    pasteHere: sceneEditing.clipboardRef.current === null ? null : () => void sceneEditing.paste(at),
    goToChosen: () => viewportRef.current?.framing.goTo(selection.ids),
    goToLevel: () => viewportRef.current?.framing.goToLevel(),
    chosen: selection.ids.length === 0 ? null : hierarchyContextMenu(sceneEditing, () => void prefab.createPrefabFromSelection()),
  });
  return <ContextMenu at={at} items={items} label="Scene view context menu" onClose={close} />;
}
