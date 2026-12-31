/**
 * Marks on an object's `userData`, which the passes read for every draw of every frame.
 */

/**
 * Takes the mark `key` off `marks`, an object's `userData`: the key stays and holds nothing. A deleted key turns the
 * whole record, for good, into a table every other mark on it is looked up in by name, where a record that only ever
 * gained keys is read straight from its places.
 */
export function dropMark(marks: Record<string, unknown>, key: string): void {
  if (marks[key] !== undefined) marks[key] = undefined;
}
