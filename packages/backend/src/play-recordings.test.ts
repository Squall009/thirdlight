/** A play's recording as a playtest input script: everybody's input at its run steps, and who came and went. */
import { describe, expect, it } from 'vitest';

import { recordingFramesOf, recordingInputScript } from './play-recordings';

const BO = { op: 'join', slot: 2, id: 'local-2', name: 'Bo', local: true };
const walk = (p: string) => ({ move: { v: 1, x: 1, y: 0, p } });

describe('a recording of several players as an input script', () => {
  it('keeps each player\'s input apart, runs of the same input as one frame, and a joining as a frame of its own', () => {
    const frames = [
      { stepIndex: 40, roster: [BO] },
      { stepIndex: 41, actions: walk('held') },
      ...Array.from({ length: 10 }, (_, i) => ({ stepIndex: 42 + i, actions: walk('held'), players: { '2': { actions: walk('held'), pointer: { x: 0.5, y: 0.5, buttons: 0 } } } })),
      { stepIndex: 52, players: { '2': { actions: walk('released') } } },
      { stepIndex: 53, players: { '2': { actions: walk('released') } } },
      { stepIndex: 54, players: { '2': {} }, roster: [{ op: 'leave', slot: 2 }] },
      { stepIndex: 60 },
    ];
    expect(recordingInputScript(frames)).toEqual({
      frames: [
        { stepOffset: 0, roster: [BO] },
        { stepOffset: 1, actions: walk('held') },
        { stepOffset: 2, steps: 10, actions: walk('held'), players: { '2': { actions: walk('held'), pointer: { x: 0.5, y: 0.5 } } } },
        { stepOffset: 12, players: { '2': { actions: walk('released') } } },
        { stepOffset: 13, players: { '2': { actions: walk('released') } } },
        { stepOffset: 14, roster: [{ op: 'leave', slot: 2 }] },
      ],
      steps: 21,
      notReplayed: { ui: 0, commands: 0, dialogue: 0 },
    });
  });

  it('says who was in the game at its first step, when it was recorded with player settings', () => {
    const file = (start: object) => JSON.stringify({ format: 'thirdlight.recording', formatVersion: 1, start, frames: [{ stepIndex: 0 }] });
    const read = recordingFramesOf(file({ system: { browser: 'other', os: 'other' }, players: [BO] }));
    expect(read).toMatchObject({ ok: true, players: [BO] });
    const alone = recordingFramesOf(file({ system: { browser: 'other', os: 'other' } }));
    expect(alone.ok && 'players' in alone).toBe(false);
  });
});
