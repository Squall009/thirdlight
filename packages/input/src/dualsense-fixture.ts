/**
 * DualSense gamepads in software, for the tests of what a page does with
 * them: as devices it opens (WebHID), and as its browser lists them among the
 * gamepads. The tests hold them and feel them.
 *
 * They keep the rules of real ones, from the public descriptions of their
 * reports, not from what the page's side does:
 * - over Bluetooth one tells of its buttons and sticks alone until it is told
 *   or asked anything; from then on it sends its full report, also after the
 *   page that asked is gone;
 * - it throws away a Bluetooth report whose checksum is wrong, and what it is
 *   told right after it was asked for its full reports;
 * - it does what the last report said (a rumble goes on), and leaves alone
 *   what a report's flags do not name;
 * - a browser on Windows lists it without motors, and does not read the full
 *   report over Bluetooth.
 */
import { crc32 } from '@thirdlight/shared';

import type { HidDevice } from './dualsense-link';
import type { Hid } from './pad-links';

export type Side = 'left' | 'right';

/** The standard gamepad's buttons by what is printed on a DualSense. */
export const BUTTON = { cross: 0, circle: 1, square: 2, triangle: 3, L1: 4, R1: 5, L2: 6, R2: 7, create: 8, options: 9, up: 12, down: 13, left: 14, right: 15, touchpad: 17 } as const;

/** Its button bits by standard index (the byte of the three, the bit). */
const BITS: Readonly<Record<number, readonly [number, number]>> = { 2: [0, 4], 0: [0, 5], 1: [0, 6], 3: [0, 7], 4: [1, 0], 5: [1, 1], 6: [1, 2], 7: [1, 3], 8: [1, 4], 9: [1, 5], 10: [1, 6], 11: [1, 7], 16: [2, 0], 17: [2, 1] };
/** Its D-pad's values for up, right, down, left pressed (as bits 1, 2, 4, 8). */
const HATS: Readonly<Record<number, number>> = { 1: 0, 3: 1, 2: 2, 6: 3, 4: 4, 12: 5, 8: 6, 9: 7 };

/** How long one that was asked for its full reports over Bluetooth misses what it is told (ms; SDL waits ten). */
const SWITCH_MS = 8;

interface Held {
  buttons: Set<number>;
  /** −1 to 1: left x, y, right x, y. */
  sticks: [number, number, number, number];
  /** How far each trigger is pulled (0–1). */
  L2: number;
  R2: number;
  fingers: { id: number; x: number; y: number }[];
}

const copyOf = (h: Held): Held => ({ buttons: new Set(h.buttons), sticks: [...h.sticks], L2: h.L2, R2: h.R2, fingers: h.fingers.map((f) => ({ ...f })) });

export interface SoftDualSenseOptions {
  readonly bluetooth?: boolean;
  /** Its firmware's version as it tells it (absent: a new one). */
  readonly firmware?: number;
  /** Another program asked for its full reports before. */
  readonly full?: boolean;
  readonly edge?: boolean;
}

export class SoftDualSense extends EventTarget implements HidDevice {
  readonly vendorId = 0x054c;
  readonly productId: number;
  readonly productName = 'DualSense Wireless Controller';
  readonly collections;
  opened = false;
  /** Another program has it for itself. */
  busy = false;
  readonly held: Held = { buttons: new Set(), sticks: [0, 0, 0, 0], L2: 0, R2: 0, fingers: [] };
  /** Reports it was sent (also those it threw away). */
  told = 0;
  readonly bluetooth: boolean;
  private readonly firmware: number;
  private full: boolean;
  /** It was only just asked for its full reports. */
  private switching = false;
  /** What a browser that does not read its full reports read last. */
  private frozen: Held | null = null;
  private motors: readonly [number, number] = [0, 0];
  private readonly effects: Record<Side, Uint8Array> = { left: new Uint8Array(11), right: new Uint8Array(11) };

  constructor(options: SoftDualSenseOptions = {}) {
    super();
    this.productId = options.edge === true ? 0x0df2 : 0x0ce6;
    this.bluetooth = options.bluetooth === true;
    this.firmware = options.firmware ?? 0x0630;
    this.full = !this.bluetooth;
    this.collections = [{ usagePage: 1, usage: 5, inputReports: this.bluetooth ? [{ reportId: 0x01 }, { reportId: 0x31 }] : [{ reportId: 0x01 }] }];
    if (options.full === true) this.askedForAll();
    this.switching = false;
  }

  open(): Promise<void> {
    if (this.busy) return Promise.reject(new DOMException('Failed to open the device.', 'NotAllowedError'));
    this.opened = true;
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.opened = false;
    return Promise.resolve();
  }
  receiveFeatureReport(id: number): Promise<DataView> {
    if (!this.opened || id !== 0x20) return Promise.reject(new DOMException('Failed to receive the feature report.', 'NotAllowedError'));
    this.askedForAll();
    const answer = new DataView(new ArrayBuffer(64));
    answer.setUint8(0, id);
    answer.setUint16(44, this.firmware, true);
    return Promise.resolve(answer);
  }
  sendReport(id: number, data: Uint8Array): Promise<void> {
    if (!this.opened || data.byteLength > (this.bluetooth ? 546 : 47)) return Promise.reject(new DOMException('Failed to write the report.', 'NotAllowedError'));
    this.told += 1;
    if (!this.bluetooth) {
      if (id === 0x02) this.does(data);
      return Promise.resolve();
    }
    const misses = this.switching || !this.full;
    this.askedForAll();
    const signed = crc32(Uint8Array.of(0xa2, id, ...data.subarray(0, 73)));
    if (!misses && id === 0x31 && data.byteLength === 77 && data[1] === 0x10 && new DataView(data.buffer, data.byteOffset).getUint32(73, true) === signed) this.does(data.subarray(2, 49));
    return Promise.resolve();
  }

  /** Over Bluetooth: from now on it sends its full report. */
  private askedForAll(): void {
    if (this.full) return;
    this.full = true;
    this.switching = true;
    setTimeout(() => (this.switching = false), SWITCH_MS);
    this.frozen = copyOf(this.held);
  }

  private does(part: Uint8Array): void {
    const [flags, flags2] = [part[0]!, part[38]!];
    const fine = (flags2 & 4) !== 0 && this.firmware >= 0x0215;
    // (The old way has twice the strength.)
    const force = (byte: number): number => (fine ? byte / 255 : (flags & 1) !== 0 ? Math.min(1, byte / 127) : 0);
    this.motors = (flags & 2) === 0 ? [0, 0] : [force(part[3]!), force(part[2]!)];
    if ((flags & 4) !== 0) this.effects.right = part.slice(10, 21);
    if ((flags & 8) !== 0) this.effects.left = part.slice(21, 32);
  }

  /** What a hand feels: the strong and the weak motor (0–1). */
  get rumble(): readonly [number, number] {
    return this.motors;
  }
  /** What a finger on a trigger feels when that is pulled so far (0–1): how hard it pushes back (0–1), or how hard and often it shakes there. */
  finger(side: Side, pull: number): { readonly push: number; readonly shakes: number } {
    const e = this.effects[side];
    const view = new DataView(e.buffer, e.byteOffset);
    const zone = Math.min(9, Math.floor(pull * 10));
    const zones = view.getUint16(1, true);
    const force = (((view.getUint32(3, true) >>> (3 * zone)) & 7) + 1) / 8;
    if (e[0] === 0x21 && ((zones >> zone) & 1) === 1) return { push: force, shakes: 0 };
    if (e[0] === 0x26 && ((zones >> zone) & 1) === 1) return { push: force, shakes: e[9]! };
    if (e[0] === 0x25 && zones % (1 << (zone + 1)) !== 0 && zones >> (zone + 1) !== 0) return { push: (e[3]! + 1) / 8, shakes: 0 };
    return { push: 0, shakes: 0 };
  }

  /** The moments between two frames of a page: it reports what is held (some hundred times a second; once is enough here). */
  report(): void {
    if (!this.opened) return;
    const { buttons, sticks, fingers } = this.held;
    const bytes = [0x00, 0x00, 0x00];
    for (const b of buttons) if (BITS[b] !== undefined) bytes[BITS[b][0]]! |= 1 << BITS[b][1];
    const pressed = [12, 15, 13, 14].reduce((bits, b, i) => bits | (buttons.has(b) ? 1 << i : 0), 0);
    bytes[0]! |= HATS[pressed] ?? 8;
    if (this.held.L2 > 0) bytes[1]! |= 0x04;
    if (this.held.R2 > 0) bytes[1]! |= 0x08;
    const stick = sticks.map((v) => Math.round(((v + 1) / 2) * 255));
    const triggers = [this.held.L2, this.held.R2].map((v) => Math.round(v * 255));
    if (!this.full) return this.send(0x01, [...stick, ...bytes, ...triggers]);
    const state = new Uint8Array(63);
    state.set([...stick, ...triggers, 0, ...bytes]);
    [0, 1].forEach((i) => {
      const f = fingers[i];
      const [x, y] = f === undefined ? [0, 0] : [Math.round(f.x * 1919), Math.round(f.y * 1079)];
      state.set([f === undefined ? 0x80 : f.id, x & 0xff, (x >> 8) | ((y & 0x0f) << 4), y >> 4], 32 + 4 * i);
    });
    if (this.bluetooth) this.send(0x31, [0x01, ...state, ...new Uint8Array(13)]);
    else this.send(0x01, [...state]);
  }
  private send(reportId: number, data: readonly number[]): void {
    this.dispatchEvent(Object.assign(new Event('inputreport'), { reportId, data: new DataView(Uint8Array.from(data).buffer) }));
  }

  /** What its browser reads of it. */
  seen(system: 'windows' | 'linux'): Held {
    return system === 'windows' && this.bluetooth && this.frozen !== null ? this.frozen : this.held;
  }
}

/** Some DualSenses at a machine, and what a browser there tells a page of them. */
export function machine(system: 'windows' | 'linux', pads: SoftDualSense[], options: { readonly allowed?: readonly SoftDualSense[] } = {}) {
  /** A browser lists no gamepad to a page before a button of one is pressed. */
  let awake = false;
  const known = new Set(options.allowed ?? []);
  const hid = Object.assign(new EventTarget(), {
    getDevices: (): Promise<HidDevice[]> => Promise.resolve(pads.filter((p) => known.has(p))),
    requestDevice: (): Promise<HidDevice[]> => {
      m.asked += 1;
      if (!userActivation.isActive) return Promise.reject(new DOMException('Must be handling a user gesture to show a permission request.', 'SecurityError'));
      const chosen = m.choice === null ? [] : [m.choice];
      for (const p of chosen) known.add(p);
      return Promise.resolve(chosen);
    },
  }) satisfies Hid;
  const userActivation = { isActive: false };
  const m = {
    navigator: { hid, userActivation },
    /** How often the browser asked the player, and what they choose (null: they close its window). */
    asked: 0,
    choice: null as SoftDualSense | null,
    /** They just clicked, or pressed a key. */
    clicked(yes = true): void {
      userActivation.isActive = yes;
    },
    list(): (Gamepad | null)[] {
      awake ||= pads.some((p) => p.seen(system).buttons.size > 0);
      if (!awake) return [null, null, null, null];
      return pads.map((p, index) => {
        const held = p.seen(system);
        const value = (i: number): number => (i === 6 ? held.L2 : i === 7 ? held.R2 : Number(held.buttons.has(i)));
        const buttons = Array.from({ length: 18 }, (_, i) => ({ pressed: value(i) > 0.1, touched: value(i) > 0, value: value(i) }));
        const id = `${p.productName} (STANDARD GAMEPAD Vendor: 054c Product: ${p.productId.toString(16).padStart(4, '0')})`;
        return { id, index, mapping: 'standard', connected: true, timestamp: 0, axes: [...held.sticks], buttons, vibrationActuator: null } as unknown as Gamepad;
      });
    },
    unplug(p: SoftDualSense): void {
      pads.splice(pads.indexOf(p), 1);
      p.opened = false;
      hid.dispatchEvent(Object.assign(new Event('disconnect'), { device: p }));
    },
    plugIn(p: SoftDualSense): void {
      pads.push(p);
      if (known.has(p)) hid.dispatchEvent(Object.assign(new Event('connect'), { device: p }));
    },
  };
  return m;
}
