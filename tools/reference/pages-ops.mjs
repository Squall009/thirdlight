/**
 * Reference pages for the command ops: every op the validator accepts
 * (`MUTATION_OPS`) and the voxel world ops (`VOXEL_WORLD_OPS`), its request arguments as the validator's per-op union
 * types them (plus the scene a creating op names, which the workspace reads
 * before the validator) and the content block it writes; and the type pages: the
 * declarations those argument shapes and the descriptors' JSON shapes name.
 */
import { code, fence, page, ref, section, splitPages, table, typeId } from './markdown.mjs';

/** What every voxel world op's section says first: where it applies and what differs from a project op. */
const VOXEL_OP_NOTE =
  'A voxel world op: it rides the same command route and envelope (the editor and MCP send it alike) but changes the voxel world `args.world` ' +
  '(its files under `voxels/<world>/`), not the project: its optional `expectedRevision` is the world\'s revision (a stale one is refused with `revision_conflict`), ' +
  'and the project\'s one `undo` / `redo` take it back and apply it again in order with the scene edits. ' +
  'It answers the world\'s new revision, the changed chunks, the box of cells it can have touched and the derived parts made stale; ' +
  'the connected editor gets the same as a `voxelsChanged` event.';
/** What every structure op's section says first. */
const STRUCTURE_OP_NOTE =
  'A structure op: it rides the same command route and envelope (`expectedRevision` the project\'s) and the backend runs it as a project command on ' +
  'structure objects (`voxelStructure`), writing their voxels with it: the scene edit and the voxel strokes are one undo step. ' +
  'It answers the project result with `voxels` (each world\'s stroke: cells, kept and absorbed overrides, misfits).';
/** What a retired system's op says first (block layers, terrain and level kits were removed; a project's data is kept). */
const RETIRED_OP_NOTE =
  'A retired system\'s op: block layers, heightfield terrain, generated architecture and level kits were removed, and a project that holds their data ' +
  'keeps it as stored ([Retired level systems](../features/migration.md#retired-level-systems)).';
/** What each voxel world op adds to the note: its own refusal when there is nothing to do. */
const VOXEL_OP_REFUSAL = {
  createVoxelWorld: 'A name whose folder is there already (a world or any folder) is refused with `world_exists`; a heightmap start whose image the readers cannot read with `heightmap_unreadable` (its format named); a flat or heightmap start whose material is not a terrain voxel material with `material_not_terrain` (`material_not_found` when no material has that id); a name, height or rectangle out of bounds with `invalid_request`. A `layers` start (`{kind: \'layers\', heightmap, biomes?}`) makes a whole stack from one import: an empty base, the heightmap\'s layer, a biome layer from the colour map `biomes` (placed as the heightmap is unless it gives its own `metresPerPixel` and `origin`; see `importBiomeMap`), the Hand edits layers and the props row; the world opened compiles its biomes\' ground. A colour naming a biome the project lacks is refused with `biome_not_found`; the answer\'s `biomeMap` is the colour report. It takes no `expectedRevision` (a new world starts at revision 0). Its undo removes the folder it wrote and is refused with `world_in_use` while the world holds an edit made after it; its redo writes the same bytes. The editor sends it from a voxel world object\'s **New world…** in the Inspector.',
  importHeightmap: 'A heightmap written into an existing world over the image\'s extent (the same fields as a heightmap start). Into a layered world it sets a heightmap layer instead: the one `layer` names (refused `layer_wrong_kind` unless a heightmap layer), else the stack\'s lowest, else a new one above the base; the compile follows, and its undo sets the stack and the layer\'s grids back. An image the readers cannot read is refused with `heightmap_unreadable`, its format named; a material not a terrain voxel material with `material_not_terrain`; a world no folder holds with `world_not_found`; an image whose every sample is the no-data value with `no_change`; one past the world\'s cells with `invalid_request`; while a Play reads the world with `world_in_play`. Its optional `expectedRevision` is the world\'s. The answer\'s `heightmap` counts what the write held at most (image rows, region files) and wrote (tiles, chunks). One undo step: undo puts the world\'s region files back byte for byte (kept aside in the project\'s cache), redo puts the import\'s back; the world\'s strokes made before are skipped (named) at the next step, as after a rename. The editor sends it from a voxel world object\'s **Import heightmap…** in the Inspector.',
  importBiomeMap: 'A colour map (`image`: PNG, JPEG, WebP or 24/32-bit BMP of the game folder) read into a world\'s biome layer: the one `layer` names (refused `layer_wrong_kind` unless a biome layer), else the stack\'s lowest, else a new one above its highest heightmap layer (a world that is no stack yet becomes one first). Each 1 m sample takes the pixel under its centre; `colours` maps `#rrggbb` to a project biome, a colour no row lists takes the nearest row within `tolerance` (a colour distance, default 32), else no biome (the layer passes there). Placed by `metresPerPixel` and `origin`, the stack\'s lowest heightmap layer\'s when left out. The layer\'s table gains the biomes the rows name; the grids the map no longer reaches go; the world opened again compiles what changed. The answer\'s `biomeMap` reports each row\'s pixels (exact, and `near`: taken within the tolerance), the pixels and commonest colours no row matched, and the samples given a biome. A biome the project lacks is refused with `biome_not_found`, an image the readers cannot read with `heightmap_unreadable`, a colour listed twice with `invalid_request`, while a Play reads the world with `world_in_play`. One undo step on the project\'s line: undo puts the layer\'s grids and the stack back, redo the import\'s.',
  deleteVoxelWorld: 'A world any scene\'s object names (its `voxelWorld`, a structure, a water or fog body) is refused with `world_in_use`, the answer\'s `error.named` listing each (scene, object, component); a name that holds no world with `world_not_found`. It takes no `expectedRevision`. The folder and its far cache are moved aside, not erased: one undo puts them back as they were, byte for byte; redo moves them aside again (skipped and named when a folder of that name was made meanwhile). The answer\'s `moved` is `{from: world, to: null}`. The editor sends it from a voxel world object\'s **Delete a world…** in the Inspector, after a confirm.',
  renameVoxelWorld: 'A new name a folder already holds, or that objects of the scenes name, is refused with `world_exists`; a bad name or the same name with `invalid_request`; a name that holds no world with `world_not_found`. It takes no `expectedRevision`. The folder and its far cache move to the new name and every object naming the world is pointed at it by `setComponent` commands run with it (answered in `scenes`, each on the change feed): one undo step that takes both back, names and files; its redo renames again. The answer\'s `world` is the new name and `moved` `{from, to}`. A world\'s strokes made before still on the undo line are skipped (named) at the next step. The editor sends it from a voxel world object\'s **Rename world…** in the Inspector.',
  editVoxels: 'A stroke that changes no voxel is refused with `no_change`. In a layered world it lands on a sculpt layer (`command.layer`, or the Hand edits layer when it names none), never on the world grid: the stack\'s compile writes the grid after it (inside the command when small, the answer\'s `layers.queued` columns later in batches). A stroke naming a generated layer is refused with `layer_not_manual`, a height or paint layer with `layer_wrong_kind`; a stack holding a layer the compile does not evaluate yet with `layer_not_built`. Any other write a layered world\'s grid would take directly (a water or fog body) is refused with `world_grid_compiled`; a spline writes there through the stack\'s spline layer (the boxes it leaves and takes compiled again, no record kept).',
  rewriteSplines: 'Every spline of the scenes that writes into the world written again by today\'s spline writer, as a changed spline is (one stroke, one undo step on the project\'s line; hand edits kept by the fit rule). Refused with `no_change` when every spline already holds what the writer writes, or none writes into the world. The project\'s Problems name the splines it would change when the project opens (`splines_need_rewriting`).',
  writeKitTestScene: 'A scene written over the same scene changes no voxel and is refused with `no_change`.',
  plantsErase: 'A large plant taken away (the large-plant set\'s overrides, `plants/overrides.json`; its cells leave the prop overlay in the same step): `plant` a generated one\'s candidate key `<dressing>:<species>:<ix>,<iz>` (erased whatever its rules say, until restored) or `+<n>` for an added one (gone). A plant erased already is refused with `no_change`; one the lists do not hold with `plant_not_found`. The editor sends it from the world editor\'s Plants rail (Delete on a picked plant). As a brush, `at` and `radius` (metres, at most 64) in place of `plant`: every plant standing within `radius` across the ground of `at` erased (generated ones by their keys, added ones gone), one step; none there is refused with `no_change`. The Plants rail\'s Clear sends it.',
  plantsMove: 'A large plant stood at `at` (world metres, its foot), turned `yaw` degrees about up, at size `scale`, kept so through every generation of its tile while its candidate stands. A plant moved to where it stands is refused with `no_change`; one the lists do not hold, or erased, with `plant_not_found`. The editor sends it from the Plants rail (a drag of a picked plant\'s foot over the ground, a typed turn or size).',
  plantsAdd: 'A large plant of species `species` of dressing `dressing` added where the rules put none (named `+<n>` by its place among the added). Every add is a change: a plant more. The editor sends it from the Plants rail\'s Add (a click on the ground). As a brush, `radius` (metres, at most 64) in place of `yaw` and `scale`: the species\' own candidates within `radius` of `at` (its density, spacing, size and turn ranges) on ground whose material names `dressing`, its conditions not asked, none within its spacing of a plant of its species or within the larger `clearOthers` of another\'s, each added as one added plant, one step; nothing to add is refused with `no_change`, a species no material grows as large with `invalid_args`. The Plants rail\'s Grow sends it.',
  addVoxelLayer: 'A manual layer (`sculpt`, `height` or `paint`) added to the world\'s layer stack, under `below` (a layer\'s id) or under the props row; it holds nothing, so no compiled cell changes. A world that is no stack yet becomes one first: its region files its base layer, what its splines and bodies wrote taken out of the base, its Hand edits layers (a sculpt and a paint layer, where strokes naming no layer land) made with it. A `biome` layer may be added too, empty (its map painted by the biome brush or filled by `importBiomeMap`), above the stack\'s highest heightmap layer when no `below` is given. Another generated kind is refused with `layer_not_manual`, a stamp layer with `layer_not_built`, an unknown `below` with `layer_not_found`. One undo step: undo takes the layer out again (the world stays a stack), redo adds it again. The answer\'s `layers.layer` is the new layer\'s id.',
  setVoxelLayer: 'A layer of the world\'s stack renamed, or switched on or off (`layer` its id); a biome layer\'s table given `biomes` (project biome ids: those it lacks get the next ids, so the biome brush can paint them; refused `biome_not_found` for a biome the project lacks, `layer_wrong_kind` on another kind; no compiled cell changes). A layer switched that holds anything (or the spline layer, over its splines\' boxes) compiles its regions again; a name changes no cell. The props row (the stamped objects\' overlay, the stack\'s top row) switched off hides the overlay in the editor only: an export always ships it. The base layer is always on (`invalid_args`); an unknown layer is refused with `layer_not_found`, a switch that changes nothing with `no_change`. One undo step on the project\'s line.',
  moveVoxelLayer: 'A layer of the world\'s stack moved under `below` (a layer\'s id; absent: under the props row, the top of what compiles). Order decides who wins where two layers write: the higher one. The base stays at the bottom and the props row at the top (`invalid_args`), as does a layer moved under itself or under the base; an unknown layer or `below` is refused with `layer_not_found`, a move to where it already is with `no_change`. The regions the moved layer holds anything in compile again (in batches when they are many, the answer\'s `layers.queued`). One undo step on the project\'s line.',
  deleteVoxelLayer: 'A manual layer (`sculpt`, `height`, `paint`, `stamp`) taken out of the world\'s stack; its folder is moved aside into the project\'s cache (`cache/voxel-layer-trash/`), so the undo brings it back byte for byte, and the regions it held anything in compile again. The base, the props row and the generated layers are refused with `layer_not_manual`, the stack\'s only sculpt layer (where strokes naming no layer land) with `invalid_args`, an unknown layer with `layer_not_found`. One undo step on the project\'s line; what lies aside is removed by a later backend process.',
  editLayer: 'A column stroke on a layered world\'s height or paint layer (`command.layer`), a biome layer\'s map (`op: \'biome\'`, `biome` an id of the layer\'s table, refused `biome_not_found` otherwise: a 1 m sample takes it where the stroke covers at least half its columns), or a 2D layer\'s mask: the layer\'s grid files change, never a voxel, and the stack\'s compile writes the world grid after it (inside the command when small, the answer\'s `layers.queued` columns later in batches); the answer\'s `layers.samples` counts the samples it changed. No chunk or column cap: a stroke\'s undo is the grid tiles it changed. A generated layer is refused with `layer_not_manual`, a layer of another kind with `layer_wrong_kind` (a voxel stroke, `editVoxels`, edits a sculpt layer), a world that is no stack or an unknown layer with `layer_not_found`, a stack holding a layer the compile does not evaluate yet with `layer_not_built`, a stroke that changes no sample with `no_change`. One undo step: undo writes the tiles back and compiles again (a mask the stroke switched on goes when no file of it is left), redo writes them again.',
  plantsRestore: 'A generated plant\'s erase or move taken back: it stands as its rules make it (an added plant is erased instead). A plant with no erase or move to take back is refused with `no_change`. The editor sends it from the Plants rail\'s Restore.',
};

export function opPages(ops, types, opLists, descriptors, envelope, routing) {
  const writes = new Map();
  for (const b of descriptors.content) for (const op of b.ops) writes.set(op, [...(writes.get(op) ?? []), b.key]);
  const voxelOps = new Set(opLists.voxel);
  const structureOps = new Set(opLists.structure ?? []);
  const retiredEdits = new Set(opLists.retiredEdit ?? []);
  const retiredRemoves = new Set(opLists.retiredRemove ?? []);
  const sorted = [...opLists.project, ...opLists.voxel, ...(opLists.structure ?? [])].sort((a, b) => a.localeCompare(b));

  const opSection = (op) => {
    const o = ops[op];
    const lines = [];
    if (voxelOps.has(op)) {
      if (VOXEL_OP_REFUSAL[op] === undefined) throw new Error(`voxel world op ${op} has no refusal line in the reference`);
      lines.push(`${VOXEL_OP_NOTE} ${VOXEL_OP_REFUSAL[op]}`, '');
    }
    if (structureOps.has(op)) lines.push(`${STRUCTURE_OP_NOTE} Nothing to regenerate is refused with \`no_change\`.`, '');
    if (retiredEdits.has(op)) lines.push(`${RETIRED_OP_NOTE} It would create or change that data, so it is always refused with \`retired_format\`.`, '');
    if (retiredRemoves.has(op)) lines.push(`${RETIRED_OP_NOTE} It removes that data, and passes.`, '');
    const w = writes.get(op);
    if (w !== undefined) lines.push(`Writes: ${w.map((k) => ref(`content-${k}`, code(`content.${k}`))).join(', ')}.`, '');
    lines.push('Arguments (`args`):', '');
    // A named argument type prints whole, its doc comment included; an inline shape as written.
    lines.push(fence(o.argsName !== undefined && types.has(o.argsName) ? types.get(o.argsName).text : o.argsText, 'ts'));
    // The scene a new object goes into is read (and removed) by the workspace before the validator, so its types lack it.
    const routed = routing.SCENE_ROUTED_CREATES[op];
    if (routed !== undefined) lines.push(`Also ${code(`${routing.SCENE_ROUTED_ARG}?: string`)} (read before validation): ${routed}`, '');
    const named = o.types.filter((t) => t !== o.argsName && types.has(t));
    if (named.length > 0) lines.push(`Types: ${named.map((t) => ref(typeId(t), code(t))).join(', ')}.`);
    return section(`op-${op}`, op, lines.join('\n'), { topics: [`op.${op}`] });
  };

  const summary = table(
    ['Op', 'Arguments', 'Writes'],
    sorted.map((op) => [ref(`op-${op}`, code(op)), ops[op].argsName ?? ops[op].argsText.replace(/\s+/g, ' ').slice(0, 120), (writes.get(op) ?? []).map((k) => code(k)).join(', ')]),
  );
  const pages = [
    page('ops.md', 'Command ops', 'Every edit of a project is a command (the one mutation path; the editor and MCP send the same ops). A request names its `op`, the project, the revision it expects and its `args`; the backend validates it strictly (an unknown field is refused) and answers with the new revision and the change, or an error naming the field.', [
      section('op-request', 'The request', `${fence(envelope.request, 'ts')}\nResults:\n\n${fence(envelope.results, 'ts')}`, { topics: ['ops.request'] }),
      section('op-index', 'Every op', summary, { topics: ['ops'] }),
    ]),
  ];
  const letter = (s) => s.id.slice(3, 4).toLowerCase();
  pages.push(...splitPages('ops-detail', 'Command op arguments', 'Each op\'s arguments as the validator types them. The full validation rules for a document value are its descriptor\'s (components and content pages).', sorted.map(opSection), (i, first, last) => ({ stem: `${letter(first)}-${letter(last)}`, title: `${first.title} to ${last.title}` })));

  return pages;
}

export function typePages(types) {
  const typeSections = [...types.keys()]
    .sort((a, b) => a.localeCompare(b))
    .map((name) => section(typeId(name), name, `Declared in ${code(types.get(name).file)}.\n\n${fence(types.get(name).text, 'ts')}`, { level: 3, topics: [`type.${name}`] }));
  return splitPages('types', 'Types', 'The declarations the ops\' arguments and the JSON-valued fields name, as the source declares them (doc comments included).', typeSections, (i, first, last) => ({ stem: `${first.title.charAt(0).toLowerCase()}-${last.title.charAt(0).toLowerCase()}`, title: `${first.title} to ${last.title}` }));
}
