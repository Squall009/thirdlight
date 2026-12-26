/**
 * How far it is, over the ground (seen from above) and in space. `Math.hypot`
 * would say so too, at four times the cost, and not to the last digit the
 * same in every browser.
 */
export const flat = (x: number, z: number): number => Math.sqrt(x * x + z * z);
export const away = (x: number, y: number, z: number): number => Math.sqrt(x * x + y * y + z * z);

/** m: how far one place is from another, over the ground. */
export const between = (a: { readonly x: number; readonly z: number }, b: { readonly x: number; readonly z: number }): number => flat(a.x - b.x, a.z - b.z);
