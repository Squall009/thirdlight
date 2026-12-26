/**
 * Finding things by typing: whether a text finds a thing, and how close its
 * name comes to what was typed, so that a search can list the closest first.
 *
 * Every word typed has to be there, in any case and any order. A thing may
 * also be found by words its name does not hold (its id, its file): those
 * come last.
 */

/** A typed text, read once and asked about many things. */
export interface SearchText {
  /** The whole of it, lower-cased, one space between words. */
  readonly whole: string;
  readonly words: readonly string[];
}

/** The text as a search reads it (null: nothing was typed). */
export function searchText(typed: string): SearchText | null {
  const words = typed.toLowerCase().split(/\s+/).filter((w) => w !== '');
  return words.length === 0 ? null : { whole: words.join(' '), words };
}

/** Whether every word is in `lower`, which the caller lower-cased (everything a thing is found by, joined). */
export function hasEveryWord(text: SearchText, lower: string): boolean {
  return text.words.every((w) => lower.includes(w));
}

/** How close a name comes to a text, the closest first: ranks to sort by. */
export const NAME_RANKS = Object.freeze({
  /** The name is the text. */
  same: 0,
  /** It starts with the text. */
  starts: 1,
  /** Each word typed begins a word of it (`rock` in `SM_RockBig`, `wall 2`'s in `old-wall-2`). */
  words: 2,
  /** Each word is somewhere in it. */
  inside: 3,
  /** Some word is not in it: what was found is its id or its file. */
  elsewhere: 4,
});

const names = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/** The order a list of names is read in: any case, numbers by their value (`wall 9` before `wall 10`). */
export function compareNames(a: string, b: string): number {
  return names.compare(a, b);
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const DIGIT = /\p{N}/u;

/** Whether a word of `name` begins at `at`: after a space or a sign, at a capital after a small letter, between letters and digits. */
function beginsWord(name: string, at: number): boolean {
  if (at === 0) return true;
  const before = name[at - 1]!;
  const here = name[at]!;
  if (!LETTER_OR_DIGIT.test(before)) return true;
  if (DIGIT.test(before) !== DIGIT.test(here)) return true;
  return before === before.toLowerCase() && here !== here.toLowerCase();
}

/** How close `name` comes to the text ({@link NAME_RANKS}). */
export function nameRank(text: SearchText, name: string): number {
  const lower = name.toLowerCase();
  if (lower === text.whole) return NAME_RANKS.same;
  if (lower.startsWith(text.whole)) return NAME_RANKS.starts;
  let begins = true;
  for (const word of text.words) {
    let at = lower.indexOf(word);
    if (at < 0) return NAME_RANKS.elsewhere;
    // A letter whose small form is longer moves the places: then the words are only known to be inside.
    if (lower.length !== name.length) begins = false;
    while (begins && at >= 0 && !beginsWord(name, at)) at = lower.indexOf(word, at + 1);
    if (at < 0) begins = false;
  }
  return begins ? NAME_RANKS.words : NAME_RANKS.inside;
}

/** How many letters have to change, come or go to make one word of another. */
function lettersApart(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/** The word a misspelt one was meant to be: the closest of `among`, when no more than a third of its letters are wrong (null: none is). */
export function closestText(word: string, among: Iterable<string>): string | null {
  let best: string | null = null;
  let least = Infinity;
  for (const w of among) {
    const apart = lettersApart(word.toLowerCase(), w.toLowerCase());
    if (apart < least && apart <= Math.ceil(w.length / 3)) {
      least = apart;
      best = w;
    }
  }
  return best;
}
