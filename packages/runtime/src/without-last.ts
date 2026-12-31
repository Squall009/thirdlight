/** From this many on they are not looked for one by one. */
const MANY = 64;

/**
 * A list without the entries in `gone`, each in it at most once, looked for
 * from its end.
 *
 * What comes and goes in a game is mostly among the last that came: a shell
 * out of a gun, something dropped. Several times a second each object of a
 * level of ten thousand would else be asked whether it is the one that goes.
 */
export function withoutLast(list: readonly string[], gone: ReadonlySet<string>): string[] {
  if (gone.size > MANY) return list.filter((id) => !gone.has(id));
  const out = [...list];
  for (let i = out.length - 1, left = gone.size; i >= 0 && left > 0; i -= 1) {
    if (!gone.has(out[i]!)) continue;
    out.splice(i, 1);
    left -= 1;
  }
  return out;
}
