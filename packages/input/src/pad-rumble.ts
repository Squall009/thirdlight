/**
 * How a gamepad shakes.
 *
 * Scripts ask for rumbles that go on for a while and may overlap: they do not
 * add up, the strongest of them is felt ({@link createRumbleMix}). The motors
 * are told of it as seldom as that takes ({@link createMotors}): each effect
 * a browser plays ends the one before, and a gamepad on a slow connection
 * falls behind when it is told too often.
 *
 * No browser API and no clock here: both get the time passed in.
 */

/** How strongly both motors shake (0–1): the strong one slowly and heavily, the weak one fast and finely. */
export interface RumbleLevel {
  readonly strong: number;
  readonly weak: number;
}

/** A gamepad's motors as a browser gives them (`Gamepad.vibrationActuator`). */
export interface PadActuator {
  playEffect(type: 'dual-rumble', effect: { startDelay: number; duration: number; strongMagnitude: number; weakMagnitude: number }): unknown;
  reset?(): unknown;
}

/** The most rumbles kept for one player: of more, the one that is over first is left out. */
const OVERLAPPING_MAX = 16;

/** The rumbles that go on for one player. */
export function createRumbleMix() {
  let going: { readonly strong: number; readonly weak: number; left: number }[] = [];
  return {
    /** Time went by (none does while the game stands still). */
    pass(ms: number): void {
      for (const r of going) r.left -= ms;
      going = going.filter((r) => r.left > 0);
    },
    add(strong: number, weak: number, seconds: number): void {
      const left = seconds * 1000;
      if (left <= 0 || (strong <= 0 && weak <= 0)) return;
      // One that is the strongest at no time is never felt: a script that asks at every step leaves one, not many.
      if (going.some((r) => r.left >= left && r.strong >= strong && r.weak >= weak)) return;
      going = going.filter((r) => r.left > left || r.strong > strong || r.weak > weak);
      going.push({ strong, weak, left });
      if (going.length > OVERLAPPING_MAX) going = going.sort((a, b) => b.left - a.left).slice(0, OVERLAPPING_MAX);
    },
    clear(): void {
      going = [];
    },
    /** What is felt now, and how long something still will be (ms). */
    level(): RumbleLevel & { readonly left: number } {
      let [strong, weak, left] = [0, 0, 0];
      for (const r of going) {
        strong = Math.max(strong, r.strong);
        weak = Math.max(weak, r.weak);
        left = Math.max(left, r.left);
      }
      return { strong, weak, left };
    },
  };
}

/** The longest effect a browser plays (ms); a longer rumble is told again before it ends. */
const EFFECT_MS = 5000;
/** A rumble that goes on past what the motors were told is told again when this much of it is left (ms). */
const RENEW_MS = 50;
/** The motors hear of another strength at most this often (ms). */
const CHANGE_MS = 30;
/** The steps a motor's strength is told in: nobody feels a smaller change. */
const STRENGTHS = 64;

const stepped = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * STRENGTHS) / STRENGTHS;

/** One gamepad's motors. A gamepad that does not answer is no error: the game plays on without it. */
export function createMotors() {
  /** What they were told last and when that ends (null: they stand still). */
  let told: (RumbleLevel & { readonly until: number }) | null = null;
  let toldAt = -Infinity;
  const tell = (act: () => unknown): void => {
    try {
      const answer = act();
      if (answer instanceof Promise) answer.catch(() => undefined);
    } catch {
      /* it is gone, or refuses */
    }
  };
  const halt = (actuator: PadActuator | null): void => {
    if (told === null) return;
    told = null;
    if (actuator === null) return;
    tell(() => (typeof actuator.reset === 'function' ? actuator.reset() : actuator.playEffect('dual-rumble', { startDelay: 0, duration: 1, strongMagnitude: 0, weakMagnitude: 0 })));
  };
  return {
    /** Once per frame: how strongly they shall shake, for how much longer at most (ms). */
    drive(actuator: PadActuator, want: RumbleLevel & { readonly left: number }, now: number): void {
      if (told !== null && told.until <= now) told = null;
      const strong = stepped(want.strong);
      const weak = stepped(want.weak);
      if ((strong === 0 && weak === 0) || want.left <= 0) {
        halt(actuator);
        return;
      }
      if (told !== null && told.strong === strong && told.weak === weak && (told.until - now > RENEW_MS || told.until >= now + want.left)) return;
      if (now - toldAt < CHANGE_MS) return;
      const duration = Math.min(EFFECT_MS, Math.ceil(want.left));
      told = { strong, weak, until: now + duration };
      toldAt = now;
      tell(() => actuator.playEffect('dual-rumble', { startDelay: 0, duration, strongMagnitude: strong, weakMagnitude: weak }));
    },
    /** They stand still at once. */
    halt,
  };
}
