/**
 * The input exercise's frames as the simulation takes them. A
 * frame's virtual gamepad needs the project's input bindings, which only the
 * page has, so it is read here, step by step in step order, before the frames
 * go to the simulation (the page's or the worker's): each step of a frame
 * with a pad becomes its own frame carrying the actions the pad drives (apart
 * from the frame's own, which win by name: a pad keyboard holds the pad's out)
 * and the menu edges it gives. The pad
 * starts at rest and is at rest in every step whose frame has none (gaps
 * stay neutral). Each pad step carries the button that went down
 * (`anyPressed`), the fingers on the touchpad and whether the pad was in use (the last-used device); a
 * frame's typed text rides on its first step. Every player has a pad of their
 * own, and each drives the menus. Frames without a pad pass through unchanged.
 */
import { continueFrame, type RelayPlayerFrame, type RelayTestFrame, type RelayUiEdgeName } from '@thirdlight/game-host';
import { createVirtualPad, type InputConfigLike, type VirtualPadInput } from '@thirdlight/input';
import type { ActionFrame, PlayerInput, RosterEntry } from '@thirdlight/runtime';

/** One player's part of a frame as the bridge brings it. */
interface IncomingPlayerFrame {
  readonly actions?: ActionFrame['actions'];
  readonly pointer?: ActionFrame['pointer'];
  readonly gamepad?: VirtualPadInput;
}

/** One frame as the bridge brings it (the relay parser upstream validated it). */
export interface IncomingRelayFrame extends IncomingPlayerFrame {
  readonly stepOffset: number;
  readonly steps?: number;
  readonly ui?: readonly string[];
  readonly text?: string;
  readonly players?: Readonly<Record<string, IncomingPlayerFrame>>;
  readonly roster?: readonly RosterEntry[];
}

const inputOf = (f: IncomingPlayerFrame): PlayerInput => ({ ...(f.actions !== undefined ? { actions: f.actions } : {}), ...(f.pointer !== undefined ? { pointer: f.pointer } : {}) });

const hasPad = (f: IncomingRelayFrame): boolean => f.gamepad !== undefined || Object.values(f.players ?? {}).some((p) => p.gamepad !== undefined);

const plain = (f: IncomingRelayFrame): RelayTestFrame => ({
  stepOffset: f.stepOffset,
  ...(f.steps !== undefined && f.steps !== 1 ? { steps: f.steps } : {}),
  ...inputOf(f),
  ...(f.ui !== undefined && f.ui.length > 0 ? { ui: f.ui as readonly RelayUiEdgeName[] } : {}),
  ...(f.text !== undefined ? { text: f.text } : {}),
  ...(f.players !== undefined ? { players: Object.fromEntries(Object.entries(f.players).map(([slot, p]) => [slot, inputOf(p)])) } : {}),
  ...(f.roster !== undefined ? { roster: f.roster } : {}),
});

/** The frame's own pad (the others' are under their slot). */
const OWN = '';

export function resolveRelayFrames(frames: readonly IncomingRelayFrame[], config: InputConfigLike, stepHz: number): RelayTestFrame[] {
  if (!frames.some(hasPad)) return frames.map(plain);
  const pads = new Map<string, ReturnType<typeof createVirtualPad>>();
  for (const key of [OWN, ...frames.flatMap((f) => Object.keys(f.players ?? {}))]) if (!pads.has(key)) pads.set(key, createVirtualPad(config, 1000 / stepHz));
  const atRest = (steps: number): void => {
    for (let k = 0; k < steps; k += 1) for (const pad of pads.values()) pad.step(null);
  };
  const out: RelayTestFrame[] = [];
  let step = 0;
  for (const f of frames) {
    atRest(f.stepOffset - step); // a gap: the pads at rest
    step = f.stepOffset;
    const steps = f.steps ?? 1;
    if (!hasPad(f)) {
      out.push(plain(f));
      atRest(steps);
      step += steps;
      continue;
    }
    const first: ActionFrame = { stepIndex: 0, ...inputOf(f), ...(f.players !== undefined ? { players: Object.fromEntries(Object.entries(f.players).map(([slot, p]) => [slot, inputOf(p)])) } : {}) };
    const rest = continueFrame(first);
    for (let k = 0; k < steps; k += 1, step += 1) {
      const own = k === 0 ? first : rest;
      const ui: RelayUiEdgeName[] = k === 0 ? [...((f.ui ?? []) as readonly RelayUiEdgeName[])] : [];
      /** One player's step: their own input and what their pad adds. */
      const played = (key: string, input: PlayerInput, gamepad: VirtualPadInput | undefined): RelayPlayerFrame => {
        const r = pads.get(key)!.step(gamepad ?? null);
        ui.push(...r.ui);
        return {
          ...(input.actions !== undefined && Object.keys(input.actions).length > 0 ? { actions: input.actions } : {}),
          ...(Object.keys(r.actions).length > 0 ? { padActions: r.actions } : {}),
          ...(input.pointer !== undefined ? { pointer: input.pointer } : {}),
          ...(r.press !== null ? { press: r.press } : {}),
          ...(r.touch !== undefined ? { touch: r.touch } : {}),
          ...(r.used ? { pad: true } : {}),
        };
      };
      const mine = played(OWN, own, f.gamepad);
      const players = [...pads.keys()].filter((key) => key !== OWN).map((slot) => [slot, played(slot, own.players?.[slot] ?? {}, f.players?.[slot]?.gamepad)] as const);
      out.push({
        stepOffset: step,
        ...mine,
        ...(ui.length > 0 ? { ui } : {}),
        ...(k === 0 && f.text !== undefined ? { text: f.text } : {}),
        ...(f.players !== undefined ? { players: Object.fromEntries(players.filter(([slot]) => f.players![slot] !== undefined)) } : {}),
        ...(k === 0 && f.roster !== undefined ? { roster: f.roster } : {}),
      });
    }
  }
  return out;
}
