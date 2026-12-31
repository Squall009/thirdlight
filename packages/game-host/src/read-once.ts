/**
 * What `read` finds in a list, looked for once for each list.
 *
 * A loaded scene's list of objects is the same one for as long as the scene is
 * loaded, while the scene set is another each time an object is spawned or
 * goes. A page that asks its scenes about all their objects then would look
 * through the whole level ten times a second in a busy game.
 */
export function readOnce<L extends object, T>(read: (list: L) => T): (list: L) => T {
  const found = new WeakMap<L, { readonly is: T }>();
  return (list) => {
    let known = found.get(list);
    if (known === undefined) found.set(list, (known = { is: read(list) }));
    return known.is;
  };
}
