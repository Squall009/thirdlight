/**
 * One small room with everything of a finished export that can be drawn, for the list of its shaders: nothing of a
 * level is loaded and nothing is played.
 *
 * The export says all there is: its scenes' and prefabs' objects, its models, materials and effects. What a shader
 * follows of an object is not how large, where or how bright it is but which parts it has, so of all objects that
 * differ in numbers alone one is shown. Each stands there several times alike and once by itself, near and far, as
 * the engine draws those by different shaders.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Components that draw nothing by themselves, or that would have the room do something. */
const QUIET = new Set(['transform', 'behavior', 'controller', 'health', 'interactor', 'playerSpawn', 'folder', 'audioSource', 'collider', 'prefab', 'windZone', 'netObject', 'netTransform', 'physicsBody', 'socketAttach', 'virtualCamera', 'voxelWorld', 'waterBody', 'instances']);
/** Metres between two things, and how many stand in a row. */
const [GAP, ROW] = [1.8, 36];
/** Metres to what is far away. */
const FAR = [35, 60];
/** Metres above a level's ground, or above its water. */
const [HIGH, LOW] = [60, 12];
const EYE = 'camera-000001';
/** Each thing: metres to the side, and how large. Alike ones are drawn together, the others each by itself. */
const PLACES = [[0, 1], [0.4, 1], [0.8, 1], [1.3, 0.3], [1.6, 0.08]];

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** What a page checks a manifest by (`manifestBuildIdInputV5` in packages/project-model): itself without this. */
export const buildIdOf = ({ buildId: _b, ...manifest }) => sha256(`${JSON.stringify(manifest, null, 2)}\n`);
const still = { position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] };

/** A value without its numbers but whether there is any: two things alike in this are drawn by the same shaders. */
export function shapeOf(value) {
  if (typeof value === 'number') return value === 0 ? 0 : 1;
  if (Array.isArray(value)) return value.length > 0 && value.every((v) => typeof v === 'number') ? value.length : value.map(shapeOf);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, shapeOf(value[k])]));
  return typeof value === 'string' && value.startsWith('#') ? '#' : value;
}
const key = (value) => JSON.stringify(shapeOf(value));

/** The fewest of `all` that have everything all of them have (`of`: what one has). */
export function fewest(all, of) {
  const left = all.map((x) => [x, new Set(of(x))]);
  const seen = new Set();
  const out = [];
  for (;;) {
    let [best, most] = [null, 0];
    for (const o of left) {
      let n = 0;
      for (const k of o[1]) if (!seen.has(k)) n += 1;
      if (n > most) [best, most] = [o, n];
    }
    if (best === null) return out;
    out.push(best[0]);
    for (const k of best[1]) seen.add(k);
  }
}

/** What each piece of a model file draws: its materials as shaders tell them apart, and what its meshes have. */
function drawsOf(bytes) {
  const gltf = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString());
  const parts = new Map();
  const below = (i) => {
    const node = gltf.nodes[i];
    const own = (gltf.meshes?.[node.mesh]?.primitives ?? []).map((p) => {
      const m = gltf.materials?.[p.material] ?? {};
      return key({ slot: m.name ?? '', m: { ...m, name: undefined }, bones: node.skin === undefined ? '' : String(gltf.skins[node.skin].joints.length), has: Object.entries(p.attributes).map(([name, a]) => `${name} ${gltf.accessors[a].componentType} ${gltf.accessors[a].type}`).sort().join(), morphs: p.targets !== undefined });
    });
    return [...own, ...(node.children ?? []).flatMap(below)];
  };
  for (const [i, n] of gltf.nodes.entries()) {
    const name = n.name ?? '';
    if (/_COL(_|$)/.test(name)) continue;
    const [, piece, level = '0'] = /^(.*?)(?:_LOD(\d+))?$/.exec(name);
    parts.set(piece, [...(parts.get(piece) ?? []), ...below(i).map((draws) => ({ draws, level: Number(level) }))]);
  }
  return { pieces: [...parts.keys()], of: (piece) => (piece === undefined ? [...parts.values()].flat() : parts.get(piece) ?? []) };
}

/** A block world without what is built in it: which layers it has. */
const layersOf = (value) => (value === null || typeof value !== 'object' ? value : Array.isArray(value) ? value.length > 0 : Object.fromEntries(Object.entries(value).filter(([k]) => !BUILT.has(k)).map(([k, v]) => [k, layersOf(v)])));
const BUILT = new Set(['worldId', 'revision', 'digest', 'byteLength', 'plants', 'world']);

/** What a list says it has the shaders of: one kind in few letters. */
const short = (kind) => sha256(kind).slice(0, 16);
/** To be raised when the rooms show something in another way: a list then has all of a game shown again. */
const ROOMS = 1;

/** The components of `entities` (a scene's, a prefab's). What hangs on something in the player's hands is drawn with it: it has its `viewAttach`. */
export function handed(entities) {
  const byId = new Map(entities.map((e) => [e.id, e]));
  const holder = (e, steps = 0) => (e === undefined || steps > 64 ? undefined : e.components.viewAttach ?? holder(byId.get(e.components.socketAttach?.target ?? e.parentId), steps + 1));
  return entities.map((e) => { const viewAttach = holder(e); return viewAttach === undefined || e.components.model === undefined ? e.components : { ...e.components, viewAttach }; });
}

/**
 * What a script may hang on something in the player's hands (a sight on a gun), as it is drawn there: the models that lie
 * in the same light layers as something held, where a game has given those layers of their own.
 */
export function handedLater(shown) {
  const holders = new Map(shown.filter((c) => c.viewAttach !== undefined && c.model.lightLayers !== undefined).map((c) => [c.model.lightLayers, c.viewAttach]));
  return shown.filter((c) => c.viewAttach === undefined && holders.has(c.model.lightLayers)).map((c) => ({ ...c, viewAttach: holders.get(c.model.lightLayers) }));
}

/**
 * Reads the export in `folder`. Answers its rooms: each the files to serve in place of the export's own.
 *
 * `seen`: what was shown before, as an earlier answer's `kinds` says it. Only the rest is shown then, and there are no
 * rooms where there is no rest. All of it is shown again in another `light` (the scenes' environments and lamps, the
 * block worlds and the water), as every shader follows from that.
 */
export function survey(folder, seen = null) {
  const bytes = (path) => readFileSync(join(folder, path));
  const json = (path) => JSON.parse(bytes(path).toString());
  const manifest = json('manifest.json');
  const catalog = json(manifest.catalog.path);
  const files = (name) => catalog.files.filter((f) => f.key === name).map((f) => json(f.path));
  const list = (name) => files(name).flat();
  const scenes = catalog.scenes.map((row) => ({ row, doc: json(row.path), needs: json(row.dependencies.path) }));
  const needs = new Map([...list('dependencies'), ...scenes.flatMap((s) => s.needs)].map((d) => [d.assetId, d]));
  const materials = new Map(list('materials').map((m) => [m.materialId, m]));
  const spawned = list('prefabs').flatMap((p) => p.entities);
  const models = new Map();
  const drawn = (asset) => {
    if (!models.has(asset)) models.set(asset, drawsOf(bytes(needs.get(asset).path)));
    return models.get(asset);
  };
  /** A material as its shader tells it apart. */
  const look = (id) => { const { materialId: _i, name: _n, physical: _p, textures, ...m } = materials.get(id) ?? { textures: {} }; return key({ ...m, textures: Object.keys(textures).sort() }); };
  const worn = (c) => Object.fromEntries(Object.entries(c.materials ?? {}).map(([slot, id]) => [slot, look(id)]));

  const base = scenes.reduce((a, b) => (b.doc.entities.length > a.doc.entities.length ? b : a));
  const { environment } = base.doc;
  const surroundings = base.doc.entities.map((e) => e.components).filter((c) => c.voxelWorld ?? c.waterBody).map(({ voxelWorld, waterBody }) => ({ voxelWorld, waterBody }));
  // Each kind of lamp is in the shader of whatever it shines on.
  const lamps = [...new Set([...scenes.flatMap((s) => s.doc.entities), ...spawned].flatMap((e) => (e.components.light === undefined ? [] : [key(e.components.light)])))].sort();
  const light = short(key([ROOMS, scenes.map((s) => s.doc.environment), lamps, surroundings, ['environment', 'voxelKits', 'voxelMaterialMaps'].map(files), list('voxelWorlds').map(layersOf)]));
  const known = new Set(seen?.light === light ? seen.kinds : []);
  const kinds = new Set();
  /** Those of `of` that were not shown before. */
  const fresh = (of) => of.filter((kind) => { const k = short(kind); kinds.add(k); return !known.has(k); });

  const all = [...scenes.map((s) => s.doc.entities), ...list('prefabs').map((p) => p.entities)].flatMap(handed);
  const there = (c) => c.model === undefined || needs.has(c.model.asset?.assetId);
  // Models: what the scenes and prefabs have, and each piece of each model there is (block kits, plants, what a script puts there).
  const modelDraws = (c, level) => {
    const { asset, piece, ...how } = c.model;
    const { lod: _lod, buffer: _buffer, springs, ...ways } = how;
    const rest = key({ ways, springs: springs !== undefined, held: c.viewAttach !== undefined, animated: c.animator !== undefined, worn: worn(c) });
    return drawn(asset.assetId).of(asset.piece ?? piece).filter((d) => level === undefined || d.level === level).map((d) => `${d.draws} ${rest}`);
  };
  // A model that is far away is a coarser one, which can have less to it: each is shown by itself, wherever it stands.
  const levelsOf = ({ asset, piece }) => Math.max(0, ...drawn(asset.assetId).of(asset.piece ?? piece).map((d) => d.level));
  const each = (c) => { const top = levelsOf(c.model); return top === 0 ? [{ c }] : Array.from({ length: top + 1 }, (_, level) => ({ c: { ...c, model: { ...c.model, lod: { screenSizes: Array.from({ length: top }, (_, i) => (i < level ? 1 - i * 0.001 : 0.01 - i * 0.001)) } } }, level })); };
  const shown = all.filter((c) => c.model !== undefined && there(c)).map((c) => ({ model: c.model, ...(c.viewAttach ? { viewAttach: c.viewAttach } : {}), ...(c.materials ? { materials: c.materials } : {}), ...(c.animator ? { animator: c.animator } : {}) }));
  const bare = [...needs.values()].filter((d) => d.kind === 'model').flatMap((d) => { const p = drawn(d.assetId).pieces; return p.length < 2 ? [{ model: { asset: { assetId: d.assetId } } }] : p.map((piece) => ({ model: { asset: { assetId: d.assetId }, piece } })); });
  const things = fewest([...shown, ...handedLater(shown), ...bare].flatMap(each), ({ c, level }) => fresh(modelDraws(c, level))).map(({ c }) => c);
  // Every material there is, on a box: a script can put any of them on anything.
  const boxes = [...new Map([...materials.values()].filter((m) => m.shader !== 'decal').map((m) => [look(m.materialId), m])).entries()].filter(([kind]) => fresh([`box ${kind}`]).length > 0).map(([, m]) => m)
    .map((m) => ({ box: { size: [0.4, 0.4, 0.4], material: { color: '#b0b0b0' } }, materials: { '*': m.materialId } }));
  // And whatever else draws, one of each kind. All of them stand in every room, new or not: a lamp or a sun among them is in
  // the shader of whatever it shines on.
  const others = [...new Map(all.filter((c) => c.model === undefined && c.box === undefined && c.effect === undefined && Object.keys(c).some((k) => !QUIET.has(k) && k !== 'materials' && k !== 'animator'))
    .map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => !QUIET.has(k)))).map((c) => [key({ ...c, worn: worn(c), ...(c.decal ? { decal: look(c.decal.material) } : {}), materials: undefined }), c])).entries()];
  let news = others.filter(([kind]) => fresh([`other ${kind}`]).length > 0).length;
  const copied = all.filter((c) => c.instances !== undefined && there({ model: c.instances }));
  const copies = (c) => modelDraws({ ...c, model: c.instances });
  // Two sets of each file: the engine joins the draws of different ones that wear the same.
  const once = fewest(copied, (c) => fresh(copies(c).map((kind) => `copies ${kind}`)));
  const sets = once.flatMap((c) => [c, copied.find((o) => o.instances.asset.assetId === c.instances.asset.assetId && o.instances.asset.piece !== c.instances.asset.piece && copies(o).some((d) => copies(c).includes(d))) ?? c]);
  // An effect starts when a script says so.
  const named = new Map([...materials, ...list('effects').map((e) => [e.effectId, e]), ...list('animators').map((a) => [a.controllerId, a])]);
  /** What the models named in a value draw: a file that was made anew keeps its name. */
  const draws = (value) => { const out = new Set(); JSON.stringify(value, (_k, v) => { if (needs.get(v)?.kind === 'model') drawn(v).of().forEach((d) => out.add(d.draws)); return v; }); return [...out].sort().join(); };
  const parts = ({ effectId: _i, name: _n, ...e }) => JSON.stringify(shapeOf(e), (_k, v) => (materials.has(v) ? look(v) : v));
  const effects = list('effects').filter((e) => fresh([`effect ${parts(e)} ${draws(e)}`]).length > 0).map(({ effectId }) => ({ effect: { effectId } }));
  news += effects.length;
  const grown = list('dressings').flatMap((d) => d.species.map((s, species) => ({ dressing: d.dressingId, species, kind: `plant ${key(s)} ${draws(s)}` }))).filter((p) => fresh([p.kind]).length > 0);

  const start = scenes.find((s) => s.row.start) ?? scenes[0];
  const eye = base.doc.entities.map((e) => e.components.virtualCamera).filter((c) => c !== undefined);
  const head = json('scene.json');
  /** The export with `of` as all it starts with, in the light of `look`. `out`: more files; `plants`, `buffers`: what of the catalog is another. */
  const room = (of, look, { out = new Map(), plants, buffers = [] } = {}) => {
    const add = (b) => { const digest = sha256(b); const path = `content/sha256/${digest}`; out.set(path, b); return { path, digest, byteLength: b.length }; };
    const content = (value) => add(Buffer.from(`${JSON.stringify(value)}\n`));
    // The files it needs: any asset named in it, and in what that names.
    const used = new Set();
    const visit = (value) => {
      if (typeof value === 'string') {
        if (used.has(value)) return;
        if (needs.has(value) || named.has(value)) used.add(value);
        if (needs.has(value)) visit(needs.get(value));
        if (named.has(value)) visit(named.get(value));
      } else if (value !== null && typeof value === 'object') Object.values(value).forEach(visit);
    };
    visit([of, look ?? {}, start.needs, plants === undefined ? [] : list('dressings')]);
    const doc = Buffer.from(JSON.stringify({ ...head, ...(look !== undefined ? { environment: look } : {}), entities: of }));
    const digest = sha256(doc);
    out.set('scene.json', doc);
    out.set(start.row.path, doc);
    const rows = catalog.scenes.map((row) => (row !== start.row ? row : { ...row, digest, byteLength: doc.length, dependencies: content([...needs.values()].filter((d) => used.has(d.assetId))) }));
    let held = false;
    const blocks = catalog.files.flatMap((f) => {
      if (f.key === 'voxelWorlds' && plants !== undefined) return [{ key: f.key, ...content(json(f.path).map((w) => (w.plants === undefined ? w : { ...w, plants }))) }];
      if (f.key !== 'buffers' || buffers.length === 0) return [f];
      if (held) return [];
      held = true;
      return [{ key: f.key, ...content([...new Map([...list('buffers'), ...buffers].map((r) => [r.digest, r])).values()].sort((x, y) => (x.digest < y.digest ? -1 : 1))) }];
    });
    const own = { ...manifest, sceneDigest: digest, catalog: content({ ...catalog, scenes: rows, files: blocks }) };
    out.set('manifest.json', Buffer.from(JSON.stringify({ ...own, buildId: buildIdOf(own) })));
    return out;
  };
  /** All of it, about a place. */
  const whole = ([X, UP, Z], look, seen, Y) => {
    const out = new Map();
    const file = (b) => { const digest = sha256(b); const path = `content/sha256/${digest}`; out.set(path, b); return { path, digest, byteLength: b.length }; };
    const entities = [];
    const put = (components, position = [0, 0, 0], scale = 1) => entities.push({ id: `group-${String(entities.length + 1).padStart(6, '0')}`, name: 'Shown', components: { transform: { ...still, position, scale: [scale, scale, scale] }, ...components, ...(components.viewAttach ? { viewAttach: { ...components.viewAttach, camera: EYE } } : {}) } });
    // From the middle on, to both sides: shadows are only drawn near by, and a room can have a single thing. The figures come first.
    const middle = (i) => (i % 2 === 0 ? i / 2 : -(i + 1) / 2);
    let n = 0;
    const next = (y = UP) => { const row = Math.floor(n / ROW); const at = [X + middle(n % ROW) * GAP, y, Z + middle(row) * GAP]; n += 1; return at; };
    for (const c of [...things.filter((c) => c.animator), ...things.filter((c) => !c.animator), ...boxes]) {
      const [x, y, z] = next();
      for (const [side, size] of c.animator ? PLACES.slice(0, 2) : PLACES) put(c, [x + side, y, z], size);
    }
    for (const c of [...others.map(([, c]) => c), ...effects]) put(c, next());
    // What grows on the ground of a block world: of each kind some. They stand here instead of the world's own.
    const plants = [];
    for (const { dressing, species } of grown) {
      const [x, y, z] = next();
      // All of one size: a kind that also grows small is drawn finely, and moved by the wind, from farther away.
      for (const [side] of PLACES) plants.push({ dressing, species, at: [x + side, y, z], yaw: 0, scale: 1 });
      // Beyond where wind moves them they are drawn more simply.
      for (const away of FAR.flatMap((d) => [-d, d])) plants.push({ dressing, species, at: [x, y, z + away], yaw: 0, scale: 1 });
    }
    // Copies stand where their buffer says: ten numbers each (place, turn, size).
    const buffers = [];
    for (const c of sets) {
      const [x, y, z] = next();
      const b = Buffer.from(new Float32Array(PLACES.slice(0, 3).flatMap(([side]) => [x + side, y, z, 0, 0, 0, 1, 1, 1, 1])).buffer);
      const { digest, byteLength } = file(b);
      buffers.push({ digest, byteLength });
      put({ instances: { ...c.instances, buffer: digest, count: 3, bounds: { min: [x, y, z], max: [x + PLACES[2][0], y, z], scale: 1 } }, ...(c.materials ? { materials: c.materials } : {}) });
    }
    for (const c of base.doc.entities.map((e) => e.components)) if (c.voxelWorld ?? c.waterBody) put({ ...(c.voxelWorld ? { voxelWorld: c.voxelWorld } : { waterBody: c.waterBody }) }, c.transform.position);
    // Water, grass and mist show what moves in them: these fall there one after the other.
    if (Y !== undefined) for (const [side, up] of [[-4, 6], [0, 80], [4, 400], [8, 1200]]) put({ box: { size: [1, 1, 1], material: { color: '#808080' } }, collider: { shape: { type: 'box', hx: 0.5, hy: 0.5, hz: 0.5 } }, physicsBody: { mass: 300 }, interactor: { strength: 1 } }, [X + side, Y + up, Z]);
    put({ box: { size: [ROW * GAP * 2, 0.1, (n / ROW) * GAP * 2], material: { color: '#808080' } } }, [X, UP - 2, Z]);
    entities.push({ id: EYE, name: 'Eye', components: { transform: still, virtualCamera: { ...Object.fromEntries(Object.entries(eye.find(seen) ?? {}).filter(([k]) => k === 'far' || /xposure/.test(k))), rig: 'orbitPoint', priority: 1000, distance: 34, pitch: 42, yaw: 0, fovY: 65, turnTime: 0, occlusion: 'none', point: [X, UP, Z] } } });
    return room(entities, look, { out, plants, buffers });
  };
  // Where there is water it is under the room: its surface has shaders of its own near by. And where a player starts there is something built.
  const at = (name) => base.doc.entities.find((e) => e.components[name] !== undefined)?.components;
  const over = (c, up, level = c?.transform.position[1]) => (c === undefined ? [0, HIGH, 0] : [c.transform.position[0], level + up, c.transform.position[2]]);
  const [water, ground] = [over(at('waterBody'), LOW, at('waterBody')?.waterBody.level ?? 0), over(at('playerSpawn'), LOW)];
  // A preset that has another sky or fog than the level (a night) is another light.
  const kind = (e) => key({ sky: e?.sky?.mode, fog: e?.fog?.mode });
  const preset = files('environment').flatMap((e) => e.presets ?? []).find((p) => (p.sky ?? p.fog) !== undefined && kind(p) !== kind(environment));
  const { presetId: _p, name: _n, lights: _l, ...changed } = preset ?? {};
  const dark = preset === undefined ? environment : { ...environment, ...Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, k !== 'sky' && v !== null && typeof v === 'object' ? { ...environment?.[k], ...v } : v])) };
  // A scene in another light than the largest, as it is but for its scripts: a menu, whose picture is made in fewer steps.
  const lit = new Map([[key(environment ?? {}), null], ...scenes.filter((s) => s.doc.environment !== undefined).map((s) => [key(s.doc.environment), s])].reverse());
  const calm = (s) => s.doc.entities.map((e) => ({ ...e, components: Object.fromEntries(Object.entries(e.components).filter(([k]) => k === 'transform' || k === 'virtualCamera' || k === 'instances' || !QUIET.has(k))) }));
  // An object is drawn by one of four shaders: alone or with others alike, with marks on it or none. Each room is seen in
  // some of these, so that near the water and near what is built all are.
  const [many, alone] = ['batching=on', 'batching=off&merging=off'];
  const overWater = whole(water, environment, (c) => c.far !== undefined, at('waterBody')?.waterBody.level);
  // A view that ends far away sorts what it sees otherwise than one that ends where views do.
  const overGround = whole(ground, dark, (c) => c.far === undefined, ground[1] - LOW);
  const front = [...lit.values()].filter((s) => s !== null && key(s.doc.environment) !== key(environment ?? {}));
  const menus = front.filter((s) => fresh([`scene ${key(calm(s).map(({ components: { transform: _t, ...c } }) => ({ ...c, worn: worn(c) })))}`]).length > 0);
  const nothing = things.length + boxes.length + news + sets.length + grown.length === 0 && seen?.light === light;
  const rooms = [
    ...(nothing ? [] : [
    { name: 'all, as it comes', files: overGround, query: many },
    { name: 'all, with marks', files: overGround, query: `${many}&decals=all` },
    { name: 'all, with marks, by the water', files: overWater, query: `${many}&decals=all&everyShader=on` },
    { name: 'all, without marks', files: overGround, query: `${many}&decals=off&everyShader=on` },
    // What the engine joins into one mesh here is moved in a game, or has more to it: drawn as copies. Where they are many
    // the graphics card picks those in view, by another shader than a few have, and a game can have many or few of anything.
    // (What is built there is many in the room above.)
    ...[['many', 'everyShader=on', overWater], ['few', 'occlusion=off', overGround]].flatMap(([copies, way, unmarked]) => [
      { name: `${copies} copies, with marks`, files: overGround, query: `${many}&merging=off&decals=all&${way}` },
      { name: `${copies} copies, without marks`, files: unmarked, query: `${many}&merging=off&decals=off&${way}` },
    ]),
    { name: 'each alone', files: overWater, query: `${alone}&decals=off` },
    { name: 'each alone, with marks', files: overGround, query: `${alone}&decals=all` },
    ]),
    ...menus.flatMap((s) => {
      const files = room(calm(s), s.doc.environment);
      return [{ name: s.row.sceneId, files, query: many }, { name: `${s.row.sceneId}, each alone`, files, query: `${alone}&decals=all` }];
    }),
  ];
  const levels = files('environment').flatMap((e) => e.qualityLevels ?? []).map((l) => l.id);
  return { rooms, levels: levels.length > 0 ? levels : ['low', 'medium', 'high'], light, kinds: [...kinds].sort(), said: `${known.size > 0 ? 'new since the list was made' : 'one of each'}: ${things.length} parts of models, ${boxes.length} materials, ${news} other things, ${sets.length} sets of copies, ${grown.length} plants` };
}
