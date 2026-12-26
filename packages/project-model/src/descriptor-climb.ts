/**
 * The descriptors of what a character may hold: the climb mark's fields (an
 * object's and a voxel material's), the two components, and the player
 * controller's ledge, wall and obstacle fields.
 */
import { CLIMB_MARK_DEFAULTS, LEDGE_LENGTH } from './climb-marks';
import { CONTROLLER_PARKOUR_LIMITS as L, DEFAULT_CONTROLLER_PARKOUR as D, PARKOUR_TAKES } from './controller-parkour';
import { bool, enm, num, obj, str, when } from './descriptor-builders';
import type { ComponentDescriptor, FieldDescriptor } from './descriptor-types';

/** What a mark says, as fields (`of`: what carries it, for the tooltips). */
export const climbMarkFields = (of: string): FieldDescriptor[] => [
  bool('ledges', 'Ledges', `The edges along the top of ${of}, where a side meets it, can be grabbed and hung from.`, { default: CLIMB_MARK_DEFAULTS.ledges }),
  bool('walls', 'Walls', `The sides of ${of} can be climbed.`, { default: CLIMB_MARK_DEFAULTS.walls }),
  bool('vault', 'Vault', `A character jumps over ${of} with its hands on it, where it is low enough, or onto it.`, { default: CLIMB_MARK_DEFAULTS.vault }),
];

export const climbable: ComponentDescriptor = {
  name: 'climbable',
  label: 'Climbable',
  tooltip: 'What a character may do with the colliders of this object and of the objects under it: hang from their edges, climb their sides, jump over them. The player controller says what it takes: marked things (the default), anything that fits, or nothing. With all three off the object is left alone even by a character that takes anything.',
  category: 'Gameplay',
  value: obj('climbable', 'Climbable', 'What of it can be held.', climbMarkFields('the object')),
  add: { kind: 'menu', value: {} },
  presets: [
    { label: 'Ledges and vaulting', value: {} },
    { label: 'Climbing wall', value: { walls: true, vault: false } },
    { label: 'Never', value: { ledges: false, walls: false, vault: false } },
  ],
  handles: [],
  excludes: [{ component: 'controller', reason: 'the character climbs; it is not climbed' }],
  prefab: true,
  rules: ['It marks the colliders of the object and of its children (a child with a Climbable of its own follows its own). An object without a collider needs a Ledge instead.'],
};

export const ledge: ComponentDescriptor = {
  name: 'ledge',
  label: 'Ledge',
  tooltip: 'One edge placed by hand that a character can grab and hang from, for what has no edge of its own to find: a sill carved in a mesh, a pipe, a rope. It lies along the object\'s X and is held from the object\'s front (+Z); it moves with the object.',
  category: 'Gameplay',
  value: obj('ledge', 'Ledge', 'An edge to hang from.', [
    num('length', 'Length', 'How long it is, along the object\'s X and centred on it.', { required: true, min: LEDGE_LENGTH.min, max: LEDGE_LENGTH.max, step: 0.1, unit: 'm', default: LEDGE_LENGTH.default, handle: 'length' }),
  ]),
  add: { kind: 'menu', value: { length: LEDGE_LENGTH.default } },
  create: [{ label: 'Ledge', menu: 'Gameplay' }],
  icon: 'sensor',
  handles: [{ kind: 'length', label: 'Length', bind: { length: 'length' }, space: 'local', follows: 'rotation' }],
  excludes: [{ component: 'controller', reason: 'the character holds a ledge; it is not one' }],
  prefab: true,
};

const GROUP = 'Ledges, walls and obstacles';
const TAKE_LABELS = { off: 'Never', marked: 'What is marked climbable', any: 'Anything that fits' } as const;

/** The player controller's ledge, wall and obstacle fields. */
export const controllerParkourFields: readonly FieldDescriptor[] = [
  enm('ledgeGrab', 'Grab ledges', 'The edges it grabs in the air and hangs from: those of marked objects and voxel materials (and placed ledges), or any edge with a steep side and a top.', PARKOUR_TAKES, { group: GROUP, default: D.ledgeGrab, labels: TAKE_LABELS }),
  enm('wallClimb', 'Climb walls', 'The walls it climbs when it pushes into them: those marked for climbing, or any steep side.', PARKOUR_TAKES, { group: GROUP, default: D.wallClimb, labels: TAKE_LABELS }),
  enm('vault', 'Vault', 'What a jump in front of a low obstacle carries it over (or onto) with its hands: marked obstacles, or any.', PARKOUR_TAKES, { group: GROUP, default: D.vault, labels: TAKE_LABELS }),
  num('ledgeReach', 'Reach', 'How far over the top of its head its hands hold a ledge (below it: negative).', { group: GROUP, when: when('ledgeGrab', 'marked', 'any'), ...L.ledgeReach, step: 0.05, unit: 'm', default: D.ledgeReach }),
  num('ledgeSpeed', 'Speed along a ledge', 'How fast it moves along a ledge it hangs from.', { group: GROUP, when: when('ledgeGrab', 'marked', 'any'), ...L.ledgeSpeed, step: 0.1, unit: 'm/s', default: D.ledgeSpeed }),
  num('climbUpTime', 'Pull-up time', 'How long it takes to climb onto a ledge it hangs from.', { group: GROUP, when: when('ledgeGrab', 'marked', 'any'), ...L.climbUpTime, step: 0.05, unit: 's', default: D.climbUpTime }),
  num('ledgeJump', 'Jump up to a ledge', 'The highest ledge over its feet it jumps up a wall to grab (0: none).', { group: GROUP, when: when('ledgeGrab', 'marked', 'any'), ...L.ledgeJump, step: 0.1, unit: 'm', default: D.ledgeJump }),
  num('ledgeLeap', 'Leap', 'The farthest it leaps from a ledge it hangs from to another one, to its side or above (0: none).', { group: GROUP, when: when('ledgeGrab', 'marked', 'any'), ...L.ledgeLeap, step: 0.1, unit: 'm', default: D.ledgeLeap }),
  num('vaultHeight', 'Vault height', 'The highest obstacle over its feet it jumps over or onto with its hands.', { group: GROUP, when: when('vault', 'marked', 'any'), ...L.vaultHeight, step: 0.05, unit: 'm', default: D.vaultHeight }),
  num('vaultDepth', 'Vault depth', 'The deepest obstacle it passes over; on a deeper one it ends up standing (0: it always ends up on it).', { group: GROUP, when: when('vault', 'marked', 'any'), ...L.vaultDepth, step: 0.05, unit: 'm', default: D.vaultDepth }),
  str('letGoAction', 'Let go action', 'The input action (a button) that lets go of the ledge or wall it holds (absent: none; pulling away from a ledge lets go of it too).', { format: 'identifier', minLength: 1, maxLength: 32, group: GROUP }),
];
