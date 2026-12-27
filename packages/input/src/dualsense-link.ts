/**
 * One DualSense the page has open: what it reports, and what it is made to do.
 *
 * It is told nothing before {@link DualSenseLink.begin}: over Bluetooth
 * anything told to it makes it report in the way some systems' own gamepad
 * support does not read, so who asks first has to be ready to read it here.
 *
 * What it is told goes out as one report with everything in it, one at a
 * time: while one is on its way the newest state waits, and what lies between
 * is never sent.
 */
import type { PadTriggerEffect } from '@thirdlight/runtime';
import { DUALSENSE_EDGE, sameGamepadModel } from '@thirdlight/shared';

import {
  DUALSENSE_FIRMWARE_REPORT,
  DUALSENSE_TOUCHPAD_ASPECT,
  dualSenseControls,
  dualSenseFingers,
  dualSenseReport,
  hasFineRumble,
  isDualSenseBluetooth,
  triggerBytes,
  type DualSenseControls,
  type DualSenseLine,
  type DualSenseOutput,
  type DualSenseReport,
} from './dualsense';
import type { PadActuator } from './pad-rumble';
import { createTouchpad, type PadTouch } from './touchpad';

/** A device as a browser hands it out (WebHID; the DOM typings have none of it). */
export interface HidDevice extends EventTarget {
  readonly opened: boolean;
  readonly vendorId: number;
  readonly productId: number;
  readonly productName?: string;
  readonly collections?: readonly { readonly inputReports?: readonly { readonly reportId?: number }[] }[];
  open(): Promise<void>;
  close(): Promise<void>;
  sendReport(id: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
  /** (The answer starts with the report's id.) */
  receiveFeatureReport(id: number): Promise<DataView>;
}

export interface DualSenseLink {
  readonly device: HidDevice;
  /** Its controls by its newest report (null: none came yet). */
  controls(): DualSenseControls | null;
  /** What the fingers on its touchpad did since the last call. */
  touch(now: number): PadTouch | null;
  readonly motors: PadActuator;
  /** What its triggers do from now on (null: they move freely). */
  triggers(left: PadTriggerEffect | null, right: PadTriggerEffect | null): void;
  /** It may be told things from now on. */
  begin(): Promise<void>;
  /** All it was told ends at once. */
  rest(): void;
  /** Nobody reads it or tells it anything any more. */
  end(): void;
}

const STILL = Object.freeze({ strong: 0, weak: 0 });
/** A DualSense on Bluetooth that was just asked for its full reports misses what it is told right after (ms). */
const SWITCH_MS = 10;

/** Whether a trigger does the same (it tells fewer strengths and places apart than a script does). */
const sameEffect = (a: PadTriggerEffect | null | undefined, b: PadTriggerEffect | null): boolean => (a ?? null) === b || triggerBytes(a ?? null).join() === triggerBytes(b).join();
const atRest = (o: DualSenseOutput): boolean => o.rumble.strong === 0 && o.rumble.weak === 0 && (o.left ?? null) === null && (o.right ?? null) === null;

/** An open device as a DualSense; `now`: the clock its reports are timed with. */
export function dualSenseLink(device: HidDevice, now: () => number): DualSenseLink {
  const bluetooth = isDualSenseBluetooth((device.collections ?? []).flatMap((c) => (c.inputReports ?? []).flatMap((r) => r.reportId ?? [])));
  const touchpad = createTouchpad(DUALSENSE_TOUCHPAD_ASPECT);
  let line: DualSenseLine = { bluetooth, fineRumble: sameGamepadModel(device, DUALSENSE_EDGE) };
  let newest: DualSenseReport | null = null;
  let controls: DualSenseControls | null = null;
  let want: DualSenseOutput = { rumble: STILL, left: undefined, right: undefined };
  /** What it was told last is not what it shall do any more. */
  let changed = false;
  let begun = false;
  let sending = false;
  let sent = 0;
  let rumbleEnds: ReturnType<typeof setTimeout> | undefined;

  const tell = (): Promise<void> => {
    const report = dualSenseReport(want, line, sent);
    sent += 1;
    changed = false;
    // (One that is gone says so itself, with its `disconnect`.)
    return device.sendReport(report.id, report.data).catch(() => undefined);
  };
  const flush = async (): Promise<void> => {
    if (!begun || sending) return;
    sending = true;
    while (changed) await tell();
    sending = false;
  };
  const shall = (next: Partial<DualSenseOutput>): void => {
    want = { ...want, ...next };
    changed = true;
    void flush();
  };
  const shake = (rumble: DualSenseOutput['rumble']): void => {
    clearTimeout(rumbleEnds);
    shall({ rumble });
  };

  const onReport = (event: Event): void => {
    const { reportId, data } = event as Event & { readonly reportId: number; readonly data: DataView };
    newest = { id: reportId, data };
    const fingers = dualSenseFingers(bluetooth, newest);
    if (fingers !== null) touchpad.report(fingers, now());
  };
  device.addEventListener('inputreport', onReport);

  return {
    device,
    controls() {
      if (newest !== null) controls = dualSenseControls(bluetooth, newest) ?? controls;
      newest = null;
      return controls;
    },
    touch: touchpad.take,
    motors: {
      playEffect(_type, effect) {
        shake({ strong: effect.strongMagnitude, weak: effect.weakMagnitude });
        // It would shake on until told otherwise, also when the game that asked for it is gone.
        rumbleEnds = setTimeout(() => shake(STILL), effect.duration);
      },
      reset: () => shake(STILL),
    },
    triggers(left, right) {
      if (!sameEffect(want.left, left) || !sameEffect(want.right, right)) shall({ left, right });
    },
    async begin() {
      if (!line.fineRumble) line = { bluetooth, fineRumble: await device.receiveFeatureReport(DUALSENSE_FIRMWARE_REPORT).then(hasFineRumble, () => false) };
      if (bluetooth) {
        // Anything it is told asks it for its full reports.
        await tell();
        await new Promise((resolve) => setTimeout(resolve, SWITCH_MS));
        changed = true;
      }
      begun = true;
      await flush();
    },
    rest() {
      clearTimeout(rumbleEnds);
      const told = !atRest(want) || changed;
      want = { rumble: STILL, left: want.left === undefined ? undefined : null, right: want.right === undefined ? undefined : null };
      // At once, whatever is still on its way: the page may be gone in a moment.
      if (begun && told) void tell();
    },
    end() {
      clearTimeout(rumbleEnds);
      device.removeEventListener('inputreport', onReport);
    },
  };
}
