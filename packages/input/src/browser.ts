/**
 * The single explicit browser listener owner.
 *
 * This is the **only** module in `@thirdlight/input` that resolves `window`,
 * `document` or `navigator`; its parts (`browser-pointer`, `browser-pads`,
 * `browser-rebind`, `browser-ui`, `browser-keys`,
 * `browser-status`) get what it resolved passed in. It owns
 * every listener it installs,
 * reduces raw events and `Navigator.getGamepads()` to plain device state,
 * and delegates all mapping to the action evaluator: every action, `move` and
 * `jump` included, reads its own bindings and processors. It never throws into the caller and never pretends the
 * gamepad API works: a blocked/insecure/absent API degrades to keyboard-only
 * with a structured `input_unavailable` diagnostic.
 *
 * Failure handling covered here:
 *  - blocked / insecure API → `input_unavailable` once per attach;
 *  - absent or non-standard device → keyboard-only / `input_mapping_unsupported`;
 *  - reconnect and **index reuse** → the active pad is keyed by `index`+`id`,
 *    and a changed id at a reused index is treated as a disconnect;
 *  - keyboard auto-repeat (`event.repeat === true`) → ignored entirely;
 *  - hidden tab / focus loss / `pagehide` → held state cleared, and a fresh
 *    activation so resume cannot produce a phantom `pressed`;
 *  - typing in the inspector → editable `event.target` events are suppressed
 *    (detected per event, never via `document.activeElement`), and focus
 *    entering an editable element suspends the binding;
 *  - cleanup → `detach()`/`dispose()` remove every listener and clear held
 *    state, idempotently.
 */
import type { ActionFrame, ActionSource, InputStatusEntry, PadRequest, SettingsPadBinding } from '@thirdlight/runtime';
import { createMenuController, MENU_CONFIRM_CODES, MENU_GAMEPAD_CONFIRM_BUTTON, type MenuSample } from './menu';
import { actionKeys, bindsPixels, bindsPointerButton, bindsTouchpad, bindsWheel, createActionEvaluator, DEFAULT_INPUT_CONFIG, letGo, type InputConfigLike, type PadState, type RawDeviceState } from './actions';
import { createDeviceInUse, type DeviceInUse } from './browser-in-use';
import { createKeyboard, isEditableTarget, type KeyboardEventLike } from './browser-keys';
import { clipDeviceId, createPadTracker, padState } from './browser-pads';
import { createPointerChannel } from './browser-pointer';
import { createRebind, type CaptureInputOptions, type CapturedInput } from './browser-rebind';
import { createInputStatus } from './browser-status';
import { createPadHold } from './browser-hold';
import { createUiChannel, uiKeys, type UiKeys, type UiSample } from './browser-ui';
import { createPadExtras, type PadAbilities, type PadNow } from './pad-extras';
import { browserPadLinks } from './pad-links';
import { createPlayerDevices, touchOf, type LocalPlayers } from './player-devices';
import { createPlayerMaps } from './player-maps';
import { VIRTUAL_PAD_ID } from '@thirdlight/project-model/input';
import { PAD_IN_USE_AXIS } from './virtual-pad';
import type { InputBindingOptions } from './types';

export type { CaptureInputOptions, CapturedInput } from './browser-rebind';
export type { UiSample } from './browser-ui';
export type { PadAbilities, PadNow } from './pad-extras';
export type { LocalPlayers } from './player-devices';

interface VisibilityEventLike {
  target?: unknown;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message.slice(0, 200);
  return String(error).slice(0, 200);
}

function neutral(stepIndex: number): ActionFrame {
  return { stepIndex };
}

/** The keyboard and the mouse of a player who has neither. */
const NO_KEYBOARD: Pick<RawDeviceState, 'keys' | 'pressedKeys' | 'pointer'> = { keys: new Set(), pressedKeys: new Set(), pointer: null };
const CONFIRM_CODES: ReadonlySet<string> = new Set(MENU_CONFIRM_CODES);
const without = (codes: ReadonlySet<string>): Set<string> => new Set([...codes].filter((c) => !CONFIRM_CODES.has(c)));
const releaseConfirm = (pad: PadState): PadState => letGo(pad, (button) => button === MENU_GAMEPAD_CONFIRM_BUTTON);

/** The device state without the menu confirm the host consumed (its keys, or the active pad's confirm button). */
function withoutConfirm(raw: RawDeviceState, suppressed: { readonly keyboard: boolean; readonly gamepad: boolean }, activeSlot: number | null): RawDeviceState {
  const padOff = suppressed.gamepad && raw.gamepad !== null;
  return {
    ...raw,
    ...(suppressed.keyboard ? { keys: without(raw.keys), pressedKeys: without(raw.pressedKeys) } : {}),
    ...(padOff ? { gamepad: releaseConfirm(raw.gamepad!), pads: (raw.pads ?? []).map((p, i) => (p !== null && i === activeSlot ? releaseConfirm(p) : p)) } : {}),
  };
}

/**
 * Make the game surface receive keyboard input: a canvas is not focusable by
 * default, so keys would never reach the keydown listener. Gives it a tab
 * stop, focuses it now and whenever it is clicked. Returns the release of
 * the click listener (a page that composes the game again on the same
 * canvas — a new Play snapshot — must not pile up listeners).
 */
export function focusGameSurface(el: HTMLElement): () => void {
  if (el.tabIndex < 0) el.tabIndex = 0;
  el.style.outline = 'none';
  const onDown = (): void => el.focus();
  el.addEventListener('pointerdown', onDown);
  el.focus();
  return () => el.removeEventListener('pointerdown', onDown);
}

/** What `attachBrowserInput` returns: the runtime's `ActionSource` and the binding's own controls. */
export interface BrowserInputSource extends ActionSource {
  /** Remove every listener and clear held state; idempotent. */
  detach(): void;
  /** Alias of `detach` (input.md disposal). */
  dispose(): void;
  /** The structured unavailable state, or `null` while the API is usable. */
  unavailable(): { reason: 'gamepad' | 'environment'; message: string } | null;
  /** `true` until `detach()`; a detached source samples neutral frames. */
  readonly attached: boolean;
  /**
   * The bounded semantic menu channel: one
   * plain-data sample, latches cleared on read. Consumed by the game host,
   * never by the runtime ActionFrame.
   */
  sampleMenu(): MenuSample;
  /** The host consumed a confirm sample: the held press now needs a release. */
  markConfirmConsumed(): void;
  /**
   * The next menu edge (the `ui` actions' keys, pad D-pad/stick/A/B/Start), one per call in arrival order. Called
   * every host frame; `drop` (no menu has focus) discards the queued edges and returns none.
   */
  sampleUi(drop?: boolean): UiSample;
  /**
   * A pad keyboard is open (true) or closed (false): the pad the menus read (the one that opened it) is held out of
   * the frames while it is open (buttons, sticks and triggers at rest, its presses not the frame's), other pads are
   * not; after it closes, what that pad still holds stays at rest until it is let go. The menus still read the pad.
   * `player`: the keyboard is in that player's own part of the screen, and it is their pad.
   */
  holdPad(on: boolean, player?: number): void;
  /** Rebind at runtime (a player's settings); held state is cleared. */
  configure(inputConfig: InputConfigLike): void;
  /** Hand the next key press to `onKey` (Escape gives null); returns a cancel function. */
  captureKey(onKey: (code: string | null) => void): () => void;
  /**
   * Hand the next pad button pressed (a fresh press — a button
   * already held when the capture starts must be released first) to
   * `onButton`; the Escape key gives null. Polled by `sampleUi` (the host
   * calls it every frame).
   * Returns a cancel function.
   */
  capturePadButton(onButton: (button: number | null) => void): () => void;
  /** The device the player used last (a key press, or a pad button/stick) — the HUD names its bindings. */
  activeDevice(): 'keyboard' | 'gamepad';
  /**
   * The device used last with the active gamepad's id (the
   * browser's `Gamepad.id`, clipped; null without an active pad) — glyphs
   * name the pad family from it — and what the player's gamepad can do past its buttons.
   */
  activeDeviceInfo(): DeviceInUse;
  /** A virtual pad (an input exercise's) was used: it becomes the last-used device, as a real pad does. */
  useVirtualPad(): void;
  /**
   * Listen for the next input for a rebind — a key (not
   * auto-repeat), a mouse button or wheel notch over the view, a fresh pad
   * button press or a pad axis pushed past half way from where it rested —
   * from the devices asked for. A cancel key gives null. Returns a cancel
   * function (the host times the listening out).
   */
  captureInput(options: CaptureInputOptions, onInput: (input: CapturedInput | null) => void): () => void;
  /**
   * What the host adds to the next sampled frame (`ActionFrame.input`:
   * the device, the bindings, rebind outcomes) — called once per sample; null removes it.
   */
  setFrameInput(source: (() => InputStatusEntry | undefined) | null): void;
  /**
   * Only the actions of these maps feed the frame (null: every
   * map) — the host switches to a focused UI document's map. When a map
   * comes back, a control still held must be released before it acts.
   * `player`: for that player at this machine alone, in place of what all
   * of them have (null: they have what all have again).
   */
  setActiveMaps(maps: readonly string[] | null, player?: number): void;
  /**
   * The cursor the game wants now (the host resolves it every
   * frame from the input map and a script's request): locked → pointer lock
   * on the view (taken on the next click in the view when the browser wants
   * a gesture), free → released. The cursor is hidden while locked or while
   * a gamepad drives.
   */
  applyCursor(mode: 'free' | 'locked'): void;
  /**
   * The UI hit test (x, y fractions of the view; null: none).
   * The pointer over an element the test hits is still tracked (a move over
   * the page's UI updates the position) and the frame's pointer reports
   * `overUi`; a press there went to the UI (the view never saw it).
   */
  setUiHitTest(hit: ((x: number, y: number) => boolean) | null): void;
  /** The cursor as it is (the mode asked for, whether the browser holds the lock, whether it is hidden). */
  cursorState(): { mode: 'free' | 'locked'; locked: boolean; hidden: boolean };
  /**
   * Who plays at this machine now and how many more a press may let in (null: a game of one player). Every player but
   * the first has a device of their own and their input under their slot in the frame's `players`; the frame's own
   * fields stay the first one's. The same object again changes nothing.
   */
  setPlayers(players: LocalPlayers | null): void;
  /** How many presses asked for another player since the last call (the device waits a while for them). */
  takeJoins(): number;
  /** What each player at this machine but the first plays with (null: they wait for a free gamepad). */
  playerDevices(): readonly PlayerDeviceInfo[];
  /**
   * Once per host frame: what scripts have the players' gamepads do since the last one. `still`: the game stands
   * still (paused, in a menu), nothing is felt until it goes on.
   */
  playPads(requests: readonly PadRequest[], still: boolean): void;
  /** How strongly the gamepads answer, as the player wants it (0–1): their rumble, what their triggers do. */
  setPadStrength(of: SettingsPadBinding, strength: number): void;
  /** What each player's gamepad is made to do now. */
  padsNow(): readonly PadNow[];
  /**
   * The player wants their gamepad used directly, for what a browser's own list of gamepads does not give (its triggers'
   * effects, its touchpad, some systems' rumble): the browser asks them for it, right away after a click or a key, else
   * at the next one. `activeDeviceInfo().pad` tells how it went.
   */
  connectPad(): void;
}

/** A player's own device: its kind and the gamepad's id (clipped). */
export interface PlayerDeviceInfo {
  readonly slot: number;
  readonly device: 'keyboard' | 'gamepad' | null;
  readonly gamepadId: string | null;
  /** What the gamepad can do past its buttons and sticks (absent: nothing). */
  readonly pad?: PadAbilities;
}

/**
 * The project's input map as the binding reads it (`configure` rebinds at runtime): the action
 * evaluator, every key an action uses, the `ui` actions' keys and whether the view keeps its
 * context menu and the page its wheel scroll.
 */
function bindingConfig(given: InputConfigLike | undefined) {
  const cfg = given ?? DEFAULT_INPUT_CONFIG;
  return {
    suppressContextMenu: bindsPointerButton(cfg, 'right'),
    suppressWheel: bindsWheel(cfg),
    rawMovement: bindsPixels(cfg),
    readsTouchpad: bindsTouchpad(cfg),
    evaluator: createActionEvaluator(cfg),
    /** Every key an action uses (held keys and taps between samples feed the evaluator). */
    actionCodes: new Set<string>(cfg.actions.flatMap(actionKeys)),
    uiKeys: uiKeys(cfg) as UiKeys,
  };
}

/**
 * Attach the browser binding to one play host. `target` scopes keyboard
 * `keydown`/`focusin`/`focusout`; window/document events handle release,
 * suspension and gamepad hot-plug.
 *
 * The returned source is the runtime's `ActionSource` plus `detach()` /
 * `dispose()`, `unavailable()` and `attached`. Attaching never throws, even
 * with no DOM at all.
 */
export function attachBrowserInput(
  target: EventTarget | null,
  options: InputBindingOptions = {},
): BrowserInputSource {
  const globalWindow =
    typeof globalThis === 'object'
      ? ((globalThis as { window?: Window | null }).window ?? null)
      : null;
  const win: Window | null = options.window !== undefined ? options.window : globalWindow;
  const doc: Document | null =
    options.document !== undefined ? options.document : (win?.document ?? null);
  const nav: Navigator | null =
    options.navigator !== undefined ? options.navigator : (win?.navigator ?? null);

  const clock: () => number = options.now ?? (() => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()));
  /** What the players' gamepads do past their buttons. */
  const extras = createPadExtras(
    { now: clock, padOf: (player) => (player === null || player === devices.first() ? inUse.padSlot() : devices.padOf(player)), hidden: () => doc?.visibilityState === 'hidden' },
    browserPadLinks(win, doc, nav, clock),
  );
  const pollGamepads: (() => ArrayLike<Gamepad | null>) | null = (() => {
    const candidate = options.getGamepads === undefined ? nav?.getGamepads : options.getGamepads;
    if (typeof candidate !== 'function') return null;
    return () => extras.poll(candidate.call(nav));
  })();

  // `configure` rebinds at runtime.
  let cfg = bindingConfig(options.inputConfig);
  let lastPad: PadState | null = null;
  /** Every standard-mapped pad by its slot this sample as the frame sees it (a binding naming its `pad` reads its own: local co-op). */
  let lastPads: (PadState | null)[] = [];
  /** The same pads as polled (a held pad's own state). */
  let polledPads: (PadState | null)[] = [];
  /** The pads that pad keyboards hold out of the frames. */
  const padHold = createPadHold();
  /** Whose device is whose in a game with several players at this machine. */
  const devices = createPlayerDevices(options.inputConfig ?? DEFAULT_INPUT_CONFIG);
  /** The first key or pad button that went down since the last sample (`ActionFrame.press`, for `ctx.input.anyPressed`). */
  let firstPress: { device: 'keyboard' | 'gamepad'; code: string } | null = null;
  /** The device the first player used last. */
  const inUse = createDeviceInUse({ keyboardTaken: () => devices.keyboardTaken, playsOn: (slot) => devices.firstPlaysOn(slot, clock()), isTaken: devices.isTaken, idAt: extras.idAt, slots: extras.slots, abilities: extras.abilities });
  /** The host's frame entry source. */
  let frameInput: (() => InputStatusEntry | undefined) | null = null;
  /** The action maps each player here may use now. */
  const maps = createPlayerMaps({
    first: devices.first,
    others: () => devices.devices().map((d) => d.slot),
    back: (player) => (player === null || player === devices.first() ? cfg.evaluator : devices.evaluatorOf(player))?.holdUntilReleased(),
  });

  let detached = false;
  let suspendPending = false;

  // The bounded semantic menu channel — separate
  // from the gameplay ActionFrame: the owner feeds its device events into
  // the pure controller; the game host consumes `sampleMenu()` and calls
  // `markConfirmConsumed()`. The controller's `suppress()` state feeds the
  // gameplay sampler so a consumed menu press can never become a jump (or any
  // other game action) from the same physical press (the fresh-release rule).
  const menu = createMenuController();

  const status = createInputStatus(options);
  const { emit, markUnavailable, counters } = status;

  // --- suspension / fresh activation ------------------------

  /**
   * Fresh activation after a suspension or an active-pad change: a physically down control
   * yields `held` — never `pressed` — until it is observed up once.
   */
  const freshActivation = (): void => {
    cfg.evaluator.freshActivation();
  };
  /** The pads of a poll as device state, by slot (null: none there, or not a standard one). */
  const padStates = (list: ArrayLike<Gamepad | null>): (PadState | null)[] => Array.from(list, (gp) => (gp && gp.connected !== false && gp.mapping === 'standard' ? padState(gp) : null));

  // The parts: rebinding, menu edges, gamepads and the pointer (made before any listener can run).
  const rebind = createRebind({
    padPoll: () => (gamepadEnabled && !detached ? pollGamepads : null),
    usePad: inUse.gamepad,
  });
  const ui = createUiChannel(rebind, inUse.gamepad, {
    look: (list) => {
      if (devices.on) devices.look(padStates(list), clock(), rebind.listening());
    },
    isTaken: devices.isTaken,
    playerOf: devices.playerOf,
    keyboardPlayer: () => devices.playerOf('keyboard'),
  });
  const pads = createPadTracker({
    detached: () => detached,
    freshActivation,
    lost: (id, reason) => {
      menu.clear('gamepad'); // disconnect clears that device's held menu state;
      // keyboard play is unaffected and nothing stays stuck
      freshActivation();
      counters.disconnectCount += 1;
      emit({ code: 'input_disconnect', reason, deviceId: clipDeviceId(id ?? '') });
    },
    mappingUnsupported: (id) => {
      counters.mappingUnsupportedCount += 1;
      emit({
        code: 'input_mapping_unsupported',
        reason: 'mapping',
        message: 'gamepad mapping is not "standard"; the device is ignored (there is no remapping UI)',
        deviceId: id,
      });
    },
  });
  const pointer = createPointerChannel(target, doc, {
    detached: () => detached,
    device: () => (devices.keyboardTaken ? 'keyboard' : inUse.now()),
    useMouse: inUse.keyboard,
    mouseCapture: () => rebind.mouseCapture(),
    suppressWheel: () => cfg.suppressWheel,
    suppressContextMenu: () => cfg.suppressContextMenu,
    rawMovement: () => cfg.rawMovement,
  });

  const keys = createKeyboard({
    detached: () => detached,
    config: () => cfg,
    rebind,
    pushUi: ui.pushUi,
    menu,
    useKeyboard: inUse.keyboard,
    notePress: (code) => {
      const whose = devices.key(code, clock());
      if (whose === 'first') {
        devices.firstPlaysOn('keyboard', clock());
        if (firstPress === null) firstPress = { device: 'keyboard', code };
      } else if (whose === 'joins' && devices.first() !== null) inUse.notKeyboard(); // (what the first player plays on when a key may join)
      return whose !== 'joins';
    },
  });

  const suspend = (reason: string): void => {
    if (detached) return;
    keys.clear();
    firstPress = null;
    cfg.evaluator.reset();
    devices.each((e) => {
      e.reset();
      e.freshActivation();
    });
    pointer.suspend();
    menu.clear('all'); // focus/visibility loss: every held key/button and the
    // menu latch clear
    freshActivation();
    suspendPending = true;
    counters.suspendCount += 1;
    emit({ code: 'input_suspend', reason });
  };

  const activate = (reason: string): void => {
    if (detached) return;
    suspendPending = false;
    counters.activateCount += 1;
    emit({ code: 'input_activate', reason });
  };

  // --- listeners ------------------------------------------------------------

  const onBlur = (): void => suspend('blur');
  const onFocus = (): void => activate('focus');
  const onPageHide = (): void => {
    extras.stop();
    suspend('pagehide');
  };

  const onVisibilityChange = (event: Event): void => {
    if (detached) return;
    const e = event as unknown as VisibilityEventLike;
    const source = (e.target ?? doc) as { visibilityState?: string } | null;
    const visibility = source?.visibilityState;
    if (visibility !== undefined && visibility !== 'visible') {
      extras.stop();
      suspend('hidden');
    } else if (visibility === 'visible') activate('visible');
  };

  const onFocusIn = (event: Event): void => {
    if (detached) return;
    const e = event as unknown as KeyboardEventLike;
    if (isEditableTarget(e.target)) suspend('editable');
    else activate('focusin');
  };

  const onFocusOut = (): void => suspend('focusout');

  const listeners: Array<{ target: EventTarget; type: string; handler: EventListener }> = [];
  const listen = (on: EventTarget | null | undefined, type: string, handler: EventListener): void => {
    if (!on || typeof on.addEventListener !== 'function') return;
    on.addEventListener(type, handler);
    listeners.push({ target: on, type, handler });
  };

  listen(target, 'keydown', keys.onKeyDown);
  listen(target, 'keyup', keys.onKeyUp);
  listen(target, 'focusin', onFocusIn);
  listen(target, 'focusout', onFocusOut);
  listen(win, 'keyup', keys.onKeyUp);
  listen(win, 'blur', onBlur);
  listen(win, 'focus', onFocus);
  listen(win, 'pagehide', onPageHide);
  listen(win, 'gamepadconnected', pads.onConnected);
  listen(win, 'gamepaddisconnected', pads.onDisconnected);
  listen(doc, 'visibilitychange', onVisibilityChange);
  // The pointer over the view (a release outside it still counts), the wheel, pointer lock.
  listen(target, 'pointermove', pointer.onPointerMove);
  listen(win, 'pointermove', pointer.onWindowPointerMove);
  listen(target, 'pointerdown', pointer.onPointerDown);
  listen(win, 'pointerup', pointer.onPointerUp);
  listen(win, 'pointercancel', pointer.onPointerUp);
  listen(target, 'pointerenter', pointer.onPointerEnter);
  listen(target, 'pointerleave', pointer.onPointerLeave);
  listen(target, 'wheel', pointer.onWheel);
  listen(target, 'contextmenu', pointer.onContextMenu);
  listen(doc, 'pointerlockchange', pointer.onPointerLockChange);

  // --- availability ----------------------------------------

  const insecure = win !== null && win.isSecureContext === false;
  if (!win && !doc && !nav && pollGamepads === null) {
    markUnavailable('environment', 'no browser window/navigator available; keyboard-only');
  } else if (pollGamepads === null) {
    markUnavailable('gamepad', 'navigator.getGamepads is unavailable; keyboard-only');
  } else if (insecure) {
    markUnavailable('gamepad', 'insecure context; the gamepad API is not exposed; keyboard-only');
  }
  // A blocked API must never pretend input works: while the context is
  // insecure the pad is not polled at all (keyboard stays operational).
  const gamepadEnabled = pollGamepads !== null && !insecure;
  if (gamepadEnabled && cfg.readsTouchpad) extras.readTouchpads();

  // --- sampling -------------------------------------------------------------

  /** The frame with the host's input entry (device, bindings, rebind outcomes) when it has one. */
  const sample = (stepIndex: number): ActionFrame => {
    const sampled = sampleDevices(stepIndex);
    const press = firstPress;
    firstPress = null;
    const frame = press === null || detached ? sampled : { ...sampled, press };
    const extra = frameInput?.();
    return extra === undefined ? frame : { ...frame, input: extra };
  };

  const sampleDevices = (stepIndex: number): ActionFrame => {
    if (detached) return neutral(stepIndex);
    if (suspendPending) {
      suspendPending = false;
      return neutral(stepIndex);
    }

    let active: Gamepad | null = null;
    /** The active pad's slot in the poll (null: none). */
    let activeSlot: number | null = null;
    if (gamepadEnabled && pollGamepads) {
      try {
        const list = pollGamepads();
        rebind.pollCapture(list);
        polledPads = extras.touched(padStates(list));
        devices.look(polledPads, clock(), rebind.listening());
        active = pads.pickActive(list, devices.isTaken);
        const press = pads.notePresses(list, firstPress !== null || rebind.listening(), (slot) => padHold.holds(slot) || devices.isTaken(slot));
        if (press !== null) firstPress = press;
        lastPads = padHold.apply(polledPads);
        lastPad = null;
        if (active !== null) {
          activeSlot = Array.prototype.indexOf.call(list, active) as number;
          lastPad = lastPads[activeSlot] ?? null;
          const swiped = (polledPads[activeSlot]?.touch?.swipes.length ?? 0) > 0;
          if (swiped || active.buttons.some((b) => b?.pressed === true) || active.axes.some((v) => Math.abs(v ?? 0) > PAD_IN_USE_AXIS)) inUse.gamepad(clipDeviceId(active.id), activeSlot);
        }
      } catch (error) {
        markUnavailable('gamepad', `getGamepads failed: ${messageOf(error)}; keyboard-only`);
        active = null;
        lastPad = null;
        lastPads = [];
        polledPads = [];
      }
    }
    // The menu channel sees the primary button (a fresh press confirms). A disabled/blocked poll reads as released.
    menu.gamepadButton0(lastPad !== null && lastPad.buttons[MENU_GAMEPAD_CONFIRM_BUTTON] === true);
    const suppressed = menu.suppress();

    // The pointer (once seen) rides in every frame; the cursor follows the last device.
    const pointerFrame = pointer.sample();
    const rawPointer = pointer.take();
    pointer.present();
    const now = clock();
    const others = devices.sample(gamepadEnabled ? lastPads : [], { keys: keys.actionHeld, pressedKeys: keys.actionPressed, pointer: rawPointer, sample: pointerFrame }, now, maps.active);
    // The first player's actions read every device nobody else has.
    const taken = devices.keyboardTaken;
    if (!taken && (keys.actionHeld.size > 0 || (rawPointer !== null && rawPointer.pressed !== 0))) devices.firstPlaysOn('keyboard', now);
    const raw: RawDeviceState = {
      ...(taken ? NO_KEYBOARD : { keys: keys.actionHeld, pressedKeys: keys.actionPressed, pointer: rawPointer }),
      gamepad: gamepadEnabled ? lastPad : null,
      pads: !gamepadEnabled ? [] : devices.on ? lastPads.map((p, i) => (devices.isTaken(i) ? null : p)) : lastPads,
      now,
    };
    // A consumed menu confirm still held: the game's actions must not see that press until it
    // is released (the ui map's own actions still do).
    const game = suppressed.keyboard || suppressed.gamepad ? withoutConfirm(raw, suppressed, activeSlot) : undefined;
    const actions = cfg.evaluator.sample(raw, maps.active(devices.first()), game);
    keys.actionPressed.clear();
    pointer.clearEdges();
    return { stepIndex, actions, ...(pointerFrame !== null && !taken ? { pointer: pointerFrame } : {}), ...touchOf(raw.gamepad), ...(others !== null ? { players: others } : {}) };
  };

  const reset = (reason?: string): void => suspend(reason ?? 'reset');

  const detach = (): void => {
    if (detached) return;
    detached = true;
    for (const { target: on, type, handler } of listeners) {
      if (typeof on.removeEventListener === 'function') on.removeEventListener(type, handler);
    }
    listeners.length = 0;
    keys.clear();
    menu.clear('all');
    pads.clear();
    extras.end();
    // Give the cursor back.
    pointer.detach();
  };

  return {
    sample,
    reset,
    diagnostics: status.diagnostics,
    sampleMenu(): MenuSample {
      return menu.sample();
    },
    activeDevice: inUse.now,
    activeDeviceInfo: inUse.info,
    /** A virtual pad (an input exercise's) was used: it is the last-used device until a key, the mouse or a real pad. */
    useVirtualPad(): void {
      if (!detached) inUse.gamepad(VIRTUAL_PAD_ID);
    },
    captureInput: rebind.captureInput,
    setFrameInput(source: (() => InputStatusEntry | undefined) | null): void {
      frameInput = source;
    },
    applyCursor(mode: 'free' | 'locked'): void {
      if (detached) return;
      pointer.applyCursor(mode);
    },
    cursorState: pointer.cursorState,
    setUiHitTest: pointer.setUiHitTest,
    markConfirmConsumed(): void {
      menu.consumeConfirm();
    },
    sampleUi(drop?: boolean): UiSample {
      return ui.sample(gamepadEnabled && !detached ? pollGamepads : null, drop === true);
    },
    holdPad(on: boolean, player?: number): void {
      if (on) padHold.hold(player === undefined ? ui.padSlot() : player === devices.first() ? ui.firstPad() : devices.padOf(player), player);
      else padHold.release(polledPads, player);
    },
    setActiveMaps: maps.set,
    configure(inputConfig: InputConfigLike): void {
      cfg = bindingConfig(inputConfig);
      if (cfg.readsTouchpad) extras.readTouchpads();
      devices.configure(inputConfig);
      keys.clear();
      freshActivation();
    },
    setPlayers(players: LocalPlayers | null): void {
      const was = devices.first();
      const theirs = devices.set(players);
      extras.here(players?.slots ?? null);
      if (devices.first() === was) return;
      // Whoever is the first now has only just taken these devices: what is held on them is no press of theirs.
      freshActivation();
      inUse.goesOnWith(theirs);
    },
    takeJoins: devices.takeRequests,
    playerDevices: () =>
      devices.devices().map(({ slot, device }): PlayerDeviceInfo => {
        if (typeof device !== 'number') return { slot, device, gamepadId: null };
        const pad = extras.abilities(device);
        return { slot, device: 'gamepad', gamepadId: extras.idAt(device), ...(pad !== undefined ? { pad } : {}) };
      }),
    playPads(requests: readonly PadRequest[], still: boolean): void {
      if (!detached) extras.play(requests, still);
    },
    setPadStrength: extras.setStrength,
    padsNow: extras.now,
    connectPad: extras.connect,
    capturePadButton: rebind.capturePadButton,
    captureKey: rebind.captureKey,
    detach,
    dispose: detach,
    unavailable: status.unavailable,
    get attached() {
      return !detached;
    },
  };
}
