/**
 * What copies are called: a copy of "Crate" is "Crate copy", the next one
 * "Crate copy 2", then "Crate copy 3". A copy of a copy counts on from the
 * same name; it is never "Crate copy copy".
 */

/** The end a copy's name has: " copy", or " copy 3". */
const COPY_END = / copy(?: \d+)?$/;

/** The first name of a copy of `name` that `taken` does not hold, `max` characters at most (a longer name is cut before its end). */
function nameOfCopy(name: string, taken: ReadonlySet<string>, max: number): string {
  const base = name.replace(COPY_END, '') || name;
  for (let n = 1; ; n += 1) {
    const end = n === 1 ? ' copy' : ` copy ${n}`;
    // Never half of a character made of two code units.
    const made = `${base.slice(0, max - end.length).replace(/[\uD800-\uDBFF]$/, '')}${end}`;
    if (!taken.has(made)) return made;
  }
}

/**
 * The names copies of things called `names` get where `taken` names are in
 * use: a free name is kept, a taken one becomes a copy's. Copies of things
 * that share a name share the new one too (a hundred trees called "Tree"
 * become a hundred called "Tree copy"); two different names never become one.
 */
export function copyNames(names: readonly string[], taken: Iterable<string>, max: number): string[] {
  const used = new Set(taken);
  const given = new Map<string, string>();
  return names.map((name) => {
    let to = given.get(name);
    if (to === undefined) {
      to = used.has(name) ? nameOfCopy(name, used, max) : name;
      used.add(to);
      given.set(name, to);
    }
    return to;
  });
}
