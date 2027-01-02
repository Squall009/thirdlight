/**
 * The voxel surface program as three builds it (WGSL, no GPU):
 * what it reads a pixel and how many texture units it binds, against the
 * lit programs' budget; the grid projection of construction (the program's
 * own math, run on numbers): bands at one height on every wall, floors
 * continuous across chunks and phase wraps, a roof's V up its slope; and
 * the grid store's regions and growth.
 */
import * as THREE from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import { CONSTRUCTION_TILE_METRES, MATERIAL_BITS, SHADER_BORDER_CELLS, SHADER_READ_DEPTH_CELLS, shaderGridSide, VOXEL_SIZE_M, WETNESS_MAX } from '@thirdlight/voxel';

import { fragmentWgslOf, glslRenderer, settle, wgslRenderer } from './test-wgsl';
import { LIGHT_PATH_TEXTURE_UNITS, LIT_TEXTURE_UNITS } from './texture-units';
import { TEXTURE_UNIT_FALLBACK_KEY } from './texture-unit-guard';
import type { VoxelGridRenderer } from './voxel-grid-store';
import { createVoxelSurface, FULL_PATH, VOXEL_OWNER_ATTRIBUTE, VOXEL_SURFACE_KEY, type VoxelSurfacePath } from './voxel-surface';
import { FIXED_NODES_KEY, type FixedNodesTracker } from './observer-refresh';
import type { VoxelSlotValues } from './voxel-material-pool';
import { footprintSquare, gridFrame, gridNormal, gridPhases, gridStep, gridUv, PHASE_CELLS, tileUv, widening, type ProjectionOps } from './voxel-surface-projection';
import { FarFineShade } from './voxel-far-fine-shade';
import { CRACK_TEXELS, engineCrackTexels } from './voxel-crack-texture';
import { occludeeKindOf } from './occludees';
import { culledWhole } from './occlusion-whole';
import { vertexReachOf } from './vertex-reach';

// The layout the voxel package derives for 32³ chunks.
const LAYOUT = { cellMetres: VOXEL_SIZE_M, side: shaderGridSide(32), border: SHADER_BORDER_CELLS, materialBits: MATERIAL_BITS, wetnessMax: WETNESS_MAX, readDepthCells: SHADER_READ_DEPTH_CELLS };

function program(shading: 'blend' | 'flat', bands = false, glsl = false, patterns = true, path?: VoxelSurfacePath): string {
  const surface = createVoxelSurface(LAYOUT, { look: (m) => ({ colour: 0x808080 + m, pattern: m % 4 }), blendMetres: 0.5, shading, bands, patterns });
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1), new THREE.DirectionalLight(0xffffff, 2));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  // As a chunk's geometry carries it (voxel-chunk-view.ts): the owner offset, snorm8x4.
  geo.setAttribute(VOXEL_OWNER_ATTRIBUTE, new THREE.BufferAttribute(new Int8Array(12), 4, true));
  const mesh = new THREE.Mesh(geo, path === undefined ? surface.material : surface.materialFor(path));
  mesh.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
  scene.add(mesh);
  return fragmentWgslOf(glsl ? glslRenderer() : wgslRenderer(), scene, mesh);
}

/** Texture bindings a WGSL fragment program declares. */
const bindings = (wgsl: string): number => (wgsl.match(/:\s*texture_(?:2d|3d|cube|depth)\w*(?:<[^>]*>)?\s*;/g) ?? []).length;
/** Reads of a storage buffer's entries in a WGSL program's text (the material table and the crack maps). */
const bufferReads = (wgsl: string): number => (wgsl.match(/\bnodeUniform\d+\.value\[/g) ?? []).length;
/** Texture reads in a WGSL program's text (every load and sample call). */
const reads = (wgsl: string): number => (wgsl.match(/\btexture(?:Load|Sample\w*)\s*\(/g) ?? []).length;

describe('the voxel surface program', () => {
  it('reads ten grid texels (the eight round the pixel, the one under them for a pixel above its roof, an owned face\'s owner cell), sixteen table entries (the eight cells\' blend distances, the inside of a broken face\'s cell and the two materials\' cover tints among them) and, on a cracked face, four crack entries from the table\'s buffer, six pattern samples a pixel, and binds two textures (the bands: two samples and a texture more)', async () => {
    await settle();
    // Both programs also read three's BRDF table (the standard material's environment term): one read, one binding.
    const flat = program('flat');
    expect(reads(flat)).toBe(1);
    expect(bindings(flat)).toBe(1);
    const blend = program('blend');
    // The crack overlay (a cracked block's faces): the material's crack layer from the table, the four crack entries
    // round the pixel (the crack maps sit in the table's storage buffer, read by index: no texture).
    // An owned face (a roof plane, a wall under or beside a roof) reads its owner cell: one grid texel more. Each of the
    // eight cells' materials says how wide the blend is (the smallest wins): eight table entries. The two materials'
    // ground cover tints (voxel-cover-tint.ts): two entries more. What a broken face shows inside
    // (voxel-surface-damage.ts): one.
    expect(reads(blend) - reads(flat)).toBe(16);
    expect((blend.match(/\btextureLoad\s*\(/g) ?? []).length).toBe(10);
    expect(bufferReads(blend) - bufferReads(flat)).toBe(20);
    // The grid is a 3D texture read at whole 3D texel coordinates (no flip, no transform).
    expect(blend).toMatch(/:\s*texture_3d<f32>\s*;/);
    expect((blend.match(/\btextureLoad\(\s*\w+,\s*vec3<i32>\(/g) ?? []).length).toBe(10);
    expect(bindings(blend) - bindings(flat)).toBe(2);
    // The engine's lit programs keep the light path's units free; the surface's leave room for them.
    expect(bindings(blend) + LIGHT_PATH_TEXTURE_UNITS).toBeLessThanOrEqual(LIT_TEXTURE_UNITS);
    // Every pattern sample (implicit derivatives) is in the program's top-level flow, outside any branch: WGSL's
    // uniformity rules refuse one in a branch that varies per pixel.
    const body = blend.slice(blend.indexOf('@fragment'));
    for (const line of body.split('\n').filter((l) => /\btextureSample\(/.test(l))) expect(line.startsWith('\t') && !line.startsWith('\t\t'), line).toBe(true);
    // The band test texture: a binding and a sample a material more, still in the top-level flow; off, nothing of it.
    const banded = program('blend', true);
    expect(reads(banded) - reads(blend)).toBe(2);
    expect(bindings(banded) - bindings(blend)).toBe(1);
    expect(bindings(banded) + LIGHT_PATH_TEXTURE_UNITS).toBeLessThanOrEqual(LIT_TEXTURE_UNITS);
    const bandBody = banded.slice(banded.indexOf('@fragment'));
    for (const line of bandBody.split('\n').filter((l) => /\btextureSample\(/.test(l))) expect(line.startsWith('\t') && !line.startsWith('\t\t'), line).toBe(true);
  });

  it('keeps a flat program for the texture-unit guard: each pixel\'s materials\' table colours from the grid alone, never white', () => {
    const surface = createVoxelSurface(LAYOUT, { look: (m) => ({ colour: 0x806040 + m, pattern: 0 }), blendMetres: 0.5, patterns: false });
    const fallback = surface.material.userData[TEXTURE_UNIT_FALLBACK_KEY] as THREE.Material;
    expect(fallback.isMaterial).toBe(true);
    // Every path's program shares it (the variants share the surface's userData).
    expect(surface.materialFor({ materials: 1, projection: 'axis' }).userData[TEXTURE_UNIT_FALLBACK_KEY]).toBe(fallback);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xffffff, 0x444444, 1), new THREE.DirectionalLight(0xffffff, 2));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
    const mesh = new THREE.Mesh(geo, fallback);
    mesh.userData[VOXEL_SURFACE_KEY] = surface.objectValues();
    scene.add(mesh);
    const wgsl = fragmentWgslOf(wgslRenderer(), scene, mesh);
    // The grid (its one texture) besides three's BRDF table; the colours from the table's buffer (two materials).
    expect(bindings(wgsl)).toBe(2);
    expect(wgsl).toMatch(/:\s*texture_3d<f32>\s*;/);
    expect(bufferReads(wgsl)).toBeGreaterThanOrEqual(2);
    expect(wgsl).not.toMatch(/texture_2d_array/);
    surface.dispose();
  });

  it('draws texture sets by default: four arrays in place of the pattern array (three full maps and the quarter albedo), four reads of each a material, table entries for both classes\' layers, the side\'s means and height depths, five textures bound, room for the light path and the bands', async () => {
    await settle();
    const flat = program('flat');
    const patterns = program('blend');
    const sets = program('blend', false, false, false);
    // The arrays: (3 full maps + the quarter albedo) × 3 projections × 2 materials, against the patterns' 6. Each slot
    // read is written twice (a whole slot's by its own derivatives, a partial one's widened), one taken a pixel.
    expect(reads(sets) - reads(flat)).toBe(reads(patterns) - reads(flat) - 6 + 2 * 24);
    // Each material's full albedo layers one table load, its normal and ORM layers, its side's mean (drawn while no
    // slot holds it), its height depth, its quarter layer and its side's ORM mean (a set's look without the full class).
    expect(bufferReads(sets) - bufferReads(patterns)).toBe(14);
    expect((sets.match(/\btextureLoad\s*\(/g) ?? []).length).toBe(10);
    // Two slot classes for the albedo: four arrays.
    expect((sets.match(/:\s*texture_2d_array<f32>\s*;/g) ?? []).length).toBe(4);
    expect(bindings(sets) - bindings(flat)).toBe(5);
    // The band test texture draws on construction here too: a binding and a sample a material more, and the light path's
    // units stay free.
    const banded = program('blend', true, false, false);
    expect(reads(banded) - reads(sets)).toBe(2);
    expect(bindings(banded) - bindings(sets)).toBe(1);
    expect(bindings(banded) + LIGHT_PATH_TEXTURE_UNITS).toBeLessThanOrEqual(LIT_TEXTURE_UNITS);
    const body = sets.slice(sets.indexOf('@fragment'));
    for (const line of body.split('\n').filter((l) => /\btextureSample\(/.test(l))) expect(line.startsWith('\t') && !line.startsWith('\t\t'), line).toBe(true);
  });

  it('leaves out what weighs nothing in a pixel: one material as wet all round is the blend as it is, and an axis of a projection that does not show has no read', async () => {
    await settle();
    const sets = program('blend', false, false, false);
    const lines = sets.slice(sets.indexOf('@fragment')).split('\n');
    const depth = (i: number): number => /^\t*/.exec(lines[i]!)![0].length;
    /** The heads of the branches a line sits in, the innermost first. */
    const branches = (at: number): string[] => {
      const out: string[] = [];
      for (let i = at, d = depth(at); i >= 0 && d > 0; i -= 1) {
        if (!lines[i]!.endsWith('{') || depth(i) >= d) continue;
        d = depth(i);
        out.push(lines[i]!.trim());
      }
      return out;
    };
    // Each array's read on an axis sits behind that axis's weight, in both the forms it is written in.
    const taken = lines.flatMap((l, i) => (/\btextureSample(?:Grad|Level)\(/.test(l) ? [i] : []));
    const behind = taken.map((i) => branches(i).flatMap((head) => /^if \( \( (\w+) > 0\.0009765625 \) \) \{$/.exec(head)?.[1] ?? []));
    expect(behind.every((weights) => weights.length === 1)).toBe(true);
    // (The three axes' weights of a class's reads: a material's two classes and the two materials each have their own.)
    expect(new Set(behind.flat()).size).toBeGreaterThanOrEqual(3);
    // The eight cells of the grid are read before; where all of them that are solid are the same, no more is asked of them.
    const alike = lines.findIndex((l) => l.startsWith('\tif (') && (l.match(/ == 0\.0 \)/g) ?? []).length === 8);
    expect(alike).toBeGreaterThan(0);
    const cells = lines.flatMap((l, i) => (/\btextureLoad\(/.test(l) && depth(i) === 1 ? [i] : []));
    expect(cells.filter((i) => i < alike)).toHaveLength(8);
    const end = lines.findIndex((l, i) => i > alike && l === '\t} else {');
    const same = lines.slice(alike + 1, end).join('\n');
    expect(same).not.toMatch(/textureLoad|\.value\[|\bif \(/);
    // Every blend distance is read in the other arm: one of each cell.
    const rest = lines.slice(end, lines.findIndex((l, i) => i > end && l === '\t}'));
    expect(rest.filter((l) => l.includes('.value['))).toHaveLength(8);
  });

  it("draws a texture set's glow × its glow mask, the A of the ORM sample it takes already (on every path)", async () => {
    await settle();
    /** The fourth channel of the third array a program samples (albedo, normal, ORM in the set's order) is read. */
    const ormAlphaRead = (wgsl: string): boolean => {
      const body = wgsl.slice(wgsl.indexOf('@fragment'));
      const samples = [...body.matchAll(/(\w+) = textureSample\w*\(\s*(\w+),/g)];
      const arrays = [...new Set(samples.map((m) => m[2]!))];
      const orm = arrays[2];
      if (orm === undefined) return false;
      // The sampled variables and what is made of them whole (copies, the projections' weighted sum).
      const vars = new Set(samples.filter((m) => m[2] === orm).map((m) => m[1]!));
      for (let grew = true; grew; ) {
        grew = false;
        for (const m of body.matchAll(/(\w+) = ([^;]+);/g)) if (!vars.has(m[1]!) && [...vars].some((v) => new RegExp(`\\b${v}\\b(?!\\.)`).test(m[2]!))) (vars.add(m[1]!), (grew = true));
      }
      return [...vars].some((v) => new RegExp(`\\b${v}\\.w\\b`).test(body));
    };
    expect(ormAlphaRead(program('blend', false, false, false))).toBe(true);
    for (const path of [{ materials: 1, projection: 'blend' }, { materials: 2, projection: 'axis' }, { materials: 1, projection: 'axis' }] as VoxelSurfacePath[]) expect(ormAlphaRead(program('blend', false, false, false, path)), JSON.stringify(path)).toBe(true);
  });

  it('builds a program a draw path: one material reads one set, one projection one read a map (with the picked axis\'s gradients, a whole slot by them untouched), its implicit samples and derivatives in uniform control flow, on WGSL', async () => {
    await settle();
    const samples = (wgsl: string): number => (wgsl.match(/\btextureSample\w*\s*\(/g) ?? []).length;
    const full = program('blend', false, false, false, FULL_PATH);
    expect(full).toBe(program('blend', false, false, false));
    const of = (materials: 1 | 2, projection: 'blend' | 'axis'): string => program('blend', false, false, false, { materials, projection });
    // 4 arrays × 3 projections × 2 materials in the full program; a path drops whole sets or projections.
    const expected: [1 | 2, 'blend' | 'axis', number][] = [[1, 'blend', 12], [2, 'axis', 8], [1, 'axis', 4]];
    // A read by explicit gradients may sit in a branch (one of its two forms taken a pixel); every other sample stays in
    // uniform control flow.
    const grads = (wgsl: string): number => (wgsl.match(/\btextureSampleGrad\s*\(/g) ?? []).length;
    const derivatives = (wgsl: string): number => (wgsl.match(/\b(?:dpdx|dpdy)\w*\(/g) ?? []).length;
    for (const [materials, projection, sets] of expected) {
      const wgsl = of(materials, projection);
      expect(samples(full) - samples(wgsl), `${materials} ${projection}`).toBe(2 * (24 - sets));
      if (projection === 'axis') expect(grads(wgsl)).toBe(2 * sets);
      // A whole slot is read by the pixel's own derivatives, passed untouched (no widening in between).
      expect((wgsl.match(/\btextureSampleGrad\([^;]*, (\w+), (\w+) \);/g) ?? []).length, `${materials} ${projection}`).toBe(sets);
      const body = wgsl.slice(wgsl.indexOf('@fragment'));
      // Implicit samples and derivatives at the function's top level, never in a branch: a derivative where a quad's
      // pixels take different arms (a face edge, where the axis changes) is undefined.
      for (const line of body.split('\n').filter((l) => /\b(?:textureSample(?!Grad)\w*|dpdx\w*|dpdy\w*|fwidth\w*)\(/.test(l))) expect(line.startsWith('\t') && !line.startsWith('\t\t'), line).toBe(true);
      expect((body.match(/\b(?:dpdx|dpdy)\(/g) ?? []).length, `${materials} ${projection}`).toBeGreaterThan(0);
      // They are the point's, as many whatever is read: one of a material's own coordinate jumps on a border, where a
      // quad's pixels draw materials of other tiles, and the read there takes the last mip (specks along the border).
      expect(derivatives(wgsl), `${materials} ${projection}`).toBe(derivatives(full));
    }
  });

  it('reads a set by one slot class a pixel: the full class\'s three maps as before in one arm, the quarter albedo once a projection in the other, every array sample there by gradients or level, no derivative in a branch', async () => {
    await settle();
    for (const path of [{ materials: 1, projection: 'axis' }, { materials: 1, projection: 'blend' }, { materials: 2, projection: 'axis' }] as VoxelSurfacePath[]) {
      const wgsl = program('blend', false, false, false, path);
      const arrays = [...wgsl.matchAll(/(\w+)\s*:\s*texture_2d_array<f32>\s*;/g)].map((m) => m[1]!);
      expect(arrays.length).toBe(4);
      const body = wgsl.slice(wgsl.indexOf('@fragment'));
      const lines = body.split('\n');
      const projections = path.projection === 'axis' ? 1 : 3;
      /** The one-tab if or else whose arm a line sits in (the set's class branch is in the function's top-level flow). */
      const armOf = (at: number): number => {
        for (let i = at; i >= 0; i--) if (/^\t(?:if \(.*\) \{|\} else \{)$/.test(lines[i]!)) return i;
        return -1;
      };
      const byArray = new Map<string, number[]>(arrays.map((a) => [a, []]));
      lines.forEach((l, i) => {
        const m = /\btextureSample\w*\(\s*(\w+),/.exec(l);
        if (m && byArray.has(m[1]!)) {
          // Inside the branch only explicit gradients or a level: a quad's pixels may take different arms.
          expect(l, JSON.stringify(path)).toMatch(/\btextureSample(?:Grad|Level)\(/);
          byArray.get(m[1]!)!.push(i);
        }
      });
      // Each array: one read a projection and material, written in two forms (whole slot, widened), as the full maps are today.
      for (const [a, at] of byArray) expect(at.length, `${a} ${JSON.stringify(path)}`).toBe(2 * projections * path.materials);
      // The quarter array is the one read in the else arms; the three full maps share the if arms.
      const arms = [...byArray.values()].map((at) => new Set(at.map((i) => lines[armOf(i)]!.trim().startsWith('}') ? 'else' : 'if')));
      expect(arms.filter((s) => s.size === 1 && s.has('if')).length, JSON.stringify(path)).toBe(3);
      expect(arms.filter((s) => s.size === 1 && s.has('else')).length, JSON.stringify(path)).toBe(1);
      // Its reads of a second material sit in one more `if`: a pixel that shows none of it reads neither class.
      const quarterDepths = [...byArray.values()].find((at) => at.every((i) => lines[armOf(i)]!.trim().startsWith('}')))!.map((i) => /^\t*/.exec(lines[i]!)![0].length);
      expect(new Set(quarterDepths).size, JSON.stringify(path)).toBe(path.materials);
      for (const l of lines.filter((x) => /\b(?:dpdx|dpdy|fwidth)\w*\(/.test(x))) expect(l.startsWith('\t') && !l.startsWith('\t\t'), l).toBe(true);
    }
  });

  it('lets occlusion culling test every path\'s draw whole: its vertices stay in its geometry\'s bounds', () => {
    const surface = createVoxelSurface(LAYOUT, { look: (m) => ({ colour: 0x808080 + m, pattern: m % 4 }), blendMetres: 0.5 });
    for (const path of [FULL_PATH, { materials: 1, projection: 'axis' }] as VoxelSurfacePath[]) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
      const mesh = new THREE.Mesh(geo, surface.materialFor(path));
      expect(vertexReachOf(mesh)).toBe(0);
      expect(occludeeKindOf(mesh)).toBe('single');
      expect(culledWhole('single')).toBe(true);
    }
    expect(surface.variants).toBe(2);
  });

  it('casts the sun\'s shadow with the faces toward the sun on every path (a wall\'s inner face never shades the floor at its foot)', () => {
    for (const shading of [undefined, 'flat'] as const) {
      const surface = createVoxelSurface(LAYOUT, { look: (m) => ({ colour: 0x808080 + m, pattern: m % 4 }), blendMetres: 0.5, ...(shading === undefined ? {} : { shading }) });
      for (const m of [surface.material, surface.materialFor(FULL_PATH), surface.materialFor({ materials: 1, projection: 'axis' })]) {
        expect(m.side, m.name).toBe(THREE.FrontSide);
        expect(m.shadowSide, m.name).toBe(THREE.FrontSide);
      }
    }
  });

  it('binds the arrays it is given and writes each material\'s wall, floor and ceiling layer into the table (none: −1), and binds the neutral texels again without arrays', () => {
    const slots = (l: readonly [number, number, number]): VoxelSlotValues => ({ layers: { albedo: l, normal: l, orm: l }, quarter: l, means: [null, null, null], ormMeans: [null, null, null] });
    const surface = createVoxelSurface(LAYOUT, { look: () => ({ colour: 0, pattern: 0 }), blendMetres: 0.5 });
    expect(surface.textured).toBe(true);
    expect(surface.tableEntry(7).layers).toEqual([-1, -1, -1]);
    const arr = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4 * 3), 4, 4, 3);
    const uploads = surface.tableUploads;
    surface.setTextures({ albedo: arr }, (m) => (m === 7 ? slots([0, 2, 1]) : null));
    expect(surface.tableEntry(7).layers).toEqual([0, 2, 1]);
    expect(surface.tableEntry(8).layers).toEqual([-1, -1, -1]);
    expect(surface.tableUploads).toBe(uploads + 1);
    expect(arr.anisotropy).toBe(4);
    // Tiles repeat: a loaded KTX2 comes clamped.
    expect([arr.wrapS, arr.wrapT]).toEqual([THREE.RepeatWrapping, THREE.RepeatWrapping]);
    surface.setTextures(null, () => slots([0, 0, 0]));
    expect(surface.tableEntry(7).layers).toEqual([-1, -1, -1]);
    // The debug patterns' program takes no arrays.
    const debug = createVoxelSurface(LAYOUT, { look: () => ({ colour: 0, pattern: 0 }), blendMetres: 0.5, patterns: true });
    expect(debug.textured).toBe(false);
    debug.setTextures({ albedo: arr }, () => slots([0, 0, 0]));
    expect(debug.tableEntry(7).layers).toEqual([-1, -1, -1]);
  });

  it('separates farColourUploads and keptChanged from in-place mip-limit updates', () => {
    const slots = (l: readonly [number, number, number], wallMean: readonly number[] | null = null): VoxelSlotValues => ({
      layers: { albedo: l, normal: l, orm: l },
      quarter: l,
      means: [wallMean, null, null],
      ormMeans: [null, null, null],
    });
    const surface = createVoxelSurface(LAYOUT, { look: () => ({ colour: 0x808080, pattern: 0 }), blendMetres: 0.5 });
    const pieceBase = new MeshStandardNodeMaterial();
    const pieceMat = surface.pieceTint.of(pieceBase);
    const surfTracker = surface.material.userData[FIXED_NODES_KEY] as FixedNodesTracker;
    const pieceTracker = pieceMat.userData[FIXED_NODES_KEY] as FixedNodesTracker;
    const mesh = new THREE.Mesh();
    const cam = new THREE.PerspectiveCamera();
    const sState: unknown[] = [];
    const kState: unknown[] = [];
    const pState: unknown[] = [];
    const pkState: unknown[] = [];
    surfTracker.changed(mesh, sState, cam);
    surfTracker.keptChanged!(mesh, kState, cam);
    pieceTracker.changed(mesh, pState, cam);
    pieceTracker.keptChanged!(mesh, pkState, cam);

    const arr = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 4 * 3), 4, 4, 3);
    const far0 = surface.farColourUploads ?? 0;
    // Initial bind changes bound array texture & wall mean (null -> 1 vs default 1 -> unchanged mean!).
    surface.setTextures({ albedo: arr }, (m) => (m === 7 ? slots([0, 0, 0], [1, 1, 1]) : null));
    expect(surface.farColourUploads).toBe(far0);
    expect(surfTracker.keptChanged!(mesh, kState, cam)).toBe(true);
    expect(pieceTracker.keptChanged!(mesh, pkState, cam)).toBe(false);
    expect(pieceTracker.changed(mesh, pState, cam)).toBe(true);

    // Mip-limit-only update on same array and same wall mean must not bump farColourUploads or keptChanged.
    const far1 = surface.farColourUploads ?? 0;
    surface.setTextures({ albedo: arr }, (m) => (m === 7 ? slots([1024, 1024, 1024], [1, 1, 1]) : null), [7]);
    expect(surface.farColourUploads).toBe(far1);
    expect(surfTracker.keptChanged!(mesh, kState, cam)).toBe(false);
    expect(pieceTracker.keptChanged!(mesh, pkState, cam)).toBe(false);
    expect(surfTracker.changed(mesh, sState, cam)).toBe(true);
    expect(pieceTracker.changed(mesh, pState, cam)).toBe(true);

    // Wall mean change bumps farColourUploads, still no keptChanged (buffer identity unchanged).
    surface.setTextures({ albedo: arr }, (m) => (m === 7 ? slots([1024, 1024, 1024], [0.5, 0.25, 0.75]) : null), [7]);
    expect(surface.farColourUploads).toBe(far1 + 1);
    expect(surfTracker.keptChanged!(mesh, kState, cam)).toBe(false);
    expect(pieceTracker.keptChanged!(mesh, pkState, cam)).toBe(false);

    // Replacing crack layers replaces the GPU buffer and triggers keptChanged on both.
    surface.setCracks([new Uint8Array(CRACK_TEXELS * CRACK_TEXELS)], () => 0);
    expect(surfTracker.keptChanged!(mesh, kState, cam)).toBe(true);
    expect(pieceTracker.keptChanged!(mesh, pkState, cam)).toBe(true);

    arr.dispose();
    surface.dispose();
  });

  it('refuses a material tile that does not divide the phase length (the texture would move where the phase wraps)', () => {
    expect(() => createVoxelSurface(LAYOUT, { look: (m) => ({ colour: 0, pattern: 0, ...(m === 7 ? { constructionTileMetres: 3 } : {}) }), blendMetres: 0.5 })).toThrow(/material 7: a construction tile of 3 m/);
    expect(() => createVoxelSurface(LAYOUT, { look: () => ({ colour: 0, pattern: 0, terrainTileMetres: 8 }), blendMetres: 0.5 })).not.toThrow();
  });
});

const NUM: ProjectionOps<number, boolean> = {
  num: (v) => v,
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
  abs: Math.abs,
  max: Math.max,
  sqrt: Math.sqrt,
  less: (a, b) => a < b,
  pick: (c, a, b) => (c ? a : b),
};

/** A normal as the mesh carries it (snorm8, read back as the view does). */
const snorm = (v: readonly number[]): [number, number, number] => {
  const l = Math.hypot(...v);
  const q = v.map((c) => Math.max(-1, Math.round((c / l) * 127) / 127));
  const m = Math.hypot(...q);
  return [q[0]! / m, q[1]! / m, q[2]! / m];
};

/**
 * The (U, V) the program computes for a world point (metres) on a surface
 * with normal `n`, drawn by the chunk whose corner is cell `corner`: the
 * chunk's phases as the view sets them, plus the point's local position.
 */
function uvAt(world: readonly number[], n: readonly number[], corner: readonly number[]): [number, number] {
  const phase = { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(this, { x, y, z }); } };
  const slope = { ...phase };
  const slope5 = { ...phase };
  gridPhases(corner, VOXEL_SIZE_M, PHASE_CELLS, phase, slope, slope5);
  const local = world.map((w, a) => w - corner[a]! * VOXEL_SIZE_M);
  const p = [phase.x, phase.y, phase.z].map((c, a) => c * VOXEL_SIZE_M + local[a]!) as [number, number, number];
  const ps = [slope.x, slope.y, slope.z].map((c, a) => c + local[a]!) as [number, number, number];
  const ps5 = [slope5.x, slope5.y, slope5.z].map((c, a) => c + local[a]!) as [number, number, number];
  return gridUv(NUM, p, ps, ps5, snorm(n));
}

const T = CONSTRUCTION_TILE_METRES;
/** `v` within the tile, [0, T). */
const inTile = (v: number): number => ((v % T) + T) % T;
/** Two tile coordinates equal (within a 1/1024 m, either side of a tile's edge). */
const sameInTile = (a: number, b: number): boolean => Math.min(Math.abs(inTile(a) - inTile(b)), T - Math.abs(inTile(a) - inTile(b))) < 1 / 1024;
const corner = (cell: readonly number[]): number[] => cell.map((c) => Math.floor(c / 32) * 32);

describe('the grid projection of construction', () => {
  it('lays by a face\'s own normal on walls, floors and both roofs\' slopes, and as on the floor under it where ground covers a built cell, however that tilts', () => {
    const faces = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1], [1, 2, 0], [-1, 2, 0], [0, 2, 1], [0, 2, -1]];
    for (const f of faces) {
      const n = snorm(f);
      expect(gridNormal(NUM, n).map((c, a) => Math.abs(c - n[a]!)).every((d) => d < 1e-9), f.join()).toBe(true);
    }
    // Far from the phase's origin, where a degree of tilt would move V by metres.
    const world = [211.3, 0.4, 187.9];
    const [u, v] = uvAt(world, [0, 1, 0], corner([422, 0, 375]));
    for (const tilt of [[0.02, 1, 0.01], [0.1, 1, -0.3], [-0.5, 1, 0.2], [0.05, 1, 0.8]]) {
      const laid = uvAt(world, gridNormal(NUM, snorm(tilt)), corner([422, 0, 375]));
      expect(sameInTile(laid[0], u) && sameInTile(laid[1], v), tilt.join()).toBe(true);
    }
    expect(gridNormal(NUM, snorm([0.9, 0.2, -0.3])).map((c) => c + 0)).toEqual([1, 0, 0]);
    expect(gridNormal(NUM, snorm([0.2, -0.3, -0.9])).map((c) => c + 0)).toEqual([0, 0, -1]);
  });

  it('knows how far (U, V) move for a step on a wall, a floor and both roofs\' slopes, wherever the face lies', () => {
    for (const f of [[1, 0, 0], [0, 0, -1], [0, 1, 0], [0, -1, 0], [1, 1, 0], [0, 1, -1], [-1, 2, 0], [0, 2, 1]]) {
      const n = snorm(f);
      const { u, v } = gridFrame(NUM, n);
      for (const at of [[3.1, 1.7, 2.9], [211.3, 40.4, 187.9]]) {
        const [cell, step] = [corner(at.map((m) => m * 2)), [0.013 * u[0] - 0.007 * v[0], 0.013 * u[1] - 0.007 * v[1], 0.013 * u[2] - 0.007 * v[2]] as const];
        const [from, to] = [uvAt(at, n, cell), uvAt(at.map((m, a) => m + step[a]!), n, cell)];
        const moved = gridStep(NUM, step, { u, v });
        expect([to[0] - from[0], to[1] - from[1]].map((d, k) => Math.abs(d - moved[k]!)).every((d) => d < 1e-9), f.join()).toBe(true);
        expect(moved.map((d) => Math.round(d * 1e6) / 1e6), f.join()).toEqual([0.013, -0.007]);
      }
    }
  });

  it('lays the crack map with the material\'s 4 m tile: neighbouring cells of a wall read one continuous map, the base texture\'s coordinate, whichever chunk draws them', () => {
    const t = engineCrackTexels();
    const texel = (uv: readonly number[]): [number, number] => uv.map((c) => Math.floor(inTile(c * T) / T * CRACK_TEXELS) % CRACK_TEXELS) as [number, number];
    // A +z wall, four cells side by side straddling a chunk face (x 30 … 34), two rows high.
    const n = [0, 0, 1];
    let cracked = 0;
    for (let row = 0; row < 2; row++) {
      let last: [number, number] | null = null;
      for (let s = 0; s < 4 * 64; s++) {
        // One sample a crack texel along U (0.5 m = 64 texels), from the drawing chunk's phase.
        const cellX = 30 + s / 64;
        const world = [(cellX + 0.5 / 64) * VOXEL_SIZE_M, (5 + row + 0.5) * VOXEL_SIZE_M, 12 * VOXEL_SIZE_M];
        const uv = uvAt(world, n, corner([Math.floor(cellX), 5, 11]));
        const crack = tileUv(NUM, uv, T);
        // The crack map's coordinate is the base texture's (one function, one tile).
        expect(crack).toEqual(tileUv(NUM, uv, CONSTRUCTION_TILE_METRES));
        const at = texel(crack);
        // Continuous: one texel on from the last sample, across cell lines and the chunk face alike (no restart a cell).
        if (last !== null) {
          expect((at[0] - last[0] + CRACK_TEXELS) % CRACK_TEXELS, `U step at cell ${cellX.toFixed(3)}`).toBe(1);
          expect(at[1], `V at cell ${cellX.toFixed(3)}`).toBe(last[1]);
        }
        if (t[at[1] * CRACK_TEXELS + at[0]]! > 0) cracked++;
        last = at;
      }
    }
    expect(cracked).toBeGreaterThan(0);
    // The four cells' samples are 256 distinct texels a row: no 0.5 m copy repeats.
    const rowTexels = new Set<number>();
    for (let s = 0; s < 4 * 64; s++) {
      const world = [(30 + (s + 0.5) / 64) * VOXEL_SIZE_M, 5.5 * VOXEL_SIZE_M, 12 * VOXEL_SIZE_M];
      const [u] = texel(tileUv(NUM, uvAt(world, n, corner([Math.floor(30 + s / 64), 5, 11])), T));
      rowTexels.add(u);
    }
    expect(rowTexels.size).toBe(4 * 64);
  });

  it('puts a band at the same world height on every wall: any chunk, level, side or phase wrap', () => {
    // Walls facing each way, in chunks far apart (one past a phase wrap at 1,024 cells, one kilometres out, one below 0).
    const walls: Array<{ at: number[]; n: number[] }> = [
      { at: [3.25, 1.7, 10], n: [0, 0, 1] },
      { at: [700.5, 1.7, -3], n: [0, 0, -1] },
      { at: [511.9, 1.7, 40.2], n: [1, 0, 0] },
      { at: [-4000.25, 1.7, 9000.75], n: [-1, 0, 0] },
    ];
    for (const lift of [0, 4, 8, -12]) {
      for (const w of walls) {
        const at = [w.at[0]!, w.at[1]! + lift, w.at[2]!];
        const [, v] = uvAt(at, w.n, corner(at.map((m) => Math.floor(m / VOXEL_SIZE_M))));
        // V is the world height within the tile: 1.7 m at every wall, every storey of 4 m.
        expect(sameInTile(v, 1.7), `${at.join(',')} n ${w.n.join(',')}: v ${v}`).toBe(true);
      }
    }
    // A wall's U runs along it to the right seen from outside, by the metre.
    const u = (x: number, z: number, n: number[]): number => uvAt([x, 1, z], n, corner([Math.floor(x / VOXEL_SIZE_M), 2, Math.floor(z / VOXEL_SIZE_M)]))[0];
    expect(u(3.5, 10, [0, 0, 1]) - u(3, 10, [0, 0, 1])).toBeCloseTo(0.5, 5);
    expect(u(3.5, 10, [0, 0, -1]) - u(3, 10, [0, 0, -1])).toBeCloseTo(-0.5, 5);
    expect(u(5, 10.5, [1, 0, 0]) - u(5, 10, [1, 0, 0])).toBeCloseTo(-0.5, 5);
    expect(u(5, 10.5, [-1, 0, 0]) - u(5, 10, [-1, 0, 0])).toBeCloseTo(0.5, 5);
  });

  it('runs a floor on across chunk faces and phase wraps: the same point gives the same (U, V) from either chunk', () => {
    // Points on chunk faces (x = 16 m, z = 512 m: the phase wrap at 1,024 cells): drawn by the chunk on either side.
    for (const at of [[16, 2, 5.25], [7.3, 2, 512], [512, -6, 512], [-16, 30, -1.75]]) {
      const cell = at.map((m) => m / VOXEL_SIZE_M);
      const sides = [corner(cell.map((c) => c - 1e-6)), corner(cell.map((c) => c + 1e-6))];
      for (const n of [[0, 1, 0], [0, -1, 0]]) {
        const [a, b] = sides.map((c) => uvAt(at, n, c));
        expect(sameInTile(a![0], b![0]) && sameInTile(a![1], b![1]), `${at.join(',')} n ${n.join(',')}: ${a} vs ${b}`).toBe(true);
      }
      // U along x, V along −z on a floor (x and z under a ceiling), by the metre.
      const [u0, v0] = uvAt(at, [0, 1, 0], sides[1]!);
      const [u1, v1] = uvAt([at[0]! + 0.25, at[1]!, at[2]! + 0.25], [0, 1, 0], sides[1]!);
      expect([u1 - u0, v1 - v0].map((d) => Math.round(d * 1e6) / 1e6)).toEqual([0.25, -0.25]);
    }
  });

  it("maps a roof plane along its slope: V the distance up it, the same along the eave (a band parallel to the eave), continuous where the phase wraps", () => {
    // A 45° plane facing +z and up (it rises toward −z), as the roof mesher's snorm8 normal; one facing −x (a hip's
    // other side); a 1:2 plane facing +z (rising toward −z, half a cell a cell) and one facing −x.
    for (const [n, along, up] of [
      [[0, 1, 1], [1, 0, 0], [0, 1, -1]],
      [[-1, 1, 0], [0, 0, 1], [1, 1, 0]],
      [[0, 2, 1], [1, 0, 0], [0, 1, -2]],
      [[-1, 2, 0], [0, 0, 1], [2, 1, 0]],
    ] as const) {
      const base = [100.25, 20.5, 37.75];
      const len = Math.hypot(...up);
      const at = (s: number, t: number): number[] => base.map((b, a) => b + along[a]! * s + (up[a]! / len) * t);
      const uv = (p: number[]): [number, number] => uvAt(p, n, corner(p.map((m) => Math.floor(m / VOXEL_SIZE_M))));
      const [u0, v0] = uv(at(0, 0));
      // Along the eave (level, across chunk faces): V the same, U the metres along it.
      for (const s of [0.5, 3, 17.25]) {
        const [u, v] = uv(at(s, 0));
        expect(v - v0, `along ${s}`).toBeCloseTo(0, 2);
        expect(u - u0, `along ${s}`).toBeCloseTo(s, 4);
      }
      // Up the slope: V the distance along it (within the snorm8 normal's tilt).
      for (const t of [0.5, 2, 5.5]) expect(uv(at(0, t))[1] - v0, `up ${t}`).toBeCloseTo(t, 2);
    }
    // Where the plain phase wraps (z = 512 m, x = 512 m), the slope's V from either chunk is the same point of the
    // tile, at 45° and at 1:2.
    for (const n of [[0, 1, 1], [0, 2, 1], [2, 1, 0].map((c, a) => (a === 1 ? 2 : a === 0 ? -1 : 0))]) {
      for (const at of [[3, 40.5, 512], [512, 40.5, 30], [512, 512, 512]]) {
        const cell = at.map((m) => m / VOXEL_SIZE_M);
        const [a, b] = [corner(cell.map((c) => c - 1e-6)), corner(cell.map((c) => c + 1e-6))].map((c) => uvAt(at, n, c));
        expect(sameInTile(a![1], b![1]) && sameInTile(a![0], b![0]), `${at.join(',')} n ${n.join(',')}: ${a} vs ${b}`).toBe(true);
      }
    }
  });
});

describe('the level a read goes by', () => {
  it('is that of the short axis of what a pixel covers, or of the long one over the anisotropy, however both lie to the picture', () => {
    const turned = (a: number, [x, y]: readonly [number, number]): [number, number] => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
    for (const [long, short] of [[1, 1], [2, 1], [3.9, 1], [4.1, 1], [40, 1], [0.03, 0.02]] as const) {
      for (let i = 0; i < 12; i += 1) {
        for (let k = 0; k < 12; k += 1) {
          // A pixel's square, turned, stretched along two axes, and turned again.
          const [inPicture, inTexture] = [(i * Math.PI) / 12, (k * Math.PI) / 12];
          const step = (d: readonly [number, number]): [number, number] => {
            const [x, y] = turned(inPicture, d);
            return turned(inTexture, [x * long, y * short]);
          };
          const level = Math.sqrt(footprintSquare(NUM, step([1, 0]), step([0, 1]), 4));
          expect(level / Math.max(short, long / 4), `${long} × ${short}, ${i}, ${k}`).toBeCloseTo(1, 6);
        }
      }
    }
  });

  it('is its own as far as the slot holds what it reads, and else a little coarser than the finest that is there', () => {
    for (const limit of [0, 1, 2, 5]) {
      for (const level of [-4, -0.1, 0, 0.9, 1, 1.12, 1.13, 1.9, 2, 2.12, 2.13, 3, 5.1, 5.13, 9]) {
        const wider = widening(NUM, 2 ** level, 2 ** limit);
        if (limit === 0 || level > limit + 1 / 8) expect(wider, `${level} of ${limit}`).toBe(1);
        else expect(level + Math.log2(wider), `${level} of ${limit}`).toBeCloseTo(limit + 1 / 8, 6);
      }
    }
  });
});

describe('the far shade\'s projection of fine bricks', () => {
  it('reads a fine brick\'s textures where the near surface reads them: the same (U, V) in the tile at a world point, from the floating origin\'s phase as from the chunk\'s, any origin, root or view', () => {
    const surface = createVoxelSurface(LAYOUT, { look: (m) => ({ colour: 0x808080 + m, pattern: 0 }), blendMetres: 0.25 });
    const shade = new FarFineShade(surface, null as never, 'albedo', null as never);
    // The far view's root at the world's origin cell less the floating origin (its cells' world place), a camera anywhere.
    for (const origin of [[0, 0, 0], [2048, 64, -1024], [-96, 0, 1056], [16384, 3200, -16384]]) {
      const root = new THREE.Group();
      root.position.set(0.7, -3.25, 12.5);
      root.updateMatrixWorld(true);
      const camera = new THREE.PerspectiveCamera();
      camera.position.set(40.5, 22, -13);
      camera.lookAt(10, 0, 50);
      camera.updateMatrixWorld(true);
      shade.frame(camera, root, { origin: { x: origin[0]!, y: origin[1]!, z: origin[2]! } } as never);
      for (const [cell, n] of [[[origin[0]! + 70.25, origin[1]! + 9.5, origin[2]! + 200.75], [0, 0, 1]], [[origin[0]! - 300.5, origin[1]! + 3, origin[2]! + 77.25], [1, 0, 0]], [[origin[0]! + 1030, origin[1]! + 41, origin[2]! - 9.5], [0, 1, 0]], [[origin[0]! + 15, origin[1]! + 2.5, origin[2]! + 15], [0, 1, 1]]] as const) {
        // The point's world metres as the chunk view sees them, its place in the root's frame, and seen from the camera.
        const world = cell.map((c) => c * VOXEL_SIZE_M);
        const local = new THREE.Vector3(...cell.map((c, a) => (c - origin[a]!) * VOXEL_SIZE_M));
        const view = local.clone().applyMatrix4(root.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
        const at = shade.pointAt(view);
        const len = Math.hypot(...n);
        const unit = n.map((c) => c / len) as [number, number, number];
        const far = gridUv(NUM, at.p.toArray(), at.ps.toArray(), at.ps5.toArray(), unit);
        const near = uvAt(world, unit, corner(cell.map((c) => Math.floor(c))));
        expect(sameInTile(far[0], near[0]) && sameInTile(far[1], near[1]), `origin ${origin.join(',')} cell ${cell.join(',')}: ${far} vs ${near}`).toBe(true);
        // Terrain's triplanar reads world metres from the plain phase: the same within the 2 m tile.
        const p = [0, 1, 2].map((a) => at.p.getComponent(a));
        const chunk = corner(cell.map((c) => Math.floor(c)));
        const phase = { x: 0, y: 0, z: 0, set(x: number, y: number, z: number) { Object.assign(this, { x, y, z }); } };
        gridPhases(chunk, VOXEL_SIZE_M, PHASE_CELLS, phase, { set: () => undefined }, { set: () => undefined });
        const nearP = [phase.x, phase.y, phase.z].map((c, a) => c * VOXEL_SIZE_M + world[a]! - chunk[a]! * VOXEL_SIZE_M);
        for (let a = 0; a < 3; a++) expect(((p[a]! - nearP[a]!) / 2 % 1 + 1) % 1 < 1e-6 || ((p[a]! - nearP[a]!) / 2 % 1 + 1) % 1 > 1 - 1e-6, `terrain ${a}`).toBe(true);
      }
    }
  });
});

describe('the shader grid store', () => {
  /** A renderer that records region uploads and copies (the WebGL 2 path: a copy from a fresh data texture). */
  function recorder(): VoxelGridRenderer & { copies: Array<{ at: THREE.Vector3 | null; box: THREE.Box3 | null }>; uploads: THREE.Vector3[] } {
    const copies: Array<{ at: THREE.Vector3 | null; box: THREE.Box3 | null }> = [];
    const uploads: THREE.Vector3[] = [];
    return {
      copies,
      uploads,
      backend: { isWebGLBackend: true, get: () => ({}), copyTextureToTexture: (_src, _dst, _r, at) => void uploads.push(at.clone()) },
      initTexture: () => undefined,
      copyTextureToTexture: (_src, _dst, box, at) => void copies.push({ at, box }),
    };
  }

  it('hands out side³ regions, uploads each on its own, and grows a quarter at a time by a GPU copy keeping every region in place', () => {
    const surface = createVoxelSurface(LAYOUT, { look: () => ({ colour: 0, pattern: 0 }), blendMetres: 0.5 });
    const g = surface.grids;
    const r = recorder();
    const at = [];
    for (let k = 0; k < 64; k++) at.push(g.allocate(r));
    expect(new Set(at.map((v) => v.toArray().join())).size).toBe(64);
    expect(at.every((v) => v.x % 34 === 0 && v.y % 34 === 0 && v.z % 34 === 0)).toBe(true);
    expect(g.gpuBytes).toBe(64 * 34 ** 3 * 2);
    expect(r.copies).toHaveLength(0);
    const first = g.texture;
    // The 65th region grows the texture: the old regions are copied to the same place.
    at.push(g.allocate(r));
    expect(g.texture).not.toBe(first);
    expect(r.copies).toHaveLength(1);
    expect(r.copies[0]!.box!.max.toArray()).toEqual([136, 136, 136]);
    expect(r.copies[0]!.at!.toArray()).toEqual([0, 0, 0]);
    expect(g.gpuBytes).toBe(80 * 34 ** 3 * 2);
    expect(new Set(at.map((v) => v.toArray().join())).size).toBe(65);
    g.upload(r, at[64]!, new Uint16Array(34 ** 3));
    expect(r.uploads.map((v) => v.toArray())).toEqual([at[64]!.toArray()]);
    expect(g.uploadedBytes).toBe(34 ** 3 * 2);
    g.release(at[3]!);
    expect(g.count).toBe(64);
    expect(g.allocate(r).equals(at[3]!)).toBe(true);
  });
});
