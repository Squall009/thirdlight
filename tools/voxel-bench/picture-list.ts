/**
 * The phase's picture set: one fixed list, read by the picture command (pictures-cli.ts) and by an agent who opens
 * every picture and writes what it sees (docs/pictures.md). Each entry has an id that stays the same from phase to
 * phase (a later phase's picture is put beside this one's by its id), a short title, and one line of what to look
 * for: what the picture exists to show, so a reader knows where to look first. What a picture shows is never a
 * pass or fail; a picture that could not be taken is.
 *
 * World pictures are the lighting bench's own cameras (lighting-cameras.ts) on the 8 km town of staging's
 * `voxel-slice` project, taken by `light-shots` in one of two runs (the bench data each needs differs: the lit
 * props and the L-shaped room for the day run, the many-lamps scene for the lamps run). Editor screens drive the
 * real editor against a real backend (editor-screens.ts): a fresh backend's made yard for the authoring screens,
 * staging's town for the voxel world page and Play.
 */
import { LIGHT_CHECK_NAMES, LIGHT_SHOT_NAMES, MANY_LAMP_SHOT_NAMES, type LightShotName } from './lighting-cameras';

/** The light-shots runs a world picture comes from, and the bench data each places (its options). */
export const PICTURE_RUNS = Object.freeze({
  // Two lit props (the cart at the third street lamp, the table under the room's window) and the L-shaped room
  // (built over the town, the camera's occlusion left off so the roofs are seen as they are).
  day: Object.freeze(['--props', '2', '--rooms', 'off']),
  // The many-lamps scene: 128 lights of every kind and the glowing strips.
  lamps: Object.freeze(['--lamps', '128']),
  // The bench cover (bench-cover.ts: a meadow, a painted road, a pond's reed shore) and the bench stand (bench-stand.ts:
  // stamped trees and rocks), placed for their cameras alone: the other runs' pictures keep the bare ground they have
  // had from phase to phase.
  cover: Object.freeze([] as string[]),
  // The bench water (bench-water.ts: a lake, a river, a fall, a lava trench and the world's sea at its west edge),
  // placed for its cameras alone.
  water: Object.freeze([] as string[]),
  // The day and lamps runs again with the light volume on at low (a quality level's `voxelLight`, here the page's
  // switch): low draws direct light only, so the rest of the set no longer shows the volume medium and high draw.
  dayVolume: Object.freeze(['--props', '2', '--rooms', 'off', '--query', '&voxelLight=volume']),
  lampsVolume: Object.freeze(['--lamps', '128', '--query', '&voxelLight=volume']),
  // The day run's bench data with the camera's occlusion see-through round the bench subject (bench-rooms.ts): every
  // voxel program built with the see-through mask, the textured town drawn through it.
  seeThrough: Object.freeze(['--props', '2', '--rooms', 'see-through']),
  // Static props (bench-stand.ts `BENCH_STATIC_PROPS`: a stall and a crate stack of several parts in one material,
  // Static and stamped), placed for their camera alone: static batching merges each into one draw in Play.
  staticProps: Object.freeze([] as string[]),
  // The many-sets bench project (many-sets-cli.ts: 4,095 voxel materials, each its own tiny KTX2 set, on a pillar
  // grid): its world, and stills taken while the camera's near materials stream in.
  sets: Object.freeze(['--project', 'bench-sets-4095', '--world', 'sets', '--arrival-shots', '--arrival-at', '1,2,4']),
  // Fires whose flames read a flipbook texture (bench-fire-sheet.ts), placed for their
  // camera alone.
  fires: Object.freeze([] as string[]),
  // The town's roof tile glowing (bench-far-glow.ts: a record edit), set for its far night camera alone.
  farGlow: Object.freeze([] as string[]),
  // A card kit's one piece grown on the town's grass, kept out of a box (bench-card-kit.ts), for its camera alone.
  cards: Object.freeze([] as string[]),
  // The bench forest (bench-forest.ts: a km² of the Basic Kit's Woodland tree north of the town), placed for its
  // cameras alone: how plants are drawn from the detail ring's edge out to a kilometre.
  forest: Object.freeze([] as string[]),
  // The far bank (bench-fog.ts, `BENCH_FOG_BODIES.far`: 220 × 140 m of fog south of the town), placed for its cameras
  // alone: fog past the density window, drawn by the far fog, and the hand-over at the window's edge.
  farFog: Object.freeze([] as string[]),
  // Two lamps standing in the bench fog bank (lighting-cameras.ts `BENCH_FOG_LAMPS`), placed for their camera alone:
  // the fog lit by lamps at night.
  fogLamps: Object.freeze([] as string[]),
  // A generated house with its rooms full of a warm smoke painted into its own grid and the bench mist round it in the
  // world grid (bench-indoor-fog.ts), placed for its camera alone: which grid's gas the density window draws where.
  fogIndoor: Object.freeze([] as string[]),
});
export type PictureRun = keyof typeof PICTURE_RUNS;

/** The editor screens (editor-screens.ts takes each). */
export const SCREEN_NAMES = ['editor', 'structure', 'water', 'spline', 'voxel-world-page', 'play-profiler', 'world-mode', 'world-fill', 'dressing-card', 'fog-body', 'large-plants', 'world-map', 'cutaway', 'starter', 'retired', 'wading', 'fluid-card', 'flow-rail', 'heightmap-world', 'heightmap-dialog', 'heightmap-close', 'kit-material', 'kit-seams', 'see-through-steep', 'see-through-level', 'see-through-storeys', 'play-profiler-volume', 'kit-glow', 'kit-burnt', 'impostor-handover', 'fog-wake', 'fog-body-house'] as const;
export type ScreenName = (typeof SCREEN_NAMES)[number];

interface PictureBase {
  /** Stable from phase to phase. */
  readonly id: string;
  readonly title: string;
  /** One line: what the picture exists to show. */
  readonly look: string;
}
export interface WorldPicture extends PictureBase {
  readonly kind: 'world';
  readonly camera: LightShotName;
  readonly run: PictureRun;
  /**
   * A still this many seconds after the camera's move (its run's `--arrival-at` takes it): what the view shows while
   * it streams in, before it settles (absent: the settled picture). A still shows no motion.
   */
  readonly arrive?: number;
}
export interface ScreenPicture extends PictureBase {
  readonly kind: 'screen';
  readonly screen: ScreenName;
}
export type PictureEntry = WorldPicture | ScreenPicture;

const world = (id: string, camera: LightShotName, run: PictureRun, title: string, look: string, arrive?: number): WorldPicture => Object.freeze({ kind: 'world', id, camera, run, title, look, ...(arrive !== undefined ? { arrive } : {}) });
const screen = (id: string, name: ScreenName, title: string, look: string): ScreenPicture => Object.freeze({ kind: 'screen', id, screen: name, title, look });

export const PICTURES: readonly PictureEntry[] = Object.freeze([
  world('L1', 'street-noon', 'day', 'Street at noon', 'house fronts, doors, windows and fences in sun and shade: light leaks at wall feet, specks, missing textures, blotchy shading'),
  world('L2', 'room-window', 'day', 'Room with a window', 'the centre house inside at noon: sun patches through the west windows, dark corners staying dark, bright lines at wall corners or floor edges'),
  world('L3', 'cave', 'day', 'Cave from inside', 'the dug tube 22 m in: walls dark without leaks, the bright mouth, no sky light inside the rock'),
  world('L4', 'night-lamps', 'day', 'Street at night', 'five warm lamps on fronts, fences and ground: pools of light, falloff, banding, lamps lighting through walls'),
  world('L5', 'far-view', 'day', 'Far view over the town', 'from 40 m up across the town to the massif: near rings to far field without seams, holes or popping mush'),
  world('L6', 'lamps-street', 'lamps', 'Many lamps: street', 'street lamps, eave spots, door panels and glowing strips at night: each light type lit, no light through walls, no flicker'),
  world('L7', 'lamps-room', 'lamps', 'Many lamps: room', 'the room by its room lamp at night: a warm falloff from the lamp, the window frames, no blotches'),
  world('L8', 'lamps-high', 'lamps', 'Many lamps: from 45 m', 'the lit town from above at night: lamps of many streets, light pools not tiled or clipped by distance'),
  world('L9', 'props-cart', 'day', 'Lit prop: cart', 'the bench cart by the third lamp at night: the cart lit by the lamp and its shade on the ground east of it'),
  world('L10', 'props-table', 'day', 'Lit prop: table', 'the table under the room window at noon: the floor under it darker than beside it, its legs grounded'),
  world('L11', 'house-60m', 'day', 'House fronts from 60 m', 'the row of fronts 60 m away from 40 m up: windows and fronts at that distance, rooms behind windows dark'),
  world('L12', 'house-above', 'day', 'House from above', 'the room camera\'s house from 18 m up: roof, ridges and eaves, shading of the roof slopes'),
  world('L13', 'lroom-above', 'day', 'L-shaped room from above', 'the floating L room and the brick hut in its notch: walls, roof edges, dark specks along edges'),
  world('L14', 'town-100m', 'day', 'Town from 100 m', 'the town\'s middle drawn by the mesh rings: houses, roofs, ground, ring seams'),
  world('L15', 'town-150m', 'day', 'Town from 150 m', 'the mesh rings at 150 m: the same houses coarser but whole, no cracks between levels'),
  world('L16', 'town-250m', 'day', 'Town from 250 m', 'far bricks start: houses as bricks, their colours and outlines kept, no mush'),
  world('L17', 'town-600m', 'day', 'Town from 600 m', 'the far field at 600 m: the town a coherent patch on the landscape, no holes'),
  world('L18', 'town-2km', 'day', 'Town from 2 km', 'the landscape from 2 km: mountains, the town small, the horizon and the sky'),
  world('L19', 'ref-30m', 'day', 'Reference house at 30 m', 'the brick house\'s west gable in sun, its ground contact and front: bricks, edges, the gable\'s blotches'),
  world('L20', 'ref-60m', 'day', 'Reference house at 60 m', 'the same house at 60 m: ridges, gable, front without white or dark specks'),
  world('L21', 'ref-100m', 'day', 'Reference house at 100 m', 'the same house at 100 m: ridges and roofs at the ring change, no sparkle'),
  world('L22', 'ref-150m', 'day', 'Reference house at 150 m', 'the same house at 150 m: its shape and colour kept as the levels coarsen'),
  world('L23', 'fog-bank', 'day', 'A fog bank in a hollow', 'a dug hollow filled with mist by day, from 17 m off: the bank reads as a volume (thin at its edge on the hollow\'s sides, thick over its middle), no hard box edges, no cards, no banding by cell rows'),
  world('L24', 'fog-inside', 'day', 'The fog bank from inside', 'the same bank from 1.7 m over the hollow\'s floor, looking up at its rim: houses and sky through mist that thins toward the top of the picture (a ray leaves the bank sooner there), no clear patches and no seam where the bank\'s surface is'),
  world('L25', 'cover-meadow', 'cover', 'A meadow', 'grass clumps over three empty lots at noon, a gravel road across them: the cover stands on the ground (nothing floating or buried), no meadow grass on the road, flowers along its verge and in patches, pebbles and thin tufts on the gravel, none under the houses, lit like the ground it stands on, thinning away with distance without a hard edge or chunk-shaped patches'),
  world('L26', 'cover-reeds', 'cover', 'Reeds at a shore', 'a pond from 8.5 m off at noon: reeds standing in its shallow water inside the stone rim, none in the open water of its middle or on dry ground, grass on the lot up to the rim'),
  world('L27', 'cover-stand-near', 'cover', 'A stamped stand near', 'stamped test trees and rocks on an empty lot from 6 m off at noon, and behind them to the left smaller rule-grown trees of the same model on a patch where no grass grows (the large-plant set, placed by the cover run; its ground grows only the trees): the models drawn whole (no voxel faces over them), ground cover round their feet up to the trunks and under the crowns, none inside a trunk or a rock'),
  world('L28', 'cover-stand-far', 'cover', 'A stamped stand from 150 m', 'the same stand from 150 m, 45° down: past the detail reach the models are cut and the trees and rocks are their cells, drawn by the mesh rings or bricks in their stamp materials\' colours (bark brown, leaf green, stone grey), standing where the models stood'),
  world('L29', 'water-lake', 'water', 'A lake close at noon', 'a lake dug into flat ground east of the town, from 17 m off its shore: the water\'s surface over the bowl, the shore where it meets the dug ground, whether depth shows; a baseline for the fluid look (today the plain liquid look: one flat colour)'),
  world('L30', 'water-river', 'water', 'A river with its flow', 'a river spline curving away over flat ground: its water down its bed, its banks, no wall of water where a bank was cut; flow is not drawn yet (a still picture never shows motion)'),
  world('L31', 'water-fall', 'water', 'A fall cut into a slope', 'a river laid down the slope\'s steep face, seen from beside it: water stepping down the face, sides drawn where it stands against air, the slope round it'),
  world('L32', 'water-under', 'water', 'Under a lake looking up', 'the eye under the lake\'s surface looking up: what the surface looks like from below (today no underwater look: whatever the plain liquid draws from inside)'),
  world('L33', 'water-line', 'water', 'At the waterline', 'the eye on the lake\'s surface looking along it: the line where water meets air across the picture, clean or torn'),
  world('L34', 'lava-night', 'water', 'Lava at night beside a house', 'a lava trench by the reference house\'s north wall at night, lit by a bench lamp in the yard beside it: the lava\'s orange colour, the wall and ground; whether the lava lights them (today it does not: no glow from a liquid)'),
  world('L35', 'sea-shore', 'water', 'The sea\'s place from its shore', 'the valley floor running out of the world at its west edge, from a valley side 1.7 m up: the sea over it out to the world\'s edge (its plain look until 49b)'),
  world('L36', 'sea-far', 'water', 'The sea\'s place from far', 'the same valley mouth at the world\'s west edge from 660 m off and 140 m up: the land round it in the far field, the sea over the valley mouth, the edge, the sky past it'),
  world('L37', 'hills-close', 'day', 'Hills close at noon', 'the rolling hills east of the town from 2.5 m over their slope: soft rounded ground, no creases, no ridges along cell rows, no hard breaks where the slope changes, the near ground meeting the mesh rings without a change of character'),
  world('L38', 'water-bank', 'water', 'The lake bank close', 'the lake\'s dug north bank from 2 m off its rim: the bank\'s ground soft and rounded down to the water, no voxel steps or creases along its rim, the water against it'),
  world('L39', 'cave-mouth', 'day', 'A cave mouth', 'the dug cave\'s mouth on its hillside from 9 m out: the hillside and the mouth\'s rim rounded, no cell-sized facets on the tube\'s walls, no hard breaks on the slope'),
  world('L40', 'water-river-bank', 'water', 'A river bank close', 'the bench river\'s bank from 4.5 m off its middle, looking downstream along it: the water running up to the soft bank and under it, no square water edge, no gap between water and ground, no cell steps in the waterline'),
  world('L41', 'water-pond', 'water', 'A pond shore close', 'a town pond from over its water, down onto its waterline under the stone rim: the water meeting the ground all round, no square water steps along the round shore, no gap'),
  world('L42', 'street-noon', 'dayVolume', 'Street at noon, light volume', 'L1 with the light volume on (as medium and high draw it): the fronts\' bounce and the sky\'s occlusion under eaves and in window openings, specks or blotches on walls, no light through a wall'),
  world('L43', 'room-window', 'dayVolume', 'Room with a window, light volume', 'L2 with the light volume on: the room dark but for the windows\' light, the size and strength of the blotches on floor and walls, corners staying dark, no light through a wall'),
  world('L44', 'cave', 'dayVolume', 'Cave from inside, light volume', 'L3 with the light volume on: the tube\'s fall-off from the mouth, walls dark without leaks, no ring where the cover turns'),
  world('L45', 'night-lamps', 'dayVolume', 'Street at night, light volume', 'L4 with the light volume on: the lamps\' bounce on fronts, fences and ground, no noon light left on the houses, no blotches in the pools'),
  world('L46', 'lamps-room', 'lampsVolume', 'Many lamps: room, light volume', 'L7 with the light volume on: the room lamp\'s bounce filling the stair\'s shadow and the walls, a smooth falloff, no blotches'),
  world('L47', 'house-above', 'seeThrough', 'House from above, see-through', 'L12 with see-through on round the bench subject in its ground floor: the roof and upper floor thinned in a circle over the blue box, every voxel surface still textured (bricks, planks, grass; never plain white or flat), the box seen through'),
  world('L48', 'static-props', 'staticProps', 'Static props in Play', 'a market stall (four round posts, a counter with two melons, a roof board) and a stack of three crates, both in one checkered brown project material with its normal and ORM maps, made Static and stamped on an empty lot, from 5 m off at noon: both drawn whole as models (static batching merges each model\'s parts into one draw in Play), their shadows on the grass, no voxel cells over them'),
  world('L49', 'sets-near', 'sets', 'Many materials near', 'the 4,095-material bench world at noon from among its pillars, settled: every pillar its own material, each textured with its own pattern and hue (its texture, or past a full pool its mean colour; never white), the ground textured, no black'),
  world('L50', 'sets-200m', 'sets', 'Many materials from 200 m', 'the same world from 200 m south and 70 m up, settled: the 64 × 64 pillar grid, near pillars textured, farther ones in their own mean colours (many hues, never white or one grey)'),
  world('L51', 'sets-near', 'sets', 'Many materials streaming in, 1 s', 'L49 one second after the camera\'s move, before it settles: pillars not yet slotted in their mean colours or, before their mean is read, a neutral mid grey (never white); a still shows no motion', 1),
  world('L52', 'sets-near', 'sets', 'Many materials streaming in, 2 s', 'L49 two seconds after the move: more pillars sharpened to their textures, the rest in their mean colours', 2),
  world('L53', 'sets-near', 'sets', 'Many materials streaming in, 4 s', 'L49 four seconds after the move: the near pillars textured, as L49 or nearly', 4),
  world('L54', 'fires-night', 'fires', 'Fires in Play', 'three bench fires on an empty lot at night from 5 m off: their flames drawn from a flipbook texture (soft rising teardrops, orange, fading), never white squares; the ground round them lit by their flicker'),
  world('L55', 'glow-far', 'farGlow', 'Far glow at night', 'the town from 250 m east and 88 m up at night (L16\'s place), its roof tile material glowing warm orange: the roofs drawn by the far field glowing over the dark houses (the glow unlit, the roofs\' shapes kept), never flat dark colour; L16 is the same view by day'),
  world('L56', 'cards-box', 'cards', 'Card kit kept off a box', 'pink card clumps (one piece of a kit file of three) over an empty lot at noon, a rectangle of bare grass where an outside area box keeps them out, its edges straight; no green or yellow cards (the kit\'s other pieces) anywhere, nothing floating'),
  world('L57', 'forest-ring', 'forest', 'Forest at the detail ring', 'the bench forest at noon from its south edge at the detail reach (45 m at low): the edge row of the Basic Kit\'s trees and the wood up the valley past it as the far field draws it (blocky cell trees, dark olive): whether they read as trees, holes or floating crowns'),
  world('L58', 'forest-100m', 'forest', 'Forest from 100 m', 'the bench forest from 100 m south of its edge and 15 m up, every tree past the detail reach: the edge row\'s cell trees and the wood behind them, whether crowns survive as more than specks and their colour is a forest\'s'),
  world('L59', 'forest-300m', 'forest', 'Forest from 300 m', 'the bench forest from 300 m south, 50 m over the town: the wood on the valley floor and its lower sides in the far field\'s bricks, whether it reads as a forest or as thin specks on the ground'),
  world('L60', 'forest-1km', 'forest', 'Forest from 1 km', 'the bench forest from 1 km south, 130 m over the valley\'s far side, the town in front: whether the wood shows at all as a darker patch up the valley, nothing floating'),
  world('L61', 'forest-inside', 'forest', 'Inside the forest', 'inside the bench forest 30 m from its edge, 1.7 m up, looking up the valley: the kit\'s trees as models to the detail reach (trunks, crowns, no floating), the cell trees past it, the change at the reach (a pop line)'),
  world('L62', 'fog-edge', 'day', 'A fog body\'s edge up close', 'a fog body standing free on an empty lot, its near corner from 4 m off at eye height: its side and top thin into the open air over its outer 2 m (the march\'s trilinear density), no cell steps, no square cards, the grass seen through its thin edge'),
  world('L64', 'fog-far-300', 'farFog', 'A fog bank at 300 m', 'a wide fog bank (220 × 140 m, up to 16 m deep, thinning over 14 m toward its sides and top, 30 % of its ground clear in 24 m patches) south of the town from 300 m south and 80 m up, past the density window: drawn by the far fog as a low bank that thins toward its rim and top, the ground showing through its thin parts, its sun side lighter than its shade; never a hole, a flat slab or hard-edged boxes'),
  world('L65', 'fog-far-2km', 'farFog', 'A fog bank at 2 km', 'the same bank from 2 km east and 600 m up: still there as a pale streak on the ground south of the town, not vanished at the detail ring and not a hard white slab'),
  world('L66', 'fog-handover', 'farFog', 'Fog at the window\'s edge', 'from 20 m off the bank\'s east end at 6 m up, looking west along it: the march draws the 32 m round the eye, the far fog the rest; one bank with no seam, gap or brighter band where they meet'),
  world('L67', 'fog-lamp', 'fogLamps', 'A lamp in mist at night', 'two lamps standing in the bench fog bank at night (the west one shadowed, the east one not), from 16 m off: each a warm glow in the mist round it that fades with distance, no hard sphere edge, no banding by march steps, no speckle, the bank\'s rest dark'),
  world('L68', 'fog-indoor', 'fogIndoor', 'Indoor fog beside different outdoor fog', 'a generated house on an empty lot at noon, its rooms filled with a warm orange smoke painted into the house\'s own grid, pale mist lying round it in the world, from 17 m east-south-east: the smoke seen through the window and the door (as dim as the room by day: low draws no bounce), the pale mist round the walls; no pale mist inside the house, no orange outside it; where the mist meets the house\'s box (past its walls under the eaves) whether a seam shows'),
  world('L69', 'cover-stand-cut', 'cover', 'Stamped props at the cut', 'the stamped stand from 43 m east and 25 m up at low: models inside the detail reach (45 m), cells past it; where a prop near the edge is drawn by neither (a hole) or by both (a model in its cells)'),
  world('L70', 'ring-level1', 'day', 'The level-1 edge', 'the town from 130 m east down the street, the level-1 edge (128 m at low) at the frame\'s middle: a seam, step, crack or colour change across the ground and the houses where levels 1 and 2 meet'),
  world('L71', 'ring-mesh-end', 'day', 'The mesh rings\' end', 'the town from 190 m north and 30 m up, the mesh rings\' end (192 m at low) at the frame\'s middle: where the level-2 meshes hand to the far field\'s bricks, a seam, gap, shift or colour change'),
  world('L72', 'cover-edge', 'cover', 'Where ground cover ends', 'the bench meadow along its diagonal from 1.8 m up: the grass clumps thinning from 24 m to nothing at 40 m and the bare grass past it; whether the ground changes colour where the cover ends (a line)'),
  world('L73', 'street-far-end', 'day', 'A street\'s far end', 'down a 220 m street at eye height: the houses\' kit pieces (corners, sills, roof edges) to the detail reach and the plain faces past it; where the pieces stop (a line of change)'),
  screen('E1', 'editor', 'The editor with a scene', 'the default editor: Scene and Game tabs, Hierarchy, Inspector, Project dock, a house selected with its gizmo, panels not overlapping'),
  screen('E2', 'structure', 'Structure mode', 'a two-storey house with a door and a window, the Shape tool\'s corner and edge handles on it, the mode\'s panel and Done button'),
  screen('E3', 'water', 'A water body', 'a lake filling a dug hollow, selected: its level handle, the Inspector\'s water state, the water surface drawn'),
  screen('E4', 'spline', 'A spline road', 'a spline that writes a road across the yard, selected: its point grips, the road cut and its surface, the Inspector\'s voxels section'),
  screen('E5', 'voxel-world-page', 'The voxel world page', 'the town on the voxel world page: the world drawn with its far field, the page\'s own panel readable'),
  screen('E6', 'play-profiler', 'Play with the Profiler', 'Play in the editor on the town, the Profiler tab open under it: the game drawn, the timeline and the frame\'s spans readable'),
  screen('E7', 'world-mode', 'World edit mode', 'the world mode on the yard: a hill raised and smoothed by brush strokes with a patch of another material painted on its top, the Sculpt rail\'s tools and palette, the brush panel, the brush cursor on the ground'),
  screen('E8', 'world-fill', 'World mode: a fog fill and a leak', 'the world mode\'s Fill rail on the yard: two dug hollows, the farther one filled with fog by a click and a drag of the level (the fog drawn in it), the nearer breached by a trench so its fill is refused and its leak marked in red; the level ring, the Fill panel with its fog view switch, the status line'),
  screen('E9', 'dressing-card', 'The Dressing card beside a meadow', 'the yard with the Basic Kit\'s Meadow grown on its grass (grass clumps, flowers, none against the house) and the grass material\'s Inspector beside it: the voxel section\'s Dressing card naming Meadow, who shares it, its species list with the first entry\'s fields and conditions open; the plants\' size against the house\'s door'),
  screen('E10', 'fog-body', 'A fog body laid by a drag', 'the yard after a real pointer drag on the world mode\'s Fill rail with the Fog body tool, from a dug hollow\'s floor to the grass beyond it: the box\'s mist filling the hollow and lying on the ground round it, thinning toward the box\'s sides and top; the mode closed and the body selected, the Inspector\'s fog body section (size, fog, density, fade) beside the view'),
  screen('E11', 'large-plants', 'The Dressing card beside a grown stand', 'the yard after the Basic Kit\'s Woodland is named by a ground material and a patch of the yard painted with it: trees, bushes and a rock grown there by the large set (never scene objects), the material\'s Dressing card beside the view with a large species open; after it, kept in the raw folder, the same stand with one plant deleted and one moved by the real pointer on the world mode\'s Plants rail'),
  screen('E12', 'world-map', 'The world map', 'the editor on staging\'s 8 km town with Map on: the whole town in view from above at 60°, drawn from its far nodes only (no near ring, nothing clipped, no depth fighting), the markers of a house (outline), a fog body (box) and a water body (seed and ring) laid for the picture, the map\'s panel with its switches; kept in the raw folder, the view after one click with the real pointer on the town\'s far side, at working height there with the near ring drawn'),
  screen('E13', 'cutaway', 'A cut-away house', 'the yard\'s house after a flight of stairs is drawn with the real pointer on the structure mode\'s Stairs tool: the mode closed, a box standing in the ground-floor room selected, the Cut-away preview on: the storey above, the roof and the walls over the box\'s head left out round the room as Play cuts them, the flight\'s lower steps in the room, the room unlit as in Play; kept in the raw folder, the same with View → Voxels → Regions (the room tinted, its doorway and windows as portals) and the ghost under the pointer during the drag'),
  screen('E14', 'starter', 'A new project from the 3D starter', 'a project just made from the 3D starter template, opened in the editor with its player selected and framed: the character standing on a square of flat voxel grass with the Basic Kit\'s Meadow grown on it (grass clumps, flowers in patches), the square\'s edge, the sky; the Hierarchy listing the starter\'s objects (cameras, player, spawn, lights, the Ground world), no block layer or terrain'),
  screen('E15', 'retired', 'A project holding the removed level systems', 'a copy of the retired-systems fixture (block layers, a block footprint, a terrain, generated architecture, a spline with terrain and scatter sections, block types, a level kit, the architecture graphs, a visual script with a grid node, both retired settings) opened in the editor with the Problems tab open: its retired-systems lines, one a scene and kind naming its objects and one a content kind naming its entries, each saying nothing draws or collides with it, the data is kept and the voxel chapter is the way; the project opens, its scenes list their objects, nothing of the removed systems is drawn'),
  screen('E17', 'fluid-card', 'The Fluid card beside a lake', 'the yard\'s lake in the Scene view (moving, the wind held: a still shows one moment) and its water material\'s Inspector beside it: the voxel section\'s Fluid card after the Lake preset was applied with the real pointer (the preset picker, the look\'s graph picker on the built-in look, the Look and Waves groups open with every field shown, the fields the preset set)'),
  screen('E18', 'flow-rail', 'The Flow rail\'s guide and arrows', 'the world mode\'s Flow rail on the yard\'s lake after a flow guide was dragged across the water with the real pointer: arrows over the water round the pointer along the guide\'s way (none on the still water past its falloff), the rail\'s panel (speed, width, falloff), the status line saying the guide was made'),
  screen('E19', 'heightmap-world', 'A world made from a heightmap', 'a new world made on staging from a neutral 16-bit heightmap (512 m of rolling hills, 1 m a pixel, 0 to 60 m) by createVoxelWorld\'s heightmap start, on the voxel world page from the south-west: soft slopes between the samples (no cell steps, no terraces), the image\'s square edge, the far field, nothing missing or doubled'),
  screen('E20', 'heightmap-dialog', 'The Import heightmap… form', 'the editor on staging\'s town with its voxel world object selected and the Inspector\'s Import heightmap… form filled with the same image (a new world, metres per pixel, black and white, origin, material): its preview reading the image\'s size, the extent it covers and its heights; the form is not sent'),
  screen('E21', 'heightmap-close', 'A heightmap world\'s ground up close', 'the same world as E19 on the voxel world page, looked at from 30 m on its ground at the image\'s middle from the south-west: the near surface (no cell rows, steps or ridges, no regular grain), its texture, the far field behind it the same ground in the same tint'),
  screen('E22', 'kit-material', 'A kit textured by a project material', 'the yard\'s house dressed by an image-free kit (the bench stone kit\'s placeholder pieces, no image in their model) whose record names a project material wearing a placeholder timber sheet: edge, corner and roof-edge pieces drawn with that sheet\'s grain and shading, not a flat stand-in tint; walls and roofs plain voxel faces between them'),
  screen('E23', 'kit-seams', 'Material seams on a wainscot wall', 'an L of wall standing free in the yard: panelling in its lower rows, plaster above, a tiled panel set into the long arm\'s plaster; a seam kit (one dado-rail placeholder, no image) on the panelling and the tile: a rail along every line where two of those materials meet on the wall (over the panelling on both arms and round the corner, over the tile, up the tile\'s side), once each; the faces either side plain voxel faces, no rail where one material runs on'),
  screen('E24', 'see-through-steep', 'See-through from a steep camera', 'the yard\'s house with a box of a person\'s size standing in its ground-floor room, selected, the toolbar\'s see-through preview on, the view orbited to look down at about 55°: the dither round the box cut from the cells between the eye and the box (the roof, the slab of the storey above, the walls over it) in a round soft hole, its edge faded over a cell; the walls beside and behind the box, the floor and what lies outside the circle solid'),
  screen('E25', 'see-through-level', 'See-through from a level camera', 'the same box and house, the view orbited down to about 10° over level from outside the house: the dither cut from the wall between the eye and the box inside the circle only, a round soft hole in the wall; the floor, the walls beside and behind the box and the storey above solid'),
  screen('E26', 'see-through-storeys', 'See-through in a two-storey house', 'the same box on the ground floor of the yard\'s two-storey house, the view as the box is framed and backed off four wheel steps, the see-through preview on and no cut-away: the storey above and the roof thinned only inside the circle over the box; compare E13 (the cut-away of the same room)'),
  screen('E27', 'play-profiler-volume', 'Play with the Profiler, light volume', 'E6 with the light volume on at low (as medium and high draw it): the orbit\'s light settled while the camera moves (a picture not settled in its bound is the settle race), the timeline and the frame\'s spans readable'),
  screen('E28', 'kit-glow', 'A lit kit strip', 'E22\'s view with the kit\'s project material glowing (an orange emissive × 3, masked by its sheet\'s ORM alpha, opaque here, so every piece): the edge and corner pieces bright orange over their timber grain, the voxel faces between them unlit'),
  screen('E29', 'kit-burnt', 'Burnt kit edges', 'E22\'s view with the house\'s kit-dressed materials\' colour charred (a dark grey): the edge and corner pieces darkened with the faces they dress, as a burnt material instance burns its edges; E22 is the same view by day'),
  screen('E30', 'impostor-handover', 'A tree as model and as impostor', 'the Basic Kit\'s Woodland tree from 35 m, left as its model, right as its impostor (its species given an impostor size whose switch lies just short of the camera), the same crop: the impostor\'s colour, shading and outline against the model\'s (no white, no box, no missing trunk), its edge softer at the atlas\'s resolution'),
  screen('E31', 'fog-wake', 'A walker\'s wake in a fog bank', 'Play on the town at low with interactive fog switched on (`&fogInteractive=on`: low runs none by default) and the bench fog body\'s mist made interactive: a walker (a box with the 3D character controller) walked across the bank and stopped, seen by a follow camera low behind it: a lane cleared through the mist from its feet to about its head along its path, the bank\'s top and sides beside the lane untouched; its second angle (from high over the path) kept beside it. A still: the wake moving and filling back are the owner\'s to judge'),
  screen('E32', 'fog-body-house', 'A fog body in a turned house', 'a one-storey house 8 × 6 m on the yard, turned 30°, a fog body (the Mist, 4 × 2 × 3 m) standing in its room as a root object, selected: the pale blue outline of the cells its gas is written into drawn on the house\'s axes (turned with it, not level with the world\'s), through the roof; the Inspector\'s fog body section headed by its lattice line, "Writes: Turned house\'s own cells", and that it stays behind when the house moves'),
  screen('E16', 'wading', 'A walker wading in Play', 'Play on the town with the bench lake laid: a walker (a box with the 3D character controller) walking from the lake\'s west shallows into it, seen by a follow camera: where the water meets it, its ripples and wake, the bed under it, the shore'),
]);

/** What is wrong with a picture list (empty: nothing): ids unique, every entry has its title and its line, every camera and screen known. */
export function pictureListProblems(list: readonly PictureEntry[]): string[] {
  const out: string[] = [];
  const cameras: readonly string[] = [...LIGHT_SHOT_NAMES, ...LIGHT_CHECK_NAMES, ...MANY_LAMP_SHOT_NAMES];
  const seen = new Set<string>();
  const shots = new Set<string>();
  for (const p of list) {
    if (!/^[A-Z][0-9]+$/.test(p.id)) out.push(`${p.id}: an id is a letter and a number`);
    if (seen.has(p.id)) out.push(`${p.id}: the id is taken twice`);
    seen.add(p.id);
    if (p.title.trim() === '') out.push(`${p.id}: no title`);
    if (p.look.trim().length < 20) out.push(`${p.id}: no line of what to look for`);
    // A camera comes once a run (the light volume's runs take lighting cameras again with the volume on).
    const shot = p.kind === 'world' ? `camera ${p.camera}` : `screen ${p.screen}`;
    const key = p.kind === 'world' ? `${shot}${p.arrive !== undefined ? ` at ${p.arrive} s` : ''} in ${p.run}` : shot;
    if (shots.has(key)) out.push(`${p.id}: ${shot} is in the list twice`);
    shots.add(key);
    if (p.kind === 'world') {
      if (!cameras.includes(p.camera)) out.push(`${p.id}: no camera ${p.camera}`);
      if (!(p.run in PICTURE_RUNS)) out.push(`${p.id}: no run ${p.run}`);
      else if (p.arrive !== undefined && !arrivalsOf(p.run).includes(p.arrive)) out.push(`${p.id}: run ${p.run} takes no still at ${p.arrive} s`);
    } else if (!(SCREEN_NAMES as readonly string[]).includes(p.screen)) out.push(`${p.id}: no screen ${p.screen}`);
  }
  return out;
}

/** The world pictures of one run, in the list's order (the cameras its light-shots run is asked for). */
export function camerasOf(list: readonly PictureEntry[], run: PictureRun): LightShotName[] {
  return [...new Set(list.filter((p): p is WorldPicture => p.kind === 'world' && p.run === run).map((p) => p.camera))];
}

/** The seconds after each move a run takes its stills at (its `--arrival-at`; none without `--arrival-shots`). */
export function arrivalsOf(run: PictureRun): number[] {
  const a = PICTURE_RUNS[run] as readonly string[];
  if (!a.includes('--arrival-shots')) return [];
  const i = a.indexOf('--arrival-at');
  return (i >= 0 ? a[i + 1]! : '2,10').split(',').map(Number);
}
