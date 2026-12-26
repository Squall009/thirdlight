/** The recorded clips: which recording each is from, which part of it, and what the matching uses it for. */
import type { MatchUse } from '@thirdlight/project-model';

import type { Source } from './captures.mts';

export interface Take {
  readonly name: string;
  readonly source: Source;
  readonly file: string;
  /** The part that is used (seconds; absent: all of it; a push: from it until they stand again). */
  readonly from?: number;
  readonly to?: number;
  readonly use?: MatchUse;
  /** With left and right changed. */
  readonly mirror?: true;
}

const walks = (names: Readonly<Record<string, string>>): Take[] => Object.entries(names).map(([name, file]) => ({ name, source: 'walks', file }));
/** Jumps from `file`: a name, and when they leave the ground and land. */
const jumps = (file: string, of: Readonly<Record<string, readonly [number, number]>>): Take[] => Object.entries(of).map(([name, [up, down]]) => ({ name, source: 'jumps', file, from: up - 1.3, to: down + 1.2 }));

/** Whose pushes these are: somebody who is easily moved, and steps well. */
const PUSHED = 'S14_NI';
const SIDES = { '0': 'left', '45': 'ahead left', '90': 'ahead', '135': 'ahead right', '180': 'right' } as const;
/** How hard (H, M, L), which side it sends them to, and which of the two tries: those that left them where they stood are out, but for a few they sway in. */
const TRIES = ['H0_1', 'H0_2', 'M0_1', 'M0_2', 'H45_1', 'H45_2', 'M45_1', 'M45_2', 'H90_1', 'H90_2', 'M90_1', 'M90_2', 'L90_1', 'L90_2', 'H135_1', 'H135_2', 'M135_1', 'M135_2', 'L135_1', 'H180_1', 'H180_2', 'M180_1', 'L180_1'];
const HARD: Readonly<Record<string, string>> = { H: 'hard', M: 'firm', L: 'light' };

/** Recorded once, off one foot: with their mirror images the character jumps off either. */
const BOTH_FEET = ['Leap', 'Run and jump', 'Hurdle low', 'Hurdle long', 'Hurdle high', 'Pushed back'];

const RECORDED: readonly Take[] = [
  ...walks({
    Stand: 'A1_Stand',
    'Walk start': 'B1_StandToWalk',
    'Walk stop': 'B2_WalkToStand',
    Walk: 'B3_Walk',
    'Walk left 90': 'B9_WalkTurnLeft90',
    'Walk left 45': 'B10_WalkTurnLeft45',
    'Walk left 135': 'B11_WalkTurnLeft135',
    'Walk right 90': 'B12_WalkTurnRight90',
    'Walk right 135': 'B13_WalkTurnRight135',
    'Walk right 45': 'B14_WalkTurnRight45',
    'Walk about': 'B15_WalkTurnAround',
    'Walk change': 'B16_WalkTurnChange',
    'Run start': 'C1_StandToRun',
    'Run stop': 'C2_RunToStand',
    Run: 'C3_Run',
    'Run to walk': 'C4_RunToWalk',
    'Walk to run': 'C5_WalkToRun',
    'Run left 90': 'C11_RunTurnLeft90',
    'Run left 45': 'C12_RunTurnLeft45',
    'Run left 135': 'C13_RunTurnLeft135',
    'Run right 90': 'C14_RunTurnRight90',
    'Run right 45': 'C15_RunTurnRight45',
    'Run right 135': 'C16_RunTurnRight135',
    'Run about': 'C16_RunTurnAround',
    'Run change': 'C17_RunChangeDirection',
    'Side left': 'B22_SideStepLeft',
    'Side right': 'B23_SideStepRight',
    'Quick side left': 'C24_QuickSidestepLeft',
    'Quick side right': 'C25_QuickSidestepRight',
    'Back start': 'B4_StandToWalkBackwards',
    'Back stop': 'B6_WalkBackwardsToStand',
    Leap: 'B18_WalkToLeapToWalk',
    'Run and jump': 'C19_RunToJumpToWalk',
  }),
  ...jumps('jumps', { 'Jump low': [1.58, 2], 'Jump high': [4.8, 5.35], 'Jump far': [13.57, 14.1], 'Hurdle low': [38.15, 38.57], 'Hurdle long': [52.67, 53.07], 'Hurdle high': [65.95, 66.45] }),
  ...jumps('jump_extra', { 'Jump on the spot': [1.45, 2], 'Jump ahead': [9.25, 9.75] }),
  ...TRIES.map((p): Take => {
    const [, how, side, nr] = /^([HML])(\d+)_(\d)$/.exec(p)!;
    return { name: `Pushed ${HARD[how!]!} ${SIDES[side as keyof typeof SIDES]} ${nr}`, source: 'pushes', file: `${PUSHED}/P${p}/P${p}`, use: 'pushed' };
  }),
  // Nobody in the recordings was pushed from the front: who comes to rest from running backwards does the same.
  { name: 'Pushed back', source: 'walks', file: 'C8_RunBackwardsToStand', from: 1.1, use: 'pushed' },
];

const ALL: readonly Take[] = [...RECORDED, ...RECORDED.filter(({ name }) => BOTH_FEET.includes(name)).map((t): Take => ({ ...t, name: `${t.name} mirrored`, mirror: true }))];
/** What somebody does by themselves, and what they do when they are pushed: a file for each, since a game without people to run into needs only the first. */
export const MOVEMENT: readonly Take[] = ALL.filter(({ use }) => use !== 'pushed');
export const PUSHES: readonly Take[] = ALL.filter(({ use }) => use === 'pushed');

/** Where each source shows its actor standing still, and how knees and elbows bend. */
export const CALM: Readonly<Record<Source, { readonly file: string; readonly at: number; readonly bends: readonly string[] }>> = {
  walks: { file: 'A1_Stand', at: 1, bends: ['B3_Walk', 'C3_Run', 'C1_StandToRun', 'B1_StandToWalk'] },
  jumps: { file: 'jumps', at: 0.3, bends: ['jumps'] },
  pushes: { file: `${PUSHED}/PH90_1/PH90_1`, at: 0.5, bends: ['H0_1', 'H45_2', 'H90_1', 'H90_2', 'H180_1'].map((p) => `${PUSHED}/P${p}/P${p}`) },
};
