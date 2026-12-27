/**
 * The exclusive-test action source shared by the play previews: while an
 * input-exercise relay is active the browser binding is not sampled
 * (physical input is suppressed and cleared), the relay frames apply
 * at their `stepOffset` positions, and completion reports the applied step
 * range and re-arms the physical source.
 *
 * A frame may hold for `steps` steps (run length: its first step
 * as written, the rest its continuation), carry UI edges (handed to the page
 * on the frame's first step, where they drive menus like keys) and its
 * pointer goes through the UI hit test: over a UI element the game reads
 * `overUi` and does not see a press that went to the UI, and a left press and
 * release on one element clicks it (handed to the page), and such a press, its moves and its release drag on the
 * page (a drag that ends is no click). Steps no frame
 * covers are neutral. A virtual gamepad is resolved into actions and UI edges
 * on the page before the frames get here (it needs the input bindings); its
 * steps also carry the button that went down (`anyPressed`) and its use, which
 * makes a pad the last-used device as a real one does: the game's frame says
 * so once per exercise and the page is told (its glyphs follow the device).
 * A frame may also hold what other players do (`players`, by slot: their
 * actions, their own virtual pad, their pointer) and say who comes, goes or
 * drives something on its first step (`roster`). A replay's restart brings
 * the players back to those the game started with, so every run begins alike.
 * A frame's text is typed into the focused UI text input on the page (never
 * carried in a frame: only the UI events the typing makes are).
 */
import { VIRTUAL_PAD_ID, type PadStyle } from '@thirdlight/project-model/input';
import { neutralFrame, type ActionFrame, type ActionSource, type InputDeviceStatus, type InputPress, type PlayerDeviceStatus, type PlayerInput, type PlayersControl, type PointerSample, type RosterEntry } from '@thirdlight/runtime';
import { gamepadFamily, padFamily } from './glyphs';
import { continueInput } from './tick-input';
import { PlayRecorder } from './play-recording';
import type { UiEdges } from './dom';

/** The device a virtual pad's use makes the last-used one: labelled as the player's pad style says, as a real pad is. */
const virtualPadDevice = (style: PadStyle): InputDeviceStatus =>
  Object.freeze({ kind: 'gamepad', id: VIRTUAL_PAD_ID, family: padFamily(style, VIRTUAL_PAD_ID), ...(style !== 'auto' ? { detectedFamily: gamepadFamily(VIRTUAL_PAD_ID) } : {}) });

/** The UI edges a relay frame may carry (the keys and pad buttons that drive menus). */
export type RelayUiEdgeName = 'up' | 'down' | 'left' | 'right' | 'submit' | 'cancel' | 'pause' | 'west' | 'north';

/** What one player does in a relay frame. */
export interface RelayPlayerFrame {
  actions?: ActionFrame['actions'];
  /** The actions a virtual pad drives (the frame's own `actions` win by name); held out while a pad keyboard is open. */
  padActions?: ActionFrame['actions'];
  pointer?: ActionFrame['pointer'];
  /** A virtual pad's button that went down on the frame's first step (`ctx.input.anyPressed`). */
  press?: InputPress;
  /** The fingers on a virtual pad's touchpad; held out with its actions. */
  touch?: PlayerInput['touch'];
  /** A virtual pad was in use on this frame: a pad becomes the last-used device. */
  pad?: boolean;
}

/** One relay test frame (frame version 2 — named actions and the pointer, no fixed move/jump channels): the first local player's own input, and everybody else's by slot. */
export interface RelayTestFrame extends RelayPlayerFrame {
  stepOffset: number;
  /** The frame holds for this many steps (absent: 1). */
  steps?: number;
  /** UI edges on the frame's first step. */
  ui?: readonly RelayUiEdgeName[];
  /** What the other players do, by slot (a player it does not list is at rest). */
  players?: Readonly<Record<string, RelayPlayerFrame>>;
  /** Who comes, goes or drives something, from the step after the frame's first on. */
  roster?: readonly RosterEntry[];
  /**
   * Text typed into the focused UI text input on the frame's first step (after its pointer's click), as typing writes it. It
   * never rides in a frame: a recording holds only the UI events it makes (a password's: its length).
   */
  text?: string;
}

/** What a relay step hands to the page (it owns the UI). */
export type RelayEffect =
  | { readonly kind: 'ui'; readonly edges: readonly RelayUiEdgeName[] }
  | { readonly kind: 'click'; readonly key: string }
  | { readonly kind: 'virtualPad' }
  | { readonly kind: 'text'; readonly text: string }
  /** The left button's press that went to the UI, its moves while held and its release (fractions of the view): drags. */
  | { readonly kind: 'pointer'; readonly phase: 'down' | 'move' | 'up'; readonly x: number; readonly y: number };

/** One player's part of a run: their input on its first step and on the rest, and what a virtual pad adds to either. */
interface Part {
  readonly first: PlayerInput;
  readonly rest: PlayerInput;
  readonly pad: boolean;
  /** The virtual pad's actions on the first step and the rest (absent: none). */
  readonly padFirst?: PlayerInput['actions'];
  readonly padRest?: PlayerInput['actions'];
}

interface Run extends Part {
  readonly start: number;
  readonly end: number;
  readonly ui: readonly RelayUiEdgeName[] | undefined;
  readonly text: string | undefined;
  readonly players: readonly (readonly [string, Part])[] | undefined;
  readonly roster: readonly RosterEntry[] | undefined;
}

function partOf(f: RelayPlayerFrame): Part {
  const first: PlayerInput = { ...(f.actions !== undefined ? { actions: f.actions } : {}), ...(f.pointer !== undefined ? { pointer: f.pointer } : {}), ...(f.press !== undefined ? { press: f.press } : {}), ...(f.touch !== undefined ? { touch: f.touch } : {}) };
  const padFirst = f.padActions !== undefined && Object.keys(f.padActions).length > 0 ? f.padActions : undefined;
  return { first, rest: continueInput(first), pad: f.pad === true, ...(padFirst !== undefined ? { padFirst, padRest: continueInput({ actions: padFirst }).actions } : {}) };
}

/** What a player does in one step of their part (`padOut`: a pad keyboard has the pad). */
function inputOf(part: Part, isFirst: boolean, padOut: boolean): PlayerInput {
  const { actions: own, pointer, press, touch } = isFirst ? part.first : part.rest;
  const pad = padOut ? undefined : isFirst ? part.padFirst : part.padRest;
  const actions = pad !== undefined ? { ...pad, ...own } : own;
  return { ...(actions !== undefined ? { actions } : {}), ...(press !== undefined && !padOut ? { press } : {}), ...(touch !== undefined && !padOut ? { touch } : {}), ...(pointer !== undefined ? { pointer } : {}) };
}

export class RelayActionSource implements ActionSource {
  private readonly browser: ActionSource & { reset?: (reason?: string) => void };
  private test: { runs: Run[]; cursor: number; base: number; end: number; first: number; last: number; next: number; restart: boolean } | null = null;
  private onComplete: ((from: number, to: number) => void) | null = null;
  private uiHit: ((x: number, y: number) => string | null) | null = null;
  private effect: ((e: RelayEffect) => void) | null = null;
  /** The pointer buttons as the relay frames gave them (edges are derived from them). */
  private relayButtons = 0;
  /** Buttons whose press went to the UI (the game does not see them until they are released). */
  private uiHeld = 0;
  private pressKey: string | null = null;
  /** Where the relayed pointer was last (a held UI press reports its moves). */
  private lastPointer: { x: number; y: number } | null = null;
  /** The player's pad button style (the virtual pad's family follows it). */
  private style: PadStyle = 'auto';
  /** This exercise's frames already said a pad is the device in use. */
  private padSaid = false;
  /** The other players whose virtual pad they said so of. */
  private padsSaid: Readonly<Record<string, PlayerDeviceStatus>> = {};
  /** Who comes and goes with the next step that runs. */
  private coming: RosterEntry[] = [];
  /** The players of the running game (null: none here). */
  private players: Pick<PlayersControl, 'asAtStart' | 'asNow'> | null = null;
  /** A pad keyboard on the page is open: the virtual pad types, its actions and presses stay out of the frames. */
  private padHeld = false;
  /** The keyboard closed: the pad's steps stay out until one finds it at rest (what closed it must not act). */
  private padAfter = false;

  constructor(browser: ActionSource & { reset?: (reason?: string) => void }) {
    this.browser = browser;
  }

  /** A tool's recording of the frames the steps ran on (see play-recording.ts). */
  readonly recorder = new PlayRecorder(() => this.players?.asNow() ?? null);

  /** The players of the running game: whom a replay's restart begins with, and who is in when a recording begins. */
  setPlayers(players: Pick<PlayersControl, 'asAtStart' | 'asNow'> | undefined): void {
    this.players = players ?? null;
  }

  /** A recorded input stays recorded through the relay (its frames carry the host's answers). */
  get recorded(): boolean {
    return this.browser.recorded === true;
  }

  /** The frame a step ran on (the runtime's recording hook): to the tool's recording, and to the source's own. */
  record(frame: ActionFrame): void {
    this.recorder.take(frame);
    this.browser.record?.(frame);
  }

  /** The UI hit test (the key of the topmost UI target under x, y; null: the game view). */
  setUiHit(hit: ((x: number, y: number) => string | null) | null): void {
    this.uiHit = hit;
  }

  /** A pad keyboard opened (true) or closed (false) on the page. */
  /** The player's pad button style: the device a virtual pad's use reports shows its family. */
  setPadStyle(style: PadStyle): void {
    this.style = style;
  }

  /** The style a virtual pad's device shows now. */
  get padStyle(): PadStyle {
    return this.style;
  }

  holdPad(on: boolean): void {
    if (on) {
      this.padHeld = true;
      this.padAfter = false;
    } else if (this.padHeld) {
      this.padHeld = false;
      this.padAfter = true;
    }
  }

  /** Where UI edges and clicks go (the page's UI). */
  setEffectSink(sink: ((e: RelayEffect) => void) | null): void {
    this.effect = sink;
  }

  /**
   * Start an exercise from `firstStep`. With `restart` the game
   * restarts first (the replay: the start scenes, every object as authored)
   * and the frames begin at the new run's first step.
   */
  beginTest(frames: readonly RelayTestFrame[], firstStep: number, onComplete: (from: number, to: number) => void, restart = false): boolean {
    if (this.test !== null) return false;
    const runs: Run[] = [];
    let end = 0;
    for (const f of frames) {
      const steps = f.steps ?? 1;
      runs.push({
        ...partOf(f),
        start: f.stepOffset,
        end: f.stepOffset + steps,
        ui: f.ui !== undefined && f.ui.length > 0 ? f.ui : undefined,
        text: f.text !== undefined && f.text !== '' ? f.text : undefined,
        players: f.players !== undefined ? Object.entries(f.players).map(([slot, p]) => [slot, partOf(p)] as const) : undefined,
        roster: f.roster,
      });
      if (f.stepOffset + steps > end) end = f.stepOffset + steps;
    }
    runs.sort((a, b) => a.start - b.start);
    this.browser.reset?.('exclusive-test');
    this.test = { runs, cursor: 0, base: firstStep, end, first: -1, last: -1, next: firstStep - 1, restart };
    this.relayButtons = 0;
    this.uiHeld = 0;
    this.pressKey = null;
    this.padSaid = false;
    this.padsSaid = {};
    this.padAfter = false;
    this.coming = [];
    this.onComplete = onComplete;
    return true;
  }

  get testActive(): boolean {
    return this.test !== null;
  }

  sample(stepIndex: number): ActionFrame {
    const test = this.test;
    if (test === null) return this.browser.sample(stepIndex);
    test.next = stepIndex + 1;
    if (test.restart) {
      // This step asks for the restart; it happens at the next step's boundary, where the frames begin.
      test.restart = false;
      test.base = stepIndex + 1;
      const roster = this.players?.asAtStart() ?? [];
      return { stepIndex, ui: [{ kind: 'restart', doc: '', widget: '', name: '' }], ...(roster.length > 0 ? { roster } : {}) };
    }
    return this.at(test, stepIndex - test.base, stepIndex);
  }

  /**
   * A page frame in which the simulation holds (the game is
   * paused: a menu, the pause screen) while the exercise runs — it takes the
   * place of one step, so the frames' UI edges and pointer clicks still reach
   * the UI (a paused game's menu can be driven, and resumed); their actions
   * have nothing to drive and are not applied.
   */
  idle(): void {
    const test = this.test;
    // A restart waits for a step (a paused game restarts when it runs again).
    if (test === null || test.restart) return;
    const offset = test.next - test.base;
    test.base -= 1;
    this.at(test, offset, null);
  }

  private at(test: NonNullable<RelayActionSource['test']>, offset: number, stepIndex: number | null): ActionFrame {
    const index = stepIndex ?? 0;
    while (test.cursor < test.runs.length && test.runs[test.cursor]!.end <= offset) test.cursor += 1;
    const run = test.runs[test.cursor];
    if (run !== undefined && offset >= run.start && offset < run.end) {
      if (stepIndex !== null) {
        if (test.first < 0) test.first = stepIndex;
        test.last = stepIndex;
      }
      const isFirst = offset === run.start;
      if (isFirst && run.roster !== undefined) this.coming.push(...run.roster);
      if (isFirst && run.ui !== undefined) this.effect?.({ kind: 'ui', edges: run.ui });
      // The pad is at rest in a step that does not use it: what it held when a keyboard closed is let go.
      if (this.padAfter && !run.pad) this.padAfter = false;
      const padOut = this.padHeld || this.padAfter;
      const out: ActionFrame = { stepIndex: index, ...inputOf(run, isFirst, padOut) };
      if (out.pointer !== undefined) out.pointer = this.throughUi(out.pointer);
      if (run.players !== undefined) out.players = Object.fromEntries(run.players.map(([slot, part]) => [slot, inputOf(part, isFirst, padOut)]));
      if (stepIndex !== null && this.coming.length > 0) out.roster = this.coming.splice(0);
      // Typed after the frame's click (a click on a field then typing in it is one frame).
      if (isFirst && run.text !== undefined) this.effect?.({ kind: 'text', text: run.text });
      if (run.pad && !this.padSaid) {
        // The page's device (its glyphs) at once; the game's in the first step that runs.
        this.effect?.({ kind: 'virtualPad' });
        if (stepIndex !== null) {
          this.padSaid = true;
          out.input = { device: virtualPadDevice(this.style) };
        }
      }
      const pads = stepIndex !== null ? (run.players ?? []).filter(([slot, part]) => part.pad && this.padsSaid[slot] === undefined) : [];
      if (pads.length > 0) {
        this.padsSaid = { ...this.padsSaid, ...Object.fromEntries(pads.map(([slot]) => [slot, { device: virtualPadDevice(this.style) }])) };
        out.input = { ...out.input, players: this.padsSaid };
      }
      if (offset >= test.end - 1) this.finish();
      return out;
    }
    if (offset >= test.end) {
      this.finish();
      return neutralFrame(index);
    }
    // A gap: neutral (no action, no new pointer sample); the pad is at rest.
    this.padAfter = false;
    return neutralFrame(index);
  }

  /**
   * The pointer through the UI hit test. A press over a UI
   * target goes to the UI (the game sees neither it nor its release) and a
   * left press and release on one target clicks it; the game reads `overUi`
   * while the pointer is over one.
   */
  private throughUi(p: PointerSample): PointerSample {
    const key = p.locked === true || this.uiHit === null ? null : this.uiHit(p.x, p.y);
    const buttons = p.buttons ?? 0;
    const prev = this.relayButtons;
    this.relayButtons = buttons;
    const down = (p.pressed ?? 0) | (buttons & ~prev);
    const up = (p.released ?? 0) | (prev & ~buttons);
    const taken = key !== null ? down : 0;
    const last = this.lastPointer;
    this.lastPointer = { x: p.x, y: p.y };
    // A held UI press's moves (no new press or release this step) drag on the page.
    if ((this.uiHeld & 1) !== 0 && ((down | up) & 1) === 0 && last !== null && (last.x !== p.x || last.y !== p.y)) this.effect?.({ kind: 'pointer', phase: 'move', x: p.x, y: p.y });
    if (taken !== 0) {
      this.uiHeld |= taken;
      if ((taken & 1) !== 0) {
        this.pressKey = key;
        this.effect?.({ kind: 'pointer', phase: 'down', x: p.x, y: p.y });
      }
    }
    const upUi = up & this.uiHeld;
    if ((upUi & 1) !== 0) {
      // The release first: a drag it ends is no click.
      this.effect?.({ kind: 'pointer', phase: 'up', x: p.x, y: p.y });
      if (this.pressKey !== null && key === this.pressKey) this.effect?.({ kind: 'click', key: this.pressKey });
      this.pressKey = null;
    }
    const hidden = this.uiHeld;
    this.uiHeld &= ~upUi;
    if (key === null && hidden === 0) return p;
    const gameButtons = buttons & ~hidden;
    const pressed = (p.pressed ?? 0) & ~taken;
    const released = (p.released ?? 0) & ~upUi;
    return {
      x: p.x,
      y: p.y,
      ...(p.dx !== undefined ? { dx: p.dx } : {}),
      ...(p.dy !== undefined ? { dy: p.dy } : {}),
      ...(p.wheel !== undefined ? { wheel: p.wheel } : {}),
      ...(gameButtons !== 0 ? { buttons: gameButtons } : {}),
      ...(pressed !== 0 ? { pressed } : {}),
      ...(released !== 0 ? { released } : {}),
      ...(p.over !== undefined ? { over: p.over } : {}),
      ...(p.locked !== undefined ? { locked: p.locked } : {}),
      ...(key !== null ? { overUi: true } : {}),
    };
  }

  private finish(): void {
    const test = this.test;
    this.test = null;
    if (test === null) return;
    const from = test.first < 0 ? test.base : test.first;
    const to = test.last < 0 ? test.base : test.last;
    const cb = this.onComplete;
    this.onComplete = null;
    this.relayButtons = 0;
    this.uiHeld = 0;
    this.pressKey = null;
    this.lastPointer = null;
    this.browser.reset?.('physical-rearm');
    cb?.(from, to);
  }
}

const NO_EDGES: UiEdges = { up: false, down: false, left: false, right: false, submit: false, cancel: false, pause: false };
/** How many relayed UI edges wait for a host frame at most (a runaway exercise cannot grow the page). */
const RELAY_EDGE_QUEUE = 64;

/**
 * The relayed UI edges the page hands to its host frames: queued as the relay's steps give them, one per host frame
 * in arrival order, and dropped while nothing takes menu edges (as the browser's own are), so a walk's stick edges
 * never wait ahead of a later press, and a press made before a document opened never acts in it.
 */
export class RelayUiEdges {
  private readonly queue: RelayUiEdgeName[] = [];

  /** A relay step's edges. */
  push(edges: readonly RelayUiEdgeName[]): void {
    for (const edge of edges) if (this.queue.length < RELAY_EDGE_QUEUE) this.queue.push(edge);
  }

  /** This host frame's edges: the next relayed one, else the physical input's (`drop`: none, and the queue is emptied). */
  sample(physical: UiEdges, drop: boolean): UiEdges {
    if (drop) {
      this.queue.length = 0;
      return physical;
    }
    const edge = this.queue.shift();
    return edge === undefined ? physical : { ...NO_EDGES, [edge]: true };
  }
}
