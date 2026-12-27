/**
 * The page's input while tools may play the game (a play started from the
 * editor): an input exercise's frames replace the physical input step by
 * step, what they do to the UI waits for the next host frames (the menu
 * channel is read every frame), and everything else is the browser's.
 */
import type { attachBrowserInput, InputConfigLike } from '@thirdlight/input';
import type { PadStyle } from '@thirdlight/project-model';
import type { GameHost, HostInputOwner } from './host-types';
import { RelayUiEdges, type RelayActionSource, type RelayEffect } from './relay-input';
import type { SimAccess } from './sim-access';

/** The browser binding, as the page attached it. */
export type PageBrowserInput = ReturnType<typeof attachBrowserInput>;

/** A relayed click, typed text or a pointer's press, move or release for the page's UI, applied in order at the next host frame. */
type RelayPageAct = { readonly click: string } | { readonly text: string } | { readonly pointer: 'down' | 'move' | 'up'; readonly x: number; readonly y: number };

export interface RelayPageInput {
  /** The host's input owner. Every member is there: one left out here would work in an exported game and do nothing in a test play. */
  readonly input: Required<HostInputOwner>;
  /** Where the exercise's effects go on the page: clicks, typed text, drags and UI edges to the next host frames, a virtual pad's use to the input owner. */
  readonly effect: (e: RelayEffect) => void;
}

export function createRelayPageInput(
  relay: Pick<RelayActionSource, 'sample' | 'record' | 'setPadStyle'>,
  browserInput: PageBrowserInput,
  page: {
    readonly host: { readonly current: Pick<GameHost, 'clickUi' | 'pointerUi' | 'typeUi' | 'playState'> | null };
    readonly access: { readonly current: Pick<SimAccess, 'inputTestActive' | 'relayIdle' | 'relayHoldPad' | 'relayPadStyle'> | null };
    readonly problem: ((code: string, message: string) => void) | undefined;
    /** The bindings the page plays with now. */
    configured(config: InputConfigLike): void;
  },
): RelayPageInput {
  const acts: RelayPageAct[] = [];
  const edges = new RelayUiEdges();
  const exercising = (): boolean => page.access.current?.inputTestActive === true;
  const input: Required<HostInputOwner> = {
    sample: (stepIndex) => relay.sample(stepIndex),
    record: (frame) => relay.record(frame),
    sampleMenu: () => {
      for (const act of acts.splice(0)) {
        if ('click' in act) page.host.current?.clickUi?.(act.click);
        else if ('pointer' in act) page.host.current?.pointerUi?.(act.pointer, act.x, act.y);
        // Typing with no text input focused types nothing; the play says so (never the text).
        else if (page.host.current?.typeUi?.(act.text) !== true) page.problem?.('relay_text_unfocused', `an input exercise typed ${act.text.length} characters with no UI text input focused: nothing was typed`);
      }
      // A frame of a paused game takes one step's place in a running exercise (its menu can be driven and resumed).
      if (exercising() && page.host.current?.playState?.() === 'paused') page.access.current?.relayIdle();
      return browserInput.sampleMenu();
    },
    markConfirmConsumed: () => browserInput.markConfirmConsumed(),
    // A pad keyboard holds the pad that types out of the frames: a real pad here, an exercise's virtual pad in its relay.
    holdPad: (on, player) => {
      browserInput.holdPad(on, player);
      page.access.current?.relayHoldPad(on);
    },
    // The page's relay keeps the style for a simulation that starts later (the worker's hears it then).
    setPadStyle: (style: PadStyle) => {
      relay.setPadStyle(style);
      page.access.current?.relayPadStyle(style);
    },
    dispose: () => browserInput.dispose(),
    sampleUi: (drop) => edges.sample(browserInput.sampleUi(drop), drop === true),
    captureKey: (cb) => browserInput.captureKey(cb),
    capturePadButton: (cb) => browserInput.capturePadButton(cb),
    configure: (config) => {
      page.configured(config as InputConfigLike);
      browserInput.configure(config as InputConfigLike);
    },
    setUiHitTest: (hit) => browserInput.setUiHitTest(hit),
    setActiveMaps: (maps, player) => browserInput.setActiveMaps(maps, player),
    applyCursor: (mode) => browserInput.applyCursor(mode),
    cursorState: () => browserInput.cursorState(),
    captureInput: (options, cb) => browserInput.captureInput(options as Parameters<PageBrowserInput['captureInput']>[0], cb as Parameters<PageBrowserInput['captureInput']>[1]),
    activeDevice: () => browserInput.activeDevice(),
    activeDeviceInfo: () => browserInput.activeDeviceInfo(),
    setFrameInput: (source) => browserInput.setFrameInput(source),
    setPlayers: (players) => browserInput.setPlayers(players),
    // An exercise says itself who comes; a press here meanwhile lets nobody in.
    takeJoins: () => {
      const joins = browserInput.takeJoins();
      return exercising() ? 0 : joins;
    },
    playerDevices: () => browserInput.playerDevices(),
    playPads: (requests, still) => browserInput.playPads(requests, still),
    setPadStrength: (of, strength) => browserInput.setPadStrength(of, strength),
    padsNow: () => browserInput.padsNow(),
    connectPad: () => browserInput.connectPad(),
  };
  return {
    input,
    effect: (e) => {
      if (e.kind === 'click') acts.push({ click: e.key });
      else if (e.kind === 'pointer') acts.push({ pointer: e.phase, x: e.x, y: e.y });
      else if (e.kind === 'text') acts.push({ text: e.text });
      else if (e.kind === 'virtualPad') browserInput.useVirtualPad();
      else edges.push(e.edges);
    },
  };
}
