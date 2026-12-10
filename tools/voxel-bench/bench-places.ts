/**
 * Where the cached bench worlds' placements go (metres): a module of its own, imported by the placements and by the
 * cameras that look at them. A bench world's key digests its placement code with what it imports, so these places
 * live apart from the camera list and the light-shots options: a new camera or option leaves the cached worlds fresh.
 */

/**
 * The bench cover's places (bench-cover.ts; metres): a gravel road 2 m wide painted across the town's three empty
 * lots west of the room camera's house (lots (2, 6), (3, 6) and (3, 5): flat grass with no house, fence or pond), and
 * the pond of lot (6, 4), whose bed is raised under a ring inside its rim (`open` … `radius`, cells from its middle)
 * so the water there is one partly filled cell deep. Placed for the cover cameras and taken out after.
 */
export const BENCH_COVER = Object.freeze({
  road: Object.freeze({ x0: -86, x1: -50, z0: -1, z1: 1 }),
  pond: Object.freeze({ x: 1.75, z: -38.25, open: 4.5, radius: 8 }),
});

/**
 * The bench forest's square (bench-forest.ts; world metres): the valley north of the town, its floor rising gently from
 * about 10 m at the south edge to 120 m at the north, its sides steeper to the west and east.
 */
export const BENCH_FOREST_SQUARE = Object.freeze({ x0: -500, z0: -1350, side: 1000 });
