/**
 * Choosing in the Scene view with Ctrl (Cmd) held: a click takes the object
 * under the pointer in or out of the selection, also through a gizmo handle
 * (which covers its neighbours); a drag draws a box and chooses what lies
 * inside it, with Shift beside what is chosen. Without the key a left drag
 * orbits. A tool or an edit mode that owns the left button keeps it.
 *
 * Browser-only (DOM events).
 */
import { boxBetween, ScreenBox, type ClientBox, type ClientPoint } from './screen-box';
import { CLICK_SLOP_PX, type SceneTool, type ToolPress, type ToolRelease } from './tool-input';

export interface SelectToolHost {
  canvas(): HTMLElement;
  /** Clicks choose objects now (no tool is armed, no edit mode is open). */
  free(): boolean;
  clicked(e: PointerEvent): void;
  boxed(box: ClientBox, add: boolean): void;
}

export class SelectTool implements SceneTool {
  readonly name = 'select';
  private press: (ClientPoint & { dragged: boolean }) | null = null;
  private readonly frame = new ScreenBox();

  constructor(private readonly host: SelectToolHost) {}

  /** Never: without the key held the left button stays the view's, and the gizmo stays. */
  armed(): boolean {
    return false;
  }

  pointerDown(e: PointerEvent): ToolPress {
    if (!(e.ctrlKey || e.metaKey) || !this.host.free()) return null;
    this.press = { x: e.clientX, y: e.clientY, dragged: false };
    return 'capture';
  }

  pointerMove(e: PointerEvent): boolean {
    const from = this.press;
    if (from === null) return false;
    const at = { x: e.clientX, y: e.clientY };
    if (Math.hypot(at.x - from.x, at.y - from.y) > CLICK_SLOP_PX) from.dragged = true;
    if (from.dragged) this.frame.draw(this.host.canvas(), boxBetween(from, at));
    return true;
  }

  pointerUp(e: PointerEvent): ToolRelease {
    const from = this.press;
    if (from === null) return null;
    this.cancel();
    if (from.dragged) this.host.boxed(boxBetween(from, { x: e.clientX, y: e.clientY }), e.shiftKey);
    else this.host.clicked(e);
    return 'stop';
  }

  cancel(): boolean {
    if (this.press === null) return false;
    this.press = null;
    this.frame.clear();
    return true;
  }
}
