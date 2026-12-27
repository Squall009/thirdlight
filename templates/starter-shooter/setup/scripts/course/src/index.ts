/**
 * The course: says what to do at each place, opens the way on when all of a
 * group are down (targets, training guns, guards), takes the time and counts
 * the hits. Who has been there before skips to the next part.
 *
 * A place is a trigger in the scene whose signal is one of the names below.
 * To add one, put a trigger there and give it a line here.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, timeOf } from '@lib/combat';

export const properties = {
  player: property.entityRef(null, { tooltip: 'Who goes through it.' }),
  last: property.string('guards', { tooltip: 'The group that must be down before the finish counts.' }),
  to_lane: property.entityRef(null, { group: 'Skip', label: 'To part 2', tooltip: 'The start the player is put to.' }),
  to_boards: property.entityRef(null, { group: 'Skip', label: 'To part 4' }),
  to_depot: property.entityRef(null, { group: 'Skip', label: 'To part 6' }),
  gate_sound: property.assetRef('gate', { group: 'Sounds' }),
  done_sound: property.assetRef('done', { group: 'Sounds' }),
};

type Key = (action: string) => string;
/** What the screen says at each place, by the signal of its trigger. */
const PLACES: Readonly<Record<string, readonly [title: string, text: (key: Key) => string]>> = {
  start: ['1  The range', (key) => `Hold ${key('aim')} to aim, ${key('fire')} to fire. Knock all five targets over.`],
  'range-down': ['2  Low and lower', () => 'The gate is open: to your right.'],
  'at-low': ['2  Low and lower', (key) => `${key('crouch')} to crouch. What has an orange edge hides you while you are crouched.`],
  'at-crawl': ['2  Low and lower', (key) => `${key('prone')} to lie down and crawl through.`],
  'at-doorway': ['3  The doorway', (key) => `Two guns watch this room. Stay behind the frame and hold ${key('aim')}: you lean out, and back when you let go. ${key('lean')} lean by hand.`],
  'at-boards': ['4  Hand to hand', (key) => `${key('strike')} strikes with what you hold; ${key('weapon3')} is the knife. Break through the boards.`],
  'at-yard': ['5  The yard', (key) => `Put everything down. Crouched behind cover, ${key('aim')} brings you up to fire.`],
  'yard-down': ['6  The depot', () => 'The gate at the far end is open. Guards walk their rounds behind it: they see you, hear you run and shoot, and tell each other.'],
  'at-depot': ['6  The depot', (key) => `Put the guards down, then reach the marked square. ${key('crouch')}: crouched you are hardly heard, and one that knows of nothing goes down with a single ${key('strike')} from behind.`],
};

/** The parts one can skip to: the group that is left behind, and the start one comes to. */
const PARTS: readonly (readonly [group: string, start: string, place: string])[] = [['range', 'to_lane', 'at-low'], ['sentries', 'to_boards', 'at-boards'], ['yard', 'to_depot', 'yard-down']];
/** The groups whose fall opens a gate. */
const GATES = ['range', 'yard'];

/** Those of a group: everyone there is, and who of them is down. */
interface Those { readonly there: Set<string>; readonly down: Set<string> }
interface State {
  groups: Map<string, Those>;
  /** How many of the parts lie behind. */
  part: number;
  begun: boolean;
  place: string;
  /** When the first round was fired and when the finish was reached; −1: not yet. */
  began: number;
  ended: number;
  fired: number;
  hits: number;
}

export default {
  instantiate: (): State => ({ groups: new Map(), part: 0, begun: false, place: 'start', began: -1, ended: -1, fired: 0, hits: 0 }),

  step(s: State, ctx: BehaviorContext): void {
    const { last, gate_sound } = ctx.properties as Record<string, string>;
    const now = timeOf(ctx);
    // A course begun again finds the last result still on the screen.
    if (!s.begun) {
      s.begun = true;
      ctx.ui.hide('result');
      ctx.ui.set('course.note', '');
    }
    const group = (name: string): Those => {
      if (!s.groups.has(name)) s.groups.set(name, { there: new Set(), down: new Set() });
      return s.groups.get(name);
    };
    for (const m of ctx.messages.received(TELL.there)) {
      group(String(m.value)).there.add(m.from);
      group(String(m.value)).down.delete(m.from);
    }
    for (const m of ctx.messages.received(TELL.down)) {
      const g = group(String(m.value));
      g.down.add(m.from);
      if (g.down.size === g.there.size) falls(s, ctx, String(m.value));
    }
    if (s.ended >= 0) {
      if (ctx.input.pressed('again')) ctx.scenes.reload('scene-main');
      return;
    }
    const shots = ctx.messages.received(TELL.fired).length;
    if (shots > 0 && s.began < 0) s.began = now;
    s.fired += shots;
    for (const m of ctx.messages.received(TELL.counted)) s.hits += Number(m.value);
    for (const signal of Object.keys(PLACES)) if (ctx.signals.on(signal)) s.place = signal;
    if (ctx.input.pressed('skip')) skip(s, ctx);
    const guards = group(last);
    // In the first steps of a course nobody has said yet what there is to put down.
    if (ctx.signals.on('at-finish') && guards.there.size > 0 && guards.down.size === guards.there.size) return finish(s, ctx, now);

    const [title, text] = PLACES[s.place];
    ctx.ui.set('course.title', title);
    ctx.ui.set('course.text', text((action) => `[b]${ctx.input.glyphLabel(action)}[/b]`));
    ctx.ui.set('course.time', clock(s.began < 0 ? 0 : now - s.began));
    ctx.ui.set('course.skip', s.part < PARTS.length ? `${ctx.input.glyphLabel('skip')}: skip to the next part` : '');
    const here = COUNTED[s.place] === undefined ? null : group(COUNTED[s.place]);
    const left = here === null ? 0 : here.there.size - here.down.size;
    ctx.ui.set('course.left', here === null ? '' : left === 0 ? 'All down' : `${left} left`);
  },
};

/** Whose fall is counted on the screen at which place. */
const COUNTED: Readonly<Record<string, string>> = { start: 'range', 'at-doorway': 'sentries', 'at-yard': 'yard', 'yard-down': 'guards', 'at-depot': 'guards' };

/** All of a part's group are down, or are left behind: the way on opens. (The guards send their signal themselves.) */
function falls(s: State, ctx: BehaviorContext, group: string): void {
  const part = PARTS.findIndex(([name]) => name === group);
  if (part < s.part) return;
  s.part = part + 1;
  ctx.signals.emit(`${group}-down`);
  if (GATES.includes(group)) ctx.audio.play(String(ctx.properties.gate_sound), { volume: 0.8 });
}

/** On to the next part, as if everything before it were down. */
function skip(s: State, ctx: BehaviorContext): void {
  const next = PARTS[s.part];
  if (next === undefined) return;
  const [group, start, place] = next;
  falls(s, ctx, group);
  s.place = place;
  ctx.lifecycle.respawn(String(ctx.properties[start]), String(ctx.properties.player));
}

function finish(s: State, ctx: BehaviorContext, now: number): void {
  s.ended = now;
  ctx.ui.set('course.title', '');
  ctx.audio.play(String(ctx.properties.done_sound), { volume: 0.7 });
  ctx.ui.set('result', { time: clock(now - Math.max(0, s.began)), fired: String(s.fired), hits: `${Math.round((100 * Math.min(s.hits, s.fired)) / Math.max(1, s.fired))} %`, again: `[b]${ctx.input.glyphLabel('again')}[/b]: once more` });
  ctx.ui.show('result');
}

/** Minutes, seconds and tenths. */
const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
