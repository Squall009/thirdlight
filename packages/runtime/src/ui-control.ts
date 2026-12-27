/**
 * `ctx.ui` for one simulation phase: the scripts' side of the project UI
 * (view model, shown documents, tween and focus commands, the step's UI
 * events, the view the host draws over). The UI events are read in the
 * intent phase only, once per step. Whose UI a call means is asked at each
 * call: every script of a phase has the same `ctx.ui`.
 */
import type { BehaviorUi, BehaviorUiEvent, SimulationPhase } from './types';
import { MAX_FRAME_UI_EVENTS, UI_SECRET_MAX_CHARS, validateUiEvent, type UiEventRecord, type UiState, type UiSurface } from './ui';

const NO_EVENTS: readonly BehaviorUiEvent[] = Object.freeze([]);

export function createUiControl(ui: () => UiSurface, phase: SimulationPhase): BehaviorUi {
  // The step's events as delivered: a password's submit carries its text and `secret: true` (never the frame's length).
  const events = (): readonly BehaviorUiEvent[] => (phase === 'intent' ? (ui().events() as readonly BehaviorUiEvent[]) : NO_EVENTS);
  return Object.freeze({
    set: (path: string, value: unknown): boolean => ui().set(path, value),
    get: (path: string): unknown => ui().get(path),
    clear: (path: string): boolean => ui().clear(path),
    show: (docId: string, options?: { layer?: number; modal?: boolean }): boolean => ui().show(docId, options),
    hide: (docId: string): boolean => ui().hide(docId),
    isShown: (docId: string): boolean => ui().isShown(docId),
    play: (docId: string, tween: string, widgetId?: string): boolean => ui().command('play', docId, tween, widgetId),
    focus: (docId: string, widgetId: string, index?: number): boolean => ui().command('focus', docId, widgetId, undefined, index),
    setText: (docId: string, widgetId: string, text: string, index?: number): boolean => ui().setText(docId, widgetId, text, index),
    preloadImages: (assetIds: readonly string[]): boolean => ui().preloadImages(assetIds),
    view: () => ui().screenView(),
    events,
    event: (name: string): BehaviorUiEvent | null => events().find((e) => e.name === name) ?? null,
  });
}

/** `ctx.ui` for one phase, made once per phase and kept in `made`. */
export function uiControlOf(made: Map<SimulationPhase, BehaviorUi>, ui: () => UiSurface, phase: SimulationPhase): BehaviorUi {
  let c = made.get(phase);
  if (c === undefined) {
    c = createUiControl(ui, phase);
    made.set(phase, c);
  }
  return c;
}

/**
 * A UI event the host queues for the next sampled step (`Runtime.queueUiEvent`),
 * checked and put on `queue`; a refusal says why (`reason`, the field's `path`).
 */
export function queueUiEventChecked(ui: Pick<UiState, 'hasDocument'>, queue: UiEventRecord[], event: UiEventRecord, secrets: string[]): { ok: true } | { ok: false; message: string; reason: string; path?: string } {
  const checked = validateUiEvent(event, true);
  if (!checked.ok) return { ok: false, message: `UI event: ${checked.message}`, reason: 'ui_event', path: `/${checked.field}` };
  if ((checked.event.kind === 'show' || checked.event.kind === 'hide' || checked.event.kind === 'toggle') && !ui.hasDocument(checked.event.doc)) {
    return { ok: false, message: `no UI document "${checked.event.doc}"`, reason: 'ui_event' };
  }
  if (queue.length >= MAX_FRAME_UI_EVENTS * 4) return { ok: false, message: `at most ${MAX_FRAME_UI_EVENTS * 4} UI events may wait for the next step`, reason: 'pending' };
  const e = checked.event;
  if (e.secret === true) {
    // A password's text waits beside the queue; the frame (and so a recording) carries its length only.
    const text = (e.value as string).slice(0, UI_SECRET_MAX_CHARS);
    secrets.push(text);
    const { value: _text, ...rest } = e;
    queue.push(Object.freeze({ ...rest, secret: text.length }));
    return { ok: true };
  }
  queue.push(e);
  return { ok: true };
}
