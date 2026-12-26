/**
 * The browser binding's menu edges: the `ui` actions' keys (fed by the binding's key listener)
 * and the pad's D-pad, left stick, A, B and Start, handed out one edge per sample in arrival
 * order. A rebind that listens holds the pad's edges back until what it heard is released.
 */
import type { InputConfigLike } from './actions';
import { clipDeviceId } from './browser-pads';
import type { Rebind } from './browser-rebind';

/** One frame's menu edges. */
export interface UiSample {
  up: boolean;
  down: boolean;
  left: boolean;
  right: boolean;
  submit: boolean;
  cancel: boolean;
  pause: boolean;
  /** The pad's left face button (X on an Xbox pad): a second action where a menu has one (the pad keyboard's shift). */
  west?: boolean;
  /** The pad's top face button (Y on an Xbox pad): a third action (the pad keyboard's space). */
  north?: boolean;
  /** Whose edge it is, where another player than the first plays at this machine (their number). */
  player?: number;
}

/** What a menu edge is of. */
type UiEdgeName = Exclude<keyof UiSample, 'player'>;

/** The UI edges a pad gives, in the order {@link padUiState} lists them. */
const PAD_UI_EDGES = ['up', 'down', 'left', 'right', 'submit', 'cancel', 'pause', 'west', 'north'] as const;
/** A stick deflection that is a menu direction. */
const UI_STICK = 0.6;

/** What a pad holds now as menu controls: D-pad or left stick past {@link UI_STICK}, A, B, Start, X, Y. */
function padUiState(now: readonly boolean[], ax: readonly number[]): boolean[] {
  return [now[12] === true || ax[1]! < -UI_STICK, now[13] === true || ax[1]! > UI_STICK, now[14] === true || ax[0]! < -UI_STICK, now[15] === true || ax[0]! > UI_STICK, now[0] === true, now[1] === true, now[9] === true, now[2] === true, now[3] === true];
}

export type UiKeys = { up: Set<string>; down: Set<string>; left: Set<string>; right: Set<string>; submit: Set<string>; cancel: Set<string>; pause: Set<string> };

/** The keys of the `ui` actions (navigate's composites give the directions). */
export function uiKeys(cfg: InputConfigLike): UiKeys {
  const out = { up: new Set<string>(), down: new Set<string>(), left: new Set<string>(), right: new Set<string>(), submit: new Set<string>(), cancel: new Set<string>(), pause: new Set<string>() };
  for (const a of cfg.actions) {
    for (const b of a.bindings as readonly { kind: string; code?: string; up?: string; down?: string; left?: string; right?: string; negative?: string; positive?: string }[]) {
      if (a.name === 'navigate') {
        if (b.kind === 'keys2d') {
          out.up.add(b.up!);
          out.down.add(b.down!);
          out.left.add(b.left!);
          out.right.add(b.right!);
        } else if (b.kind === 'keys1d') {
          out.left.add(b.negative!);
          out.right.add(b.positive!);
        }
      } else if ((a.name === 'submit' || a.name === 'cancel' || a.name === 'pause') && b.kind === 'key') {
        out[a.name as 'submit' | 'cancel' | 'pause'].add(b.code!);
      }
    }
  }
  return out;
}

/** Whose the polled gamepads are (a game with several players at this machine). */
export interface UiPads {
  /** The pads as polled, before a menu reads them (a press on one may ask to join). */
  look(list: ArrayLike<Gamepad | null>): void;
  /** A pad that is not the first player's to use. */
  isTaken(slot: number): boolean;
  /** The further player whose own pad it is (null: nobody's): it drives the menus too. */
  playerOf(slot: number): number | null;
  /** The further player who has the keyboard (null: it is the first one's). */
  keyboardPlayer(): number | null;
}

const NO_EDGES = (): UiSample => ({ up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false });
const buttonsOf = (pad: Gamepad | null): boolean[] => (pad === null ? [] : Array.from(pad.buttons, (b) => b?.pressed === true));
const stickOf = (pad: Gamepad | null): number[] => (pad === null ? [0, 0] : [pad.axes[0] ?? 0, pad.axes[1] ?? 0]);

export function createUiChannel(rebind: Rebind, usePad: (id: string, slot: number) => void, pads: UiPads) {
  /** Menu edges in arrival order; `sample` hands out one per call (fast key bursts keep their order). */
  const uiQueue: { readonly edge: UiEdgeName; readonly by: number | null; readonly player: number | null }[] = [];
  const push = (edge: UiEdgeName, by: number | null, player: number | null): void => {
    if (uiQueue.length < 16) uiQueue.push({ edge, by, player });
  };
  const pushUi = (k: UiEdgeName): void => push(k, null, pads.keyboardPlayer());
  let prevUiPad: boolean[] = [];
  /** What the pads the menus do not read as the first player's hold, by slot. */
  const prevOthers = new Map<number, boolean[]>();
  /** The poll slot of the first player's pad the menus read last (null: none), and of the further player's pad the last edge came from (null: from the first player). */
  let padSlot: number | null = null;
  let edgeBy: number | null = null;

  /** The edges of the further players' own pads (one that asked to join is only watched, so the press that joined opens no menu). */
  const readOthers = (all: readonly (Gamepad | null)[]): void => {
    all.forEach((pad, slot) => {
      if (pad === null || !pads.isTaken(slot)) {
        prevOthers.delete(slot);
        return;
      }
      const cur = padUiState(buttonsOf(pad), stickOf(pad));
      const before = prevOthers.get(slot);
      prevOthers.set(slot, cur);
      const player = pads.playerOf(slot);
      if (before === undefined || player === null) return;
      PAD_UI_EDGES.forEach((k, i) => {
        if (cur[i] === true && before[i] !== true) push(k, slot, player);
      });
    });
  };

  /**
   * The next menu edge; `poll` is the gamepad poll while pads can be read (null: none). Read every host frame so
   * the pad's held state stays current; with `drop` (no menu has focus) every queued edge is thrown away, so a
   * press belongs to what had focus when it went down.
   */
  const sample = (poll: (() => ArrayLike<Gamepad | null>) | null, drop = false): UiSample => {
    if (poll !== null) {
      try {
        const list = poll();
        const all = Array.from(list);
        pads.look(list);
        const at = all.findIndex((g, i) => g !== null && g.mapping === 'standard' && !pads.isTaken(i));
        const pad = at < 0 ? null : all[at]!;
        padSlot = at < 0 ? null : at;
        const now = buttonsOf(pad);
        // The pad counts as the device used last while a menu is open too; a rebind listens.
        if (pad !== null && (now.some((d) => d) || Array.from(pad.axes).some((v) => Math.abs(v ?? 0) > 0.5))) {
          usePad(clipDeviceId(pad.id), at);
        }
        if (rebind.listening()) {
          rebind.pollCapture(list);
          // What is held now waits for its release before the menus see it.
          prevUiPad = padUiState(now, stickOf(pad));
          return NO_EDGES();
        }
        if (rebind.listeningPad()) {
          // A pad rebinding takes the next fresh button press
          // (nothing else sees the pad meanwhile).
          prevUiPad = [];
          rebind.padStep(now, () => {
            // The chosen button is still down: the menus wait for its release.
            prevUiPad = padUiState(now, [0, 0]);
          });
          return NO_EDGES();
        }
        const cur = padUiState(now, stickOf(pad));
        const edge = (i: number): boolean => cur[i] === true && prevUiPad[i] !== true;
        PAD_UI_EDGES.forEach((k, i) => {
          if (edge(i)) push(k, null, null);
        });
        prevUiPad = cur;
        readOthers(all);
      } catch {
        // a failed poll reads as no pad
      }
    }
    const out = NO_EDGES();
    if (drop) {
      uiQueue.length = 0;
      return out;
    }
    const next = uiQueue.shift();
    if (next !== undefined) {
      out[next.edge] = true;
      if (next.player !== null) out.player = next.player;
      edgeBy = next.by;
    }
    return out;
  };

  return {
    pushUi,
    sample,
    /** The pad that drives the menus: the one the last edge came from, else the first player's. */
    padSlot: (): number | null => edgeBy ?? padSlot,
    /** The first player's pad. */
    firstPad: (): number | null => padSlot,
  };
}
