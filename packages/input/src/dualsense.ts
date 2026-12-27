/**
 * What a DualSense's reports mean, and how it is told to shake and what its
 * triggers do.
 *
 * Over a cable it reports everything at once. Over Bluetooth it starts with
 * the few controls every gamepad has, until something asks it for more; from
 * then on, until it is turned off, it sends the full report, which some
 * systems' own gamepad support does not read.
 *
 * The layout follows what two open drivers for it agree on (SDL's and the
 * Linux kernel's), the triggers' effects a public description of them
 * (https://gist.github.com/Nielk1/6d54cc2c00d2201ccb8c2720ad7538db).
 *
 * Pure: bytes in, bytes out.
 */
import type { PadTriggerEffect } from '@thirdlight/runtime';
import { crc32Update } from '@thirdlight/shared';

import type { RumbleLevel } from './pad-rumble';
import type { Finger } from './touchpad';

/** A DualSense's controls in the order of the standard gamepad (17: the touchpad pressed). */
export interface DualSenseControls {
  readonly buttons: readonly boolean[];
  /** How far each is pressed (0–1). */
  readonly values: readonly number[];
  /** Left x, y, right x, y (−1 to 1, y down). */
  readonly axes: readonly number[];
}

/** One report of a DualSense: its id and what follows it. */
export interface DualSenseReport {
  readonly id: number;
  readonly data: DataView;
}

const REPORT = {
  /** Over a cable everything, over Bluetooth the few controls at first. */
  input: 0x01,
  inputBluetooth: 0x31,
  output: 0x02,
  outputBluetooth: 0x31,
  /** Tells the firmware's version; over Bluetooth it also asks for the full reports. */
  firmware: 0x20,
} as const;
export const DUALSENSE_FIRMWARE_REPORT = REPORT.firmware;

/** The touchpad's resolution. */
const TOUCH_WIDTH = 1920;
const TOUCH_HEIGHT = 1080;
/** Its height as a share of its width. */
export const DUALSENSE_TOUCHPAD_ASPECT = TOUCH_HEIGHT / TOUCH_WIDTH;

/** Where a full report has its parts (bytes after the report's id; over Bluetooth one more stands before them). */
const FULL = { sticks: 0, triggers: 4, buttons: 7, touches: 32, length: 40 } as const;
const FINGER_BYTES = 4;
/** The same of the first reports over Bluetooth. */
const SIMPLE = { sticks: 0, buttons: 4, triggers: 7, length: 9 } as const;

/** Each standard button's byte among the button bytes and its bit; the D-pad (12–15) is the low half of the first byte. */
const BUTTON_BITS: readonly (readonly [byte: number, bit: number] | null)[] = [
  [0, 0x20], // cross
  [0, 0x40], // circle
  [0, 0x10], // square
  [0, 0x80], // triangle
  [1, 0x01], // L1
  [1, 0x02], // R1
  [1, 0x04], // L2
  [1, 0x08], // R2
  [1, 0x10], // create
  [1, 0x20], // options
  [1, 0x40], // L3
  [1, 0x80], // R3
  null,
  null,
  null,
  null,
  [2, 0x01], // PS
  [2, 0x02], // the touchpad
];
const LEFT_TRIGGER = 6;
const RIGHT_TRIGGER = 7;
/** The D-pad's directions by its value (0 up, then clockwise in eighths; 8 and up: at rest), as up, down, left, right. */
const HAT: readonly (readonly [boolean, boolean, boolean, boolean])[] = [
  [true, false, false, false],
  [true, false, false, true],
  [false, false, false, true],
  [false, true, false, true],
  [false, true, false, false],
  [false, true, true, false],
  [false, false, true, false],
  [true, false, true, false],
];
const HAT_AT = 12;

/** A stick's byte (128: at rest) as −1 to 1, which both ends reach. */
const stick = (byte: number): number => Math.max(-1, Math.min(1, (byte - 127.5) / 127.5));

/** Where a report has the controls, and how far into it they start (null: it does not tell of them). */
function layoutOf(bluetooth: boolean, { id, data }: DualSenseReport): { readonly at: typeof FULL | typeof SIMPLE; readonly offset: number } | null {
  if (bluetooth && id === REPORT.input) return data.byteLength < SIMPLE.length ? null : { at: SIMPLE, offset: 0 };
  const offset = bluetooth ? 1 : 0;
  return id !== (bluetooth ? REPORT.inputBluetooth : REPORT.input) || data.byteLength < FULL.length + offset ? null : { at: FULL, offset };
}

/** The controls a report tells of (null: none). */
export function dualSenseControls(bluetooth: boolean, report: DualSenseReport): DualSenseControls | null {
  const layout = layoutOf(bluetooth, report);
  if (layout === null) return null;
  const { at, offset } = layout;
  const byte = (i: number): number => report.data.getUint8(offset + i);
  const hat = HAT[byte(at.buttons) & 0x0f];
  const buttons = BUTTON_BITS.map((bit, i) => (bit !== null ? (byte(at.buttons + bit[0]) & bit[1]) !== 0 : (hat?.[i - HAT_AT] ?? false)));
  const values = buttons.map(Number);
  // (A trigger that says it is pressed and tells of no pull is pulled all the way.)
  for (const [button, i] of [[LEFT_TRIGGER, 0], [RIGHT_TRIGGER, 1]] as const) values[button] = byte(at.triggers + i) / 255 || Number(buttons[button]);
  return { buttons, values, axes: [0, 1, 2, 3].map((i) => stick(byte(at.sticks + i))) };
}

const NO_FINGERS: readonly Finger[] = Object.freeze([]);

/** The fingers on the touchpad (null: this report does not tell of them). */
export function dualSenseFingers(bluetooth: boolean, report: DualSenseReport): readonly Finger[] | null {
  const layout = layoutOf(bluetooth, report);
  if (layout === null || layout.at !== FULL) return null;
  let fingers = NO_FINGERS;
  for (let at = layout.offset + FULL.touches; at < layout.offset + FULL.length; at += FINGER_BYTES) {
    const b = report.data;
    // The top bit is set while there is none, the others number the touch; then twelve bits each for x and y.
    const contact = b.getUint8(at);
    if ((contact & 0x80) !== 0) continue;
    const middle = b.getUint8(at + 2);
    const x = b.getUint8(at + 1) | ((middle & 0x0f) << 8);
    const y = (middle >> 4) | (b.getUint8(at + 3) << 4);
    fingers = [...fingers, { id: contact, x: Math.min(1, x / (TOUCH_WIDTH - 1)), y: Math.min(1, y / (TOUCH_HEIGHT - 1)) }];
  }
  return fingers;
}

/** Whether a device that has these reports is connected over Bluetooth. */
export const isDualSenseBluetooth = (inputReports: readonly number[]): boolean => inputReports.includes(REPORT.inputBluetooth);

/** What a DualSense is made to do. */
export interface DualSenseOutput {
  readonly rumble: RumbleLevel;
  /** What each trigger does under a finger (null: it moves freely; undefined: it stays as it is, whoever set it). */
  readonly left: PadTriggerEffect | null | undefined;
  readonly right: PadTriggerEffect | null | undefined;
}

/** How a DualSense is told, by its connection and its firmware. */
export interface DualSenseLine {
  readonly bluetooth: boolean;
  /** It shakes in the newer, finer way. */
  readonly fineRumble: boolean;
}

/** The firmware from which on a DualSense shakes in the finer way (an Edge always does). */
const FINE_RUMBLE_FIRMWARE = 0x0224;
/** Whether the answer to {@link DUALSENSE_FIRMWARE_REPORT} (its id first) is of such a firmware. */
export const hasFineRumble = (answer: DataView): boolean => answer.byteLength >= 46 && answer.getUint16(44, true) >= FINE_RUMBLE_FIRMWARE;

/** Where the part both connections share has what is told, and which of it is told (a report leaves alone what its flags do not name). */
const OUT = { flags: 0, weak: 2, strong: 3, right: 10, left: 21, flags2: 38, length: 47 } as const;
const FLAG = { oldRumble: 0x01, noAudioHaptics: 0x02, rightTrigger: 0x04, leftTrigger: 0x08 } as const;
const FLAG2_FINE_RUMBLE = 0x04;
/** A Bluetooth report: its sequence number, a tag, the shared part, and a checksum over all of it with the packet's header before it. */
const BLUETOOTH = { length: 77, tag: 0x10, at: 2, header: 0xa2 } as const;

const TRIGGER_BYTES = 11;
/** The places along a trigger's way its effects tell apart, and the steps of their strength. */
const ZONES = 10;
const STRENGTHS = 8;
const MODE = { free: 0x05, resistance: 0x21, click: 0x25, vibration: 0x26 } as const;
/** The first place a click may start at and the last it may give way at. */
const CLICK_FROM = 2;
const CLICK_TO = 8;

const zoneOf = (place: number): number => Math.min(ZONES - 1, Math.floor(place * ZONES + 1e-6));

/** One trigger's effect as its bytes. */
export function triggerBytes(effect: PadTriggerEffect | null): Uint8Array {
  const out = new Uint8Array(TRIGGER_BYTES);
  const strength = effect === null ? 0 : Math.min(STRENGTHS, Math.ceil(effect.strength * STRENGTHS - 1e-6));
  if (effect === null || strength <= 0 || (effect.kind === 'vibration' && effect.frequency < 1)) {
    out[0] = MODE.free;
    return out;
  }
  const view = new DataView(out.buffer);
  if (effect.kind === 'click') {
    const from = Math.min(CLICK_TO - 1, Math.max(CLICK_FROM, zoneOf(effect.from)));
    const to = Math.min(CLICK_TO, Math.max(from + 1, zoneOf(effect.to)));
    out[0] = MODE.click;
    view.setUint16(1, (1 << from) | (1 << to), true);
    out[3] = strength - 1;
    return out;
  }
  // From a zone on every one is as strong: a bit for each, then three bits of strength each.
  let zones = 0;
  let strengths = 0;
  for (let zone = zoneOf(effect.from); zone < ZONES; zone += 1) {
    zones |= 1 << zone;
    strengths |= (strength - 1) << (3 * zone);
  }
  out[0] = effect.kind === 'resistance' ? MODE.resistance : MODE.vibration;
  view.setUint16(1, zones, true);
  view.setUint32(3, strengths >>> 0, true);
  if (effect.kind === 'vibration') out[9] = Math.round(effect.frequency);
  return out;
}

const motor = (strength: number, fine: boolean): number => {
  const v = Math.round(Math.min(1, Math.max(0, strength)) * 255);
  // The old way shakes about twice as hard.
  return fine ? v : v >> 1;
};

/** The report that has a DualSense do this, and nothing else changed of it (its lights stay as they are). `count`: how many were sent before it. */
export function dualSenseReport(want: DualSenseOutput, line: DualSenseLine, count: number): { readonly id: number; readonly data: Uint8Array<ArrayBuffer> } {
  const data = new Uint8Array(line.bluetooth ? BLUETOOTH.length : OUT.length);
  const part = data.subarray(line.bluetooth ? BLUETOOTH.at : 0);
  let flags = 0;
  // (Without the rumble's flags its motors stand still and are the sound's again.)
  if (want.rumble.strong > 0 || want.rumble.weak > 0) {
    flags |= FLAG.noAudioHaptics | (line.fineRumble ? 0 : FLAG.oldRumble);
    part[OUT.flags2] = line.fineRumble ? FLAG2_FINE_RUMBLE : 0;
    part[OUT.strong] = motor(want.rumble.strong, line.fineRumble);
    part[OUT.weak] = motor(want.rumble.weak, line.fineRumble);
  }
  if (want.right !== undefined) {
    flags |= FLAG.rightTrigger;
    part.set(triggerBytes(want.right), OUT.right);
  }
  if (want.left !== undefined) {
    flags |= FLAG.leftTrigger;
    part.set(triggerBytes(want.left), OUT.left);
  }
  part[OUT.flags] = flags;
  if (!line.bluetooth) return { id: REPORT.output, data };
  data[0] = (count & 0x0f) << 4;
  data[1] = BLUETOOTH.tag;
  const sum = crc32Update(crc32Update(0xffffffff, Uint8Array.of(BLUETOOTH.header, REPORT.outputBluetooth)), data, 0, BLUETOOTH.length - 4);
  new DataView(data.buffer).setUint32(BLUETOOTH.length - 4, ~sum >>> 0, true);
  return { id: REPORT.outputBluetooth, data };
}
