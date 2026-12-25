/**
 * Play's keys: Ctrl/Cmd+Enter starts the game and stops it again, with Shift
 * it starts from here (where the pointer, or else the view, is). The editor
 * listens for them, and so does the game's page: it has the keyboard while
 * the game plays.
 *
 * Pure: no DOM.
 */
export type PlayKey = 'play' | 'playHere';

type Pressed = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat'>;

/** Which of Play's keys was pressed (null: none; a key held down counts once). */
export function playKeyOf(e: Pressed): PlayKey | null {
  if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || e.altKey || e.repeat) return null;
  return e.shiftKey ? 'playHere' : 'play';
}
