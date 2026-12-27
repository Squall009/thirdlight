/**
 * The gamepads the page uses directly beside the browser's own list of them.
 *
 * A browser lists a DualSense with its buttons and sticks. What it does past
 * them (its triggers push back, its touchpad, on some systems its rumble too)
 * needs a connection of the page's own (WebHID), which the player allows once
 * in the browser's own window; a desktop build has it without asking. Nothing
 * is opened before the game uses one of these.
 *
 * Nothing tells which device of the one kind is which gamepad of the other:
 * where there is one of each they are the same, otherwise the one that shows
 * the same buttons pressed is. From then on it is read here and stands in the
 * list in the browser's place, under the same id. Nothing is told to it
 * before, as a DualSense on Bluetooth then reports in a way that some
 * systems' gamepad lists do not read. One that already does is missing from
 * such a list, or never moves in it: it gets a place of its own once somebody
 * presses something on it.
 */
import type { PadTriggerEffect } from '@thirdlight/runtime';
import { DIRECT_GAMEPADS, isDirectGamepad, type GamepadModel } from '@thirdlight/shared';

import { dualSenseLink, type DualSenseLink, type HidDevice } from './dualsense-link';
import type { PadActuator } from './pad-rumble';
import type { PadTouch } from './touchpad';

/** The browser's list of devices (WebHID; the DOM typings have none of it). */
export interface Hid extends EventTarget {
  getDevices(): Promise<readonly HidDevice[]>;
  requestDevice(options: { readonly filters: readonly GamepadModel[] }): Promise<readonly HidDevice[]>;
}

export interface PadLinksHost {
  /** Null: this browser has none, or the page may not use it. */
  readonly hid: Hid | null;
  now(): number;
  /** Whether the browser would ask the player now: only right after a click or a key. */
  mayAsk(): boolean;
  /** Tell when it would (the next click or key); returns the end of the waiting. */
  whenMayAsk(go: () => void): () => void;
  /** A gamepad could not be used directly. */
  failed(message: string): void;
}

/** A gamepad the page uses directly, at its place in the list. */
export interface LinkedPad {
  readonly motors: PadActuator;
  triggers(left: PadTriggerEffect | null, right: PadTriggerEffect | null): void;
  touch(now: number): PadTouch | null;
}

interface Linked {
  readonly link: DualSenseLink;
  /** Its place in the list everything reads, and its id there: the browser's, or as a browser would name it (null: none yet). */
  seat: { readonly at: number; readonly id: string } | null;
  /** Its entry in the browser's list (null: not known, or it has none). */
  entry: { readonly at: number; readonly id: string } | null;
  /** The entry that shows the same buttons pressed as it does, and since when. */
  like: { readonly entry: number; readonly since: number } | null;
  /** Since when it shows presses while no entry does. */
  unseen: number | null;
}

/** An entry of the browser's list that may be one of the devices. */
interface Candidate {
  readonly entry: number;
  readonly id: string;
  readonly held: string;
}

/** An entry shows the same presses as a device for this long to be it (ms): two players may press the same button in one moment. */
const SAME_MS = 60;
/** Presses the browser's list does not show for this long are of a gamepad it does not read (ms). */
const UNSEEN_MS = 500;
/** How long a click or key is waited for once the player asked with the gamepad (ms). */
const ASK_MS = 20_000;
/** The buttons that are on or off for the browser and the device alike (the triggers are pressed from another pull on, the last ones are not the page's everywhere). */
const COMPARED = [0, 1, 2, 3, 4, 5, 8, 9, 10, 11, 12, 13, 14, 15];

const heldOf = (down: (button: number) => boolean): string => COMPARED.filter(down).join();
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error)).slice(0, 200);

/** The model a browser names in a gamepad's id ("… Vendor: 054c Product: 0ce6)"). */
function modelOf(id: string): Partial<GamepadModel> {
  const m = /vendor:\s*([0-9a-f]{4})\s+product:\s*([0-9a-f]{4})/i.exec(id);
  return m === null ? {} : { vendorId: parseInt(m[1]!, 16), productId: parseInt(m[2]!, 16) };
}
/** Whether a gamepad of the browser's list does more once the page uses it directly. */
export const isLinkable = (pad: Gamepad): boolean => isDirectGamepad(modelOf(pad.id));

const hex = (n: number): string => n.toString(16).padStart(4, '0');
/** A device's id as a browser would list it. */
const idOf = (d: HidDevice): string => `${d.productName || 'DualSense Wireless Controller'} (STANDARD GAMEPAD Vendor: ${hex(d.vendorId)} Product: ${hex(d.productId)})`;

/** An entry as a browser's list would have it (without what the typings keep of an older standard). */
const listed = (pad: Omit<Gamepad, 'hapticActuators'>): Gamepad => pad as Gamepad;
/** A gamepad of the browser's at another place than its own. */
const movedTo = (gp: Gamepad, index: number): Gamepad => listed({ id: gp.id, index, connected: gp.connected, mapping: gp.mapping, timestamp: gp.timestamp, axes: gp.axes, buttons: gp.buttons, vibrationActuator: gp.vibrationActuator });

export function createPadLinks(host: PadLinksHost) {
  let links: Linked[] = [];
  /** Devices being opened, and those that could not be (they are not tried again unasked). */
  const opening = new Set<HidDevice>();
  const refused = new WeakSet<HidDevice>();
  /** Gamepads of the browser's that are not at their own place (another had it before), by their entry. */
  const moved = new Map<number, { readonly id: string; readonly at: number }>();
  /** What each entry that may be one of the devices showed at the last look, and when one of them last changed. */
  let shown = new Map<number, string>();
  let changedAt = -Infinity;
  let wanted = false;
  let ended = false;
  /** The player is asked, or will be by the next click or key. */
  let asking = false;
  let failed = false;
  let stopWaiting = (): void => undefined;

  const fail = (what: string, error: unknown): void => {
    failed = true;
    host.failed(`${what}: ${messageOf(error)}`);
  };
  /** Open a device (true: it was not before). */
  const open = async (device: HidDevice): Promise<boolean> => {
    if (ended || opening.has(device) || links.some((l) => l.link.device === device)) return false;
    opening.add(device);
    try {
      if (!device.opened) await device.open();
      if (ended) await device.close();
      else links.push({ link: dualSenseLink(device, host.now), seat: null, entry: null, like: null, unseen: null });
      return true;
    } catch (error) {
      refused.add(device);
      fail('a DualSense could not be opened (another program has it, or the system does not let the browser)', error);
      return false;
    } finally {
      opening.delete(device);
    }
  };
  /** Open what the page may use already; returns how many more it has now. */
  const openAllowed = async (again: boolean): Promise<number> => {
    try {
      const devices = (await host.hid!.getDevices()).filter((d) => isDirectGamepad(d) && (again || !refused.has(d)));
      return (await Promise.all(devices.map(open))).filter(Boolean).length;
    } catch (error) {
      fail('the page may not use a gamepad directly', error);
      return 0;
    }
  };
  const ask = async (): Promise<void> => {
    try {
      const chosen = await host.hid!.requestDevice({ filters: DIRECT_GAMEPADS });
      await Promise.all(chosen.map(open));
    } catch (error) {
      fail('the browser did not let the player choose a gamepad', error);
    } finally {
      asking = false;
    }
  };

  const onConnect = (e: Event): void => {
    const { device } = e as Event & { readonly device: HidDevice };
    if (isDirectGamepad(device)) void open(device);
  };
  const onDisconnect = (e: Event): void => {
    const { device } = e as Event & { readonly device: HidDevice };
    for (const l of links) if (l.link.device === device) l.link.end();
    links = links.filter((l) => l.link.device !== device);
  };
  const start = (): void => {
    if (wanted) return;
    wanted = true;
    host.hid?.addEventListener('connect', onConnect);
    host.hid?.addEventListener('disconnect', onDisconnect);
  };

  /** The lowest place nobody has. */
  const freePlace = (list: ArrayLike<Gamepad | null>): number => {
    let at = 0;
    while ((list[at] ?? null) !== null || links.some((l) => l.seat?.at === at) || [...moved.values()].some((m) => m.at === at)) at += 1;
    return at;
  };
  const isTaken = (at: number): boolean => links.some((l) => l.seat?.at === at);
  const seat = (l: Linked, at: number, id: string): void => {
    if (l.seat !== null) return;
    l.seat = { at, id };
    void l.link.begin();
  };
  const isEntry = (l: Linked, { entry, id }: Candidate, list: ArrayLike<Gamepad | null>): void => {
    const at = moved.get(entry)?.at ?? (isTaken(entry) ? freePlace(list) : entry);
    moved.delete(entry);
    l.entry = { at: entry, id };
    l.like = null;
    l.unseen = null;
    seat(l, at, id);
  };
  /** The browser's gamepads that may be one of the devices, but are not known to be. */
  const candidates = (list: ArrayLike<Gamepad | null>, now: number): Candidate[] => {
    const out: Candidate[] = [];
    for (let i = 0; i < list.length; i += 1) {
      const gp = list[i];
      if (gp && gp.connected !== false && gp.mapping === 'standard' && isLinkable(gp) && !links.some((l) => l.entry?.at === i)) out.push({ entry: i, id: gp.id, held: heldOf((b) => gp.buttons[b]?.pressed === true) });
    }
    if (out.some((c) => (shown.get(c.entry) ?? '') !== c.held)) changedAt = now;
    shown = new Map(out.map((c) => [c.entry, c.held]));
    return out;
  };
  /** Find out which entry of the browser's list each device is. */
  const settle = (list: ArrayLike<Gamepad | null>): void => {
    for (const l of links) if (l.entry !== null && list[l.entry.at]?.id !== l.entry.id) l.entry = null;
    const unknown = links.filter((l) => l.entry === null);
    const waiting = unknown.filter((l) => l.link.controls() !== null);
    if (waiting.length === 0) return;
    const now = host.now();
    const free = candidates(list, now);
    if (unknown.length === 1 && opening.size === 0 && free.length === 1) {
      isEntry(waiting[0]!, free[0]!, list);
      return;
    }
    for (const l of waiting) {
      const held = heldOf((b) => l.link.controls()?.buttons[b] === true);
      const same = held === '' ? [] : free.filter((c) => c.held === held && !links.some((o) => o.entry?.at === c.entry));
      if (same.length !== 1) l.like = null;
      else if (l.like?.entry !== same[0]!.entry) l.like = { entry: same[0]!.entry, since: now };
      else if (now - l.like.since >= SAME_MS) {
        isEntry(l, same[0]!, list);
        continue;
      }
      if (l.seat !== null) continue;
      if (held !== '') l.unseen ??= now;
      if (l.unseen !== null && changedAt >= l.unseen - SAME_MS) l.unseen = null;
      if (l.unseen !== null && now - l.unseen >= UNSEEN_MS) seat(l, freePlace(list), idOf(l.link.device));
    }
  };
  const padOf = (l: Linked, { at, id }: { readonly at: number; readonly id: string }): Gamepad | null => {
    const c = l.link.controls();
    if (c === null) return null;
    const buttons = c.buttons.map((pressed, i) => ({ pressed, touched: c.values[i]! > 0, value: c.values[i]! }));
    return listed({ id, index: at, connected: true, mapping: 'standard', timestamp: host.now(), axes: c.axes, buttons, vibrationActuator: l.link.motors as unknown as GamepadHapticActuator });
  };

  return {
    /** The browser's list with the gamepads used directly in it. */
    merge(list: ArrayLike<Gamepad | null>): ArrayLike<Gamepad | null> {
      if (links.length === 0 && moved.size === 0) return list;
      for (const [entry, m] of moved) if (list[entry]?.id !== m.id) moved.delete(entry);
      settle(list);
      const out: (Gamepad | null)[] = [];
      for (const l of links) if (l.seat !== null) out[l.seat.at] = padOf(l, l.seat);
      for (let i = 0; i < list.length; i += 1) {
        const gp = list[i];
        if (!gp || links.some((l) => l.entry?.at === i)) continue;
        if (!moved.has(i) && isTaken(i)) moved.set(i, { id: gp.id, at: freePlace(list) });
        const at = moved.get(i)?.at ?? i;
        out[at] = at === i ? gp : movedTo(gp, at);
      }
      return Array.from(out, (gp) => gp ?? null);
    },
    /** The gamepad used directly at a place in the list (null: there is none). */
    at: (place: number | null): LinkedPad | null => links.find((l) => l.seat !== null && l.seat.at === place)?.link ?? null,
    /** The game uses what only a direct connection gives: what the page may use already is opened, without asking anybody. */
    want(): void {
      if (host.hid === null || wanted || ended) return;
      start();
      void openAllowed(false);
    },
    /** The player wants a gamepad used directly: what the page may not use yet the browser asks them for. */
    connect(): void {
      if (host.hid === null || ended) return;
      stopWaiting();
      start();
      asking = true;
      failed = false;
      void openAllowed(true).then((opened) => {
        if (opened > 0 || failed || ended) asking = false;
        else if (host.mayAsk()) void ask();
        else {
          // (They pressed a button of a gamepad: to the browser that is neither a click nor a key.)
          const over = (): void => {
            clearTimeout(timer);
            stop();
            stopWaiting = () => undefined;
          };
          const timer = setTimeout(() => stopWaiting(), ASK_MS);
          const stop = host.whenMayAsk(() => {
            over();
            void ask();
          });
          stopWaiting = () => {
            over();
            asking = false;
          };
        }
      });
    },
    /** This page may use gamepads directly. */
    possible: host.hid !== null,
    asking: (): boolean => asking,
    failed: (): boolean => failed,
    /** All of them stand still at once. */
    rest(): void {
      for (const l of links) l.link.rest();
    },
    end(): void {
      ended = true;
      stopWaiting();
      host.hid?.removeEventListener('connect', onConnect);
      host.hid?.removeEventListener('disconnect', onDisconnect);
      for (const { link } of links) {
        link.rest();
        link.end();
        link.device.close().catch(() => undefined);
      }
      links = [];
    },
  };
}

/** The browser's own parts a page's direct gamepads take (each null where there is none). */
export function browserPadLinks(win: Window | null, doc: Document | null, nav: Navigator | null, now: () => number): ReturnType<typeof createPadLinks> {
  const { hid, userActivation } = (nav ?? {}) as { readonly hid?: Hid; readonly userActivation?: { readonly isActive: boolean } };
  const policy = (doc as { readonly featurePolicy?: { allowsFeature?(name: string): boolean } } | null)?.featurePolicy;
  // (A page inside another one that does not let it has the list too, and every call to it fails.)
  const allowed = typeof hid?.getDevices === 'function' && policy?.allowsFeature?.('hid') !== false;
  const mayAsk = (): boolean => userActivation?.isActive !== false;
  return createPadLinks({
    hid: allowed ? hid : null,
    now,
    mayAsk,
    whenMayAsk(go) {
      const kinds = ['keydown', 'mousedown', 'pointerup'] as const;
      const on = (): void => {
        if (mayAsk()) go();
      };
      for (const kind of kinds) win?.addEventListener(kind, on, true);
      return () => {
        for (const kind of kinds) win?.removeEventListener(kind, on, true);
      };
    },
    failed: (message) => console.warn(`[input] ${message}`),
  });
}
