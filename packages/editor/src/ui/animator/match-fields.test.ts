/** What the Inspector of a matching state offers: the clips of each file the set lacks, and the feet the bones' names tell of. */
import { describe, expect, it } from 'vitest';

import { feetOf, missingByFile } from './MatchFields';
import type { ClipChoice } from './parts';

const clip = (assetId: string, name: string, source: string | null): ClipChoice => ({ assetId, name, duration: 2, source });
const CLIPS = [clip('hero', 'Idle', null), clip('hero', 'Jump', null), clip('moves', 'Walk', 'Movement'), clip('moves', 'Idle', 'Movement')];

describe('a matching state in the Inspector', () => {
  it('offers the clips of each file that the set lacks, a clip of the same name in another file being another clip', () => {
    const set = [{ assetId: 'moves', clip: 'Idle', duration: 2 }];
    expect(missingByFile(set, CLIPS).map((f) => [f.source, f.clips.map((c) => c.name)])).toEqual([[null, ['Idle', 'Jump']], ['Movement', ['Walk']]]);
    expect(missingByFile(CLIPS.map((c) => ({ assetId: c.assetId, clip: c.name, duration: c.duration })), CLIPS)).toEqual([]);
  });

  it('finds the feet of a skeleton by its names', () => {
    const chain = (side: string): [string, string][] => [[`thigh_${side}`, 'hips'], [`shin_${side}`, `thigh_${side}`], [`foot_${side}`, `shin_${side}`]];
    const bones = [['root', null], ['hips', 'root'], ...chain('L'), ...chain('R')].map(([name, parent]) => ({ name: name!, parent: parent ?? null, depth: 0 }));
    expect(feetOf(bones)).toEqual(['foot_L', 'foot_R']);
    expect(feetOf(bones.slice(0, 4))).toBeNull();
  });
});
