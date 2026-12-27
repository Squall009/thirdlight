/**
 * What each player at this machine plays with.
 *
 * The first of them, who has been here longest, has the keyboard, the mouse
 * and one gamepad, the first they use (every gamepad, in a game nobody else
 * is in or may join: it plays on whatever is at hand). Once they leave, the
 * next one is the first, and goes on playing on what they had until they use
 * something else. Every other one has a single device of their own:
 * the gamepad (or the keyboard and mouse) they joined with. A press of the
 * join input on a device that is not the first player's asks the game for
 * another player, and that device waits for them. Whoever is in the game
 * without a device (a script let them in, or their gamepad was unplugged)
 * gets the next free gamepad somebody presses a button or pushes a stick on.
 *
 * One gamepad beside a keyboard may be the first player's or the second's.
 * It is the first's once they have played on it for a while, or when they
 * never played on the keyboard; before that its join input lets somebody
 * else in, however often its other buttons were tried.
 *
 * The press that joined never acts in the game, nor in a menu: a new player's
 * held controls read as held, never as pressed, and a gamepad given back is
 * nobody's until everything on it is let go.
 *
 * Every player reads the project's one set of actions, each through an
 * evaluator of their own (a press is one player's).
 *
 * No browser API here: the binding polls the devices and hands their state in.
 */
import type { InputPress, PlayerInput, PointerSample } from '@thirdlight/runtime';
import { createActionEvaluator, type InputActionLike, type InputConfigLike, type PadState, type RawDeviceState } from './actions';
import { PAD_IN_USE_AXIS } from './virtual-pad';

/** One device: a gamepad by its slot in the browser's list, or the keyboard with the mouse. */
export type PlayerDevice = number | 'keyboard';

/** Who plays at this machine, as the game says. */
export interface LocalPlayers {
  /** Their slots, who has been here longest first (none: nobody plays here yet). */
  readonly slots: readonly number[];
  /** How many more a press may let in now. */
  readonly room: number;
  /** The action whose press joins (null: a gamepad's Start button; the first may come with a key of `FIRST_KEYS` too). */
  readonly joinAction: string | null;
}

type Pads = readonly (PadState | null)[];
type Evaluator = ReturnType<typeof createActionEvaluator>;

/** A gamepad's Start button in the standard layout. */
const START_BUTTON = 9;
/** The keys that let the first player in where no action is named for it. */
const FIRST_KEYS: readonly string[] = ['Enter', 'NumpadEnter', 'Space'];
/** How long a device waits for the player its press asked for (ms): long enough for a server's answer, short enough that a refused gamepad soon plays along again. */
const ASK_MS = 5000;
/** The first player plays on a device for good after this long on it (ms). */
const SETTLED_MS = 2000;
/** The most of its use that counts (ms): this much of the other device turns it over again. */
const MOST_USE_MS = 10_000;
/** The most a single look at a device in use adds (ms). */
const LOOK_MS = 100;
/** What of a gamepad is touched: its buttons, and whether a stick is pushed. */
interface Touched {
  readonly buttons: readonly boolean[];
  readonly pushed: boolean;
}
const UNTOUCHED: Touched = { buttons: [], pushed: false };

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_INPUT: RawDeviceState = { keys: NO_KEYS, pressedKeys: NO_KEYS, gamepad: null, pads: [], pointer: null };

const pushed = (p: PadState): boolean => p.axes.some((v) => Math.abs(v) > PAD_IN_USE_AXIS);
const atRest = (p: PadState): boolean => !p.buttons.includes(true) && !pushed(p);
/** The fingers on a gamepad's touchpad as a frame carries them (none: nothing). */
export const touchOf = (pad: PadState | null): Pick<PlayerInput, 'touch'> => (pad?.touch === undefined || pad.touch.fingers.length === 0 ? {} : { touch: pad.touch.fingers });

/** A player besides the first. */
interface Other {
  readonly slot: number;
  device: PlayerDevice | null;
  evaluator: Evaluator;
  /** The first button or key they pressed since the last sample. */
  press: InputPress | null;
}

/** What the keyboard and the mouse gave since the last sample. */
export interface KeyboardAndMouse {
  readonly keys: ReadonlySet<string>;
  readonly pressedKeys: ReadonlySet<string>;
  readonly pointer: RawDeviceState['pointer'];
  /** The pointer as the frame carries it (null: none seen yet). */
  readonly sample: PointerSample | null;
}

export function createPlayerDevices(given: InputConfigLike) {
  let config = given;
  let players: LocalPlayers | null = null;
  const others = new Map<number, Other>();
  /** The gamepad the first player uses (null: none yet, or it was unplugged). */
  let firstPad: number | null = null;
  /** How long they played on the keyboard with the mouse, and on that gamepad: use of the one takes from the other (ms). */
  const use = { keyboard: { ms: 0, at: -Infinity }, pad: { ms: 0, at: -Infinity } };
  /** The gamepad they played on was unplugged: the next one pressed is theirs. */
  let firstLost = false;
  /** Devices whose press asked for a player, in order. */
  let asked: { readonly device: PlayerDevice; readonly until: number }[] = [];
  /** Gamepads nobody has until they are at rest. */
  const resting = new Set<number>();
  /** Each gamepad's buttons at the last look, and whether a stick was pushed. */
  const seen = new Map<number, Touched>();
  /**
   * What is taken as the last look at a gamepad that was not there. A browser shows one once somebody presses something
   * on it, so what it comes with is pressed; what one holds at the first look of all is not (null).
   */
  let unseen: Touched | null = null;
  /** Joins asked for that the game was not told of yet. */
  let requests = 0;

  const newcomer = (): Evaluator => {
    const e = createActionEvaluator(config);
    e.freshActivation();
    return e;
  };
  const first = (): number | null => players?.slots[0] ?? null;
  const ownerOf = (device: PlayerDevice): Other | null => {
    for (const o of others.values()) if (o.device === device) return o;
    return null;
  };
  const waiting = (device: PlayerDevice): boolean => asked.some((a) => a.device === device);
  const free = (device: PlayerDevice | null): void => {
    if (typeof device === 'number') resting.add(device);
  };
  /** The first player plays on a device for good from now on (null: on none, they are asked by the next press). */
  const settle = (device: PlayerDevice | null): void => {
    firstPad = typeof device === 'number' ? device : null;
    use.keyboard.ms = device === 'keyboard' ? SETTLED_MS : 0;
    use.pad.ms = firstPad !== null ? SETTLED_MS : 0;
    firstLost = false;
  };
  /** Somebody else plays here, or may come in by a press. */
  const shared = (): boolean => players !== null && (players.slots.length > 1 || players.room > 0);
  /** The bindings of the join action that fit a kind of device. */
  const joinBindings = (kind: string): readonly { readonly button?: unknown; readonly code?: unknown }[] | null => {
    const name = players?.joinAction ?? null;
    return name === null ? null : (config.actions.find((a) => a.name === name)?.bindings ?? []).filter((b) => b.kind === kind);
  };
  const joinsWithButton = (button: number): boolean => joinBindings('gamepadButton')?.some((b) => b.button === button) ?? button === START_BUTTON;
  const joinsWithKey = (code: string): boolean => {
    const named = joinBindings('key');
    return named === null ? first() === null && FIRST_KEYS.includes(code) : named.some((b) => b.code === code);
  };
  /** Whether a device is the first player's (they used nothing yet: the next one they touch is). */
  const isFirsts = (device: PlayerDevice): boolean => {
    if (firstLost || use.keyboard.ms + use.pad.ms === 0) return true;
    if (device === 'keyboard') return use.keyboard.ms > use.pad.ms;
    return firstPad === device && (use.pad.ms >= SETTLED_MS || use.keyboard.ms < SETTLED_MS);
  };
  /** Whether a press on a device may be somebody else's than the first player's. */
  const isFree = (device: PlayerDevice): boolean => (first() === null || !isFirsts(device)) && ownerOf(device) === null && !waiting(device);
  /** A device goes to somebody else than the first player. */
  const give = (device: PlayerDevice): void => {
    if (firstPad !== device) return;
    firstPad = null;
    use.pad.ms = 0;
  };
  const ask = (device: PlayerDevice, now: number): void => {
    give(device);
    asked.push({ device, until: now + ASK_MS });
    requests += 1;
  };

  return {
    /** The game has players who come and go (false: a game of one, to whom every device belongs). */
    get on(): boolean {
      return players !== null;
    },
    /** The first player's slot (null: nobody plays here). */
    first,
    /**
     * Who plays here now (null: a game of one player, every device is theirs). Called every frame; the same object again changes nothing.
     * Returns what another player goes on playing on who is the first one now (null: nobody is, or they have nothing yet).
     */
    set(next: LocalPlayers | null): PlayerDevice | null {
      if (next === players) return null;
      const nobody = first() === null;
      let theirs: PlayerDevice | null = null;
      players = next;
      const [lead, ...rest] = next?.slots ?? [];
      if (nobody && lead !== undefined) {
        // They play on what they joined with; what they hold of it is let go first.
        theirs = asked.shift()?.device ?? null;
        settle(theirs);
        free(theirs);
      }
      for (const o of [...others.values()]) {
        if (rest.includes(o.slot)) continue;
        others.delete(o.slot);
        // Who is the first now goes on playing on their device.
        if (o.slot === lead) settle((theirs = o.device));
        else free(o.device);
      }
      for (const slot of rest) if (!others.has(slot)) others.set(slot, { slot, device: asked.shift()?.device ?? null, evaluator: newcomer(), press: null });
      return theirs;
    },
    /** The first player uses a device (told at every look at it while they do). */
    firstPlaysOn(device: PlayerDevice, now: number): void {
      if (device !== 'keyboard' && firstPad !== device) {
        firstPad = device;
        use.pad.ms = 0;
      }
      const [on, off] = device === 'keyboard' ? [use.keyboard, use.pad] : [use.pad, use.keyboard];
      const ms = Math.min(LOOK_MS, Math.max(0, now - on.at));
      on.at = now;
      on.ms = Math.min(MOST_USE_MS, on.ms + ms);
      off.ms = Math.max(0, off.ms - ms);
      firstLost = false;
    },
    /** The gamepads as polled: who lost theirs, who gets one, who asks to join (`quiet`: a rebind listens to them). Every poll goes through here, before anything else reads it. */
    look(pads: Pads, now: number, quiet: boolean): void {
      if (players === null) return;
      if (asked.length > 0) {
        for (const a of asked) if (a.until <= now) free(a.device);
        asked = asked.filter((a) => a.until > now);
      }
      const gone = (device: PlayerDevice | null): boolean => typeof device === 'number' && (pads[device] ?? null) === null;
      if (gone(firstPad)) {
        firstLost = use.pad.ms > use.keyboard.ms;
        firstPad = null;
        use.pad.ms = 0;
      }
      for (const o of others.values()) {
        if (!gone(o.device)) continue;
        o.device = null;
        o.evaluator.reset();
      }
      for (let i = 0; i < pads.length; i += 1) {
        const pad = pads[i] ?? null;
        const last = seen.get(i) ?? unseen;
        if (pad === null) {
          seen.delete(i);
          resting.delete(i);
          continue;
        }
        const push = pushed(pad);
        seen.set(i, { buttons: pad.buttons, pushed: push });
        if (resting.has(i)) {
          if (atRest(pad)) resting.delete(i);
          continue;
        }
        const downs = last === null ? [] : pad.buttons.flatMap((down, b) => (down && last.buttons[b] !== true ? [b] : []));
        if (downs.length === 0 && (last === null || last.pushed || !push)) continue;
        const owner = ownerOf(i);
        if (owner !== null) {
          if (downs.length > 0) owner.press ??= downs[0]! <= 31 ? { device: 'gamepad', code: `button${downs[0]!}` } : null;
          continue;
        }
        if (quiet || !isFree(i)) continue;
        const without = [...others.values()].find((o) => o.device === null);
        if (without !== undefined) {
          give(i);
          without.device = i;
          without.evaluator = newcomer();
        } else if (asked.length < players.room && downs.some(joinsWithButton)) ask(i, now);
      }
      unseen = UNTOUCHED;
    },
    /** A key went down: whose press it is (`joins`: it asked for another player, nothing else reads it). */
    key(code: string, now: number): 'first' | 'another' | 'joins' {
      if (players === null) return 'first';
      const owner = ownerOf('keyboard');
      if (owner !== null) {
        owner.press ??= { device: 'keyboard', code };
        return 'another';
      }
      if (asked.length >= players.room || !joinsWithKey(code) || !isFree('keyboard')) return 'first';
      ask('keyboard', now);
      return 'joins';
    },
    /** Whether a gamepad is not the first player's to play with: another has it, asked for a player with it or gave it back, or they have one and others may come in with this. */
    isTaken: (pad: number): boolean => players !== null && (resting.has(pad) || waiting(pad) || ownerOf(pad) !== null || (shared() && firstPad !== null && firstPad !== pad)),
    /** The player besides the first who has a device (null: nobody; one that asked to join or was given back is no player's yet). */
    playerOf: (device: PlayerDevice): number | null => ownerOf(device)?.slot ?? null,
    /** The keyboard and the mouse are another player's. */
    get keyboardTaken(): boolean {
      return players !== null && ownerOf('keyboard') !== null;
    },
    /** The joins asked for since the last call. */
    takeRequests(): number {
      const n = requests;
      requests = 0;
      return n;
    },
    /** What everybody but the first does this sample, by slot (null: there is only the first); `active`: which actions a player has now (undefined: all). */
    sample(pads: Pads, hand: KeyboardAndMouse, now: number, active: (slot: number) => ((action: InputActionLike) => boolean) | undefined): Record<string, PlayerInput> | null {
      if (others.size === 0) return null;
      const out: Record<string, PlayerInput> = {};
      for (const o of others.values()) {
        const pad = typeof o.device === 'number' ? (pads[o.device] ?? null) : null;
        const keyboard = o.device === 'keyboard';
        const raw: RawDeviceState = keyboard ? { ...NO_INPUT, keys: hand.keys, pressedKeys: hand.pressedKeys, pointer: hand.pointer, now } : { ...NO_INPUT, gamepad: pad, pads: pads.map((p, i) => (i === o.device ? p : null)), now };
        const actions = o.evaluator.sample(raw, active(o.slot));
        out[o.slot] = { actions, ...(keyboard && hand.sample !== null ? { pointer: hand.sample } : {}), ...(o.press !== null ? { press: o.press } : {}), ...touchOf(pad) };
        o.press = null;
      }
      return out;
    },
    /** The gamepad of a player besides the first (null: they have none). */
    padOf(slot: number): number | null {
      const device = others.get(slot)?.device;
      return typeof device === 'number' ? device : null;
    },
    /** Each player's device but the first's, by slot (null: they wait for one). */
    devices: (): readonly { readonly slot: number; readonly device: PlayerDevice | null }[] => [...others.values()].map((o) => ({ slot: o.slot, device: o.device })),
    /** The project's actions are bound to other controls now. */
    configure(next: InputConfigLike): void {
      config = next;
      for (const o of others.values()) o.evaluator = newcomer();
    },
    /** What reads the actions for a player besides the first (undefined: they are not here). */
    evaluatorOf: (slot: number): Evaluator | undefined => others.get(slot)?.evaluator,
    /** Every other player's evaluator (a suspension). */
    each(change: (evaluator: Evaluator) => void): void {
      for (const o of others.values()) change(o.evaluator);
    },
  };
}
