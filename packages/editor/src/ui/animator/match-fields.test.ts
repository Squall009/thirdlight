/** What the Inspector of a matching state offers: the clips of each file the set lacks, what each clip is for, and the feet the bones' names tell of. */
import { describe, expect, it } from 'vitest';

import { clipsByUse, feetOf, missingByFile, movesWithoutClip, usedForByName } from './MatchFields';
import type { ClipChoice } from './parts';

const clip = (assetId: string, name: string, source: string | null): ClipChoice => ({ assetId, name, duration: 2, source });
const CLIPS = [clip('hero', 'Idle', null), clip('hero', 'Jump', null), clip('moves', 'Walk', 'Movement'), clip('moves', 'Idle', 'Movement')];

describe('a matching state in the Inspector', () => {
  it('offers the clips of each file that the set lacks, a clip of the same name in another file being another clip', () => {
    const set = [{ assetId: 'moves', clip: 'Idle', duration: 2 }];
    expect(missingByFile(set, CLIPS).map((f) => [f.source, f.clips.map((c) => c.name)])).toEqual([[null, ['Idle', 'Jump']], ['Movement', ['Walk']]]);
    expect(missingByFile(CLIPS.map((c) => ({ assetId: c.assetId, clip: c.name, duration: c.duration })), CLIPS)).toEqual([]);
  });

  it('takes what a clip is for from its name', () => {
    const told = (...names: string[]): unknown[] => names.map((name) => usedForByName(name) ?? null);
    expect(told('Vault', 'Pull up', 'ClimbUp', 'Mantle', 'Hang_Idle', 'Shimmy left', 'Catch', 'Corner left', 'Wall corner left', 'Wall up', 'Climbing', 'Jump up', 'Leap right')).toEqual(['vault', 'climbUp', 'climbUp', 'climbUp', 'hang', 'hang', 'grab', 'corner', 'corner', 'wall', 'wall', 'jumpUp', 'leap']);
    expect(told('CrouchWalk', 'Crawl', 'Pushed hard left 1', 'StaggerBack', 'Falling', 'Airborne')).toEqual(['crouch', 'prone', 'pushed', 'pushed', 'air', 'air']);
    // On foot: a jump in such a clip is found by itself. Words count, not parts of them.
    expect(told('Walk', 'Run and jump', 'Jump far', 'Leap', 'Walk stop', 'Wallet', 'Leftover')).toEqual([null, null, null, null, null, null, null]);
  });

  it('lists the clips by what they are for, and says what somebody who climbs has none for', () => {
    const set = [{ assetId: 'moves', clip: 'Vault', duration: 1, use: 'vault' as const }, { assetId: 'moves', clip: 'Walk', duration: 2 }, { assetId: 'moves', clip: 'Duck', duration: 2, use: 'crouch' as const }, { assetId: 'moves', clip: 'Run', duration: 2 }];
    expect(clipsByUse(set).map((g) => [g.title, g.clips.map(({ clip: c, at }) => `${at} ${c.clip}`)])).toEqual([['On foot', ['1 Walk', '3 Run']], ['Crouched', ['2 Duck']], ['Vault', ['0 Vault']]]);
    expect(movesWithoutClip(set)).toEqual(['Grab an edge', 'Hang, move along', 'Round a corner', 'Climb up', 'Jump up to a hold', 'Leap to the next hold', 'Climb a wall']);
    expect(movesWithoutClip(set.slice(1))).toEqual([]);
  });

  it('finds the feet of a skeleton by its names', () => {
    const chain = (side: string): [string, string][] => [[`thigh_${side}`, 'hips'], [`shin_${side}`, `thigh_${side}`], [`foot_${side}`, `shin_${side}`]];
    const bones = [['root', null], ['hips', 'root'], ...chain('L'), ...chain('R')].map(([name, parent]) => ({ name: name!, parent: parent ?? null, depth: 0 }));
    expect(feetOf(bones)).toEqual(['foot_L', 'foot_R']);
    expect(feetOf(bones.slice(0, 4))).toBeNull();
  });
});
