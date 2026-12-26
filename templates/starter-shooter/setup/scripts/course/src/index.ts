/**
 * The course: says what to do at each place, opens the way on when all of a
 * group of targets are down, takes the time and counts the hits.
 *
 * A place is a trigger in the scene whose signal is one of the names below.
 * To add one, put a trigger there and give it a line here.
 */
import type { BehaviorContext } from '@thirdlight/runtime';

import { TELL, timeOf } from '@lib/combat';

export const properties = {
  first: property.string('range', { tooltip: 'The group of targets that opens the gate; the signal is its name with “-down”.' }),
  last: property.string('yard', { tooltip: 'The group that must be down before the finish counts.' }),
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
  'at-yard': ['5  The yard', (key) => `Put everything down, then reach the marked square. Crouched behind cover, ${key('aim')} brings you up to fire.`],
};

interface State {
  /** How many of each group there are, and how many are down. */
  groups: Map<string, { there: number; down: number }>;
  begun: boolean;
  place: string;
  /** When the first round was fired and when the finish was reached; −1: not yet. */
  began: number;
  ended: number;
  fired: number;
  hits: number;
}

export default {
  instantiate: (): State => ({ groups: new Map(), begun: false, place: 'start', began: -1, ended: -1, fired: 0, hits: 0 }),

  step(s: State, ctx: BehaviorContext): void {
    const { first, last, gate_sound } = ctx.properties as Record<string, string>;
    const now = timeOf(ctx);
    // A course begun again finds the last result still on the screen.
    if (!s.begun) {
      s.begun = true;
      ctx.ui.hide('result');
      ctx.ui.set('course.note', '');
    }
    const group = (name: string): { there: number; down: number } => {
      if (!s.groups.has(name)) s.groups.set(name, { there: 0, down: 0 });
      return s.groups.get(name);
    };
    for (const m of ctx.messages.received(TELL.there)) group(String(m.value)).there += 1;
    for (const m of ctx.messages.received(TELL.down)) {
      const g = group(String(m.value));
      g.down += 1;
      if (g.down !== g.there) continue;
      ctx.signals.emit(`${m.value}-down`);
      if (m.value === first) ctx.audio.play(gate_sound, { volume: 0.8 });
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
    const yard = group(last);
    // In the first steps of a course nobody has said yet what there is to put down.
    if (ctx.signals.on('at-finish') && yard.there > 0 && yard.down === yard.there) return finish(s, ctx, now);

    const [title, text] = PLACES[s.place];
    ctx.ui.set('course.title', title);
    ctx.ui.set('course.text', text((action) => `[b]${ctx.input.glyphLabel(action)}[/b]`));
    ctx.ui.set('course.time', clock(s.began < 0 ? 0 : now - s.began));
    const here = s.place === 'start' ? group(first) : s.place === 'at-yard' ? yard : s.place === 'at-doorway' ? group('sentries') : null;
    ctx.ui.set('course.left', here === null ? '' : here.down === here.there ? 'All down' : `${here.there - here.down} left`);
  },
};

function finish(s: State, ctx: BehaviorContext, now: number): void {
  s.ended = now;
  ctx.ui.set('course.title', '');
  ctx.audio.play(String(ctx.properties.done_sound), { volume: 0.7 });
  ctx.ui.set('result', { time: clock(now - Math.max(0, s.began)), fired: String(s.fired), hits: `${Math.round((100 * Math.min(s.hits, s.fired)) / Math.max(1, s.fired))} %`, again: `[b]${ctx.input.glyphLabel('again')}[/b]: once more` });
  ctx.ui.show('result');
}

/** Minutes, seconds and tenths. */
const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
