/**
 * The descriptor of what a voxel material's built cells show as they break
 * (`MaterialDef.voxel.damage`, voxel-damage.ts).
 */
import { enm, int, list, num, obj, ref } from './descriptor-builders';
import { DAMAGE_EDGES, VOXEL_DAMAGE_LIMITS as L } from './voxel-damage';

const INTEGRITY = "a built cell's integrity: 15 whole, 0 gone";

export const voxelDamage = obj('damage', 'Breaking', 'What its built cells turn into as they are damaged: cracks, then other voxel materials, then a hole or air and rubble (absent: the cracks and holes of its kit; never with liquid or gas).', [
  int('cracks', 'Cracks from', `Cracks show on it from this integrity down to its first look (${INTEGRITY}), stronger the lower; 0: none (absent: ${L.cracksDefault}). Read with looks.`, { min: 0, max: L.integrityMax }),
  list('looks', 'Breaks into', `What its cells are drawn in as they break, the least broken first, blended into their neighbours as any two voxel materials are: broken concrete with its steel bare, then worse. The cell keeps its own material and mends when its integrity rises.`, obj('*', 'Look', 'One stage of its breaking.', [
    ref('material', 'Material', 'A voxel material of the project, of the construction or terrain use.', 'material', { required: true }),
    int('from', 'From', `The highest integrity that wears it (${INTEGRITY}), below the look before it.`, { required: true, min: L.integrityMin, max: L.integrityMax }),
  ]), { maxItems: L.looksMax }),
  int('hole', 'Hole from', `From this integrity down a cell is not drawn, though it still stands (with a ragged edge: hardly anything is left of it); below the last look's, 0: never (absent: never, so the last look stays until the cell is gone). Read with looks.`, { min: 0, max: L.integrityMax }),
  enm('edge', 'Broken edge', 'How what is left of it ends round a hole: the cells\' own cubes; cut along ragged chunks, with steel bars left in the break or without; or torn thin sheets with a hollow between them, for sheet metal (absent: ragged with looks, square without).', DAMAGE_EDGES, { labels: { square: 'Square cells', ragged: 'Ragged chunks', rebar: 'Ragged chunks with steel bars', sheet: 'Torn thin sheets' } }),
  ref('inside', 'Inside', 'The voxel material the broken faces show, what it is made of, or the backs of torn sheets (absent: its first look, else itself). Read with any edge but square cells.', 'material'),
  obj('rubble', 'Rubble', 'What a hit leaves of a cell it breaks (ctx.voxels.damage; absent: nothing).', [
    ref('material', 'Material', 'The voxel material of the rubble, which lies as ground.', 'material', { required: true }),
    num('share', 'Share', `How much of the broken volume lies there (absent: ${L.rubbleShareDefault}).`, { min: 0, max: 1, step: 0.05 }),
  ]),
]);
