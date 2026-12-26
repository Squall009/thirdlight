/**
 * What the editor knows of a recipe of Thirdlight Studio's to show it as
 * sliders and menus: which settings belong together, how a number of each is
 * read, which preset it has, and what is said of the asset meanwhile. The
 * rules are Studio's own, so a setting looks the same in both programs.
 */
import type { StudioMade, StudioOpened, StudioRecipe, StudioRecipeSetting } from '@thirdlight/protocol';

import { asSentence, fileSize } from './studio-assets';
import type { Tweak } from './studio-tweak';

type Preset = StudioOpened['presets'][number];

/** Settings that belong together: the ones that matter most, and the others. */
export interface SettingGroup {
  readonly name: string;
  readonly main: readonly StudioRecipeSetting[];
  readonly more: readonly StudioRecipeSetting[];
}

export function settingGroups(settings: readonly StudioRecipeSetting[]): SettingGroup[] {
  return [...new Set(settings.map((s) => s.group))].map((name) => {
    const mine = settings.filter((s) => s.group === name);
    return { name, main: mine.filter((s) => s.main), more: mine.filter((s) => !s.main) };
  });
}

const UNITS: Readonly<Record<string, string>> = { degrees: '°', x: '×' };

/** How its number is shown: with its unit; without one, whole things are counted and the others are read as a share of a hundred. */
export function readingOf(s: StudioRecipeSetting): { readonly scale: number; readonly step: number; readonly unit?: string } {
  if (s.unit !== '') return { scale: 1, step: s.step, unit: UNITS[s.unit] ?? s.unit };
  return s.step >= 1 ? { scale: 1, step: s.step } : { scale: 100, step: Number((s.step * 100).toFixed(6)) };
}

/** Its value in words, for a hint. */
export function valueText(s: StudioRecipeSetting, value: number): string {
  if (s.choices.length > 0) return s.choices[value] ?? String(value);
  const { scale, unit } = readingOf(s);
  return `${Number((value * scale).toFixed(4))}${unit === undefined ? '' : unit === '°' ? '°' : ` ${unit}`}`;
}

/** The preset whose settings a recipe has (undefined: none). */
export const presetOf = (r: StudioRecipe, presets: readonly Preset[]): Preset | undefined => presets.find((p) => Object.entries(p.settings).every(([id, v]) => r.settings[id] === v));

/** The number of another one of the same sort. */
export function anotherSeed(now: number, random: () => number = Math.random): number {
  const n = 1 + Math.floor(random() * 99_999);
  return n === now ? n + 1 : n;
}

const count = (n: number): string => n.toLocaleString('en-US');

/** A finished asset in numbers: "1,240 triangles, 1.2 MB". */
export function madeLine(made: StudioMade): string {
  const each = Object.values(made.triangles);
  const [least, most] = [Math.min(...each), Math.max(...each)];
  const shape = each.length === 0 ? [] : each.length === 1 ? [`${count(most)} triangles`] : [`${each.length} pieces of ${least === most ? count(most) : `${count(least)} to ${count(most)}`} triangles`];
  return [...shape, fileSize(made.files.reduce((n, f) => n + f.bytes, 0))].join(', ');
}

/** Where changed settings are kept once they are applied. */
export const whereKept = (o: StudioOpened): string => (o.saved === null ? 'Changed settings are kept with this project alone: Studio has none saved for it.' : `Changed settings are saved in Studio too, as version ${o.saved.version + 1} of “${o.saved.name}”.`);

/** How far it is, in a sentence or two. */
export function tweakLine(t: Tweak): string {
  if (t.applying) return 'It is on its way into the project…';
  if (t.problem !== null) return `${!t.problem.refused ? '' : t.opened === null ? 'Its settings cannot be read: ' : 'It cannot be made by these settings: '}${asSentence(t.problem.why)}`;
  if (t.opened === null) return 'Asking Studio for its settings…';
  if (!t.differs) return 'This is how it is in the project. Nothing changes there until you apply it.';
  if (t.made !== null) return `This is how the game gets it: ${madeLine(t.made)}.`;
  return t.alone?.stage === 'rough' ? 'A rough shape. The finished one is being made…' : 'Being drawn…';
}
