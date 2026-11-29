"""The Basic Kit's starter large plants: a tree, a bush and a rock, for a dressing's large species.

  bpipe packs/basic-kit/tools/large-plants.py --out <dir> [--seed 11] [--samples 32] [--bake-samples 16] [--no-previews]

Writes into <dir>: basic-tree.glb, basic-bush.glb, basic-rock.glb, plants_albedo.png and plants_normal.png (the tree's and
the bush's shared atlas), rock_albedo.png and rock_normal.png (the rock's own maps, baked from its high-poly sculpt), all
encoded to KTX2 by build-basic-kit.mts --large <dir>; large-plants.blend, manifest.json (triangles per level, bounds,
file sizes, digests) and review renders under <dir>/preview/.

Game-ready, placed by the thousand by the editor's large-plant set and stamped into the voxel world's cells:
  - three levels each, nodes `<model>_LOD0..2`, budgets in BUDGET below, checked here: a level over its budget fails
    the run;
  - a `<model>_COL` collision mesh each, the stamp's whole cells (what walkers go round and light stops at): the
    tree's trunk and the bush's stems as low cylinders, the rock's own low hull; a crown or a bush's leaves are no
    collision, so they stamp as partly covered cells that let light through;
  - no hidden geometry: the rock has no underside (it sits sunk in the ground), the crowns are one closed shell each
    with no inside faces, the trunk's bottom is open on the ground;
  - normals: the rock's fine detail (cracks, chips) is baked from a sculpted high-poly into a tangent-space normal
    map; the bark's grooves are a normal map in the plants' atlas; the faceted crowns carry none (seen from 6 m and
    more, a leaf-scale normal carries nothing the facets do not);
  - the pivot at the ground in the plant's middle, +Y up in the file; the files carry no texture (the kit's materials
    bring the maps), their base colour the mean of what they show.

COLOR_0 on the tree and the bush is data for the engine's foliage shader (bend, phase, flutter, thinness), as on the
cover plants: the trunk sways barely, the crown's rim most. The rock carries none.

Materials in the files: `bark` and `leaves` (the tree and the bush; the kit maps them to a standard and a foliage
material on the plants' atlas) and `rock` (a standard material on the rock's maps).
"""
import hashlib
import json
import math
import os
import random

import bmesh
import bpy
from mathutils import Vector, noise

from bp import export, util
from bp.foliage import Atlas, FoliageBuilder, canopy_shell, collider_cylinder, tri_count
from bp.geo import apply_modifiers

TEX = 256
ROCK_TEX = 512

# The plants' atlas: four columns of 64 px, sRGB stops from root to tip (bark: foot to top; leaves: underside to top).
COLUMNS = {
    "bark": ["#3b2c20", "#4a3828", "#57422f", "#4f3b2a"],
    "leaf0": ["#2b4419", "#3b5a22", "#4e702b", "#628536"],
    "leaf1": ["#34491b", "#466223", "#5c7a2c", "#748f3a"],
    "twig": ["#4a3a2a", "#5a4632", "#66503a", "#5a4632"],
}

# Triangles a level may hold (LOD0, LOD1, LOD2). Soft targets of the research for the low tier: about 400 mesh trees
# in view and 600k triangles, most at LOD1 and LOD2.
BUDGET = {
    "basic-tree": (900, 360, 120),
    "basic-bush": (360, 140, 48),
    "basic-rock": (320, 120, 40),
}
UP_BIAS = 0.45


def args(p):
    p.add_argument("--out", required=True)
    p.add_argument("--seed", type=int, default=11)
    p.add_argument("--samples", type=int, default=32)
    p.add_argument("--bake-samples", type=int, default=16)
    p.add_argument("--no-previews", action="store_true")


class PlantBuilder(FoliageBuilder):
    """FoliageBuilder with the engine's COLOR_0 convention (R linear in height: the shader squares it)."""

    @staticmethod
    def wind(co, height_ref, phase, flutter, thin):
        hf = min(max(co.z / height_ref, 0.0), 1.0) if height_ref > 0 else 0.0
        return (hf, phase % 1.0, min(max(flutter, 0.0), 1.0), thin)

    def build(self, name, material):
        obj = super().build(name, material)
        obj.data.shade_smooth()
        obj.data.normals_split_custom_set_from_vertices([tuple(n) for n in self.normals])
        return obj


def make_atlas():
    a = Atlas(TEX, height=TEX, pad=3)
    w = TEX // len(COLUMNS)
    for i, (key, stops) in enumerate(COLUMNS.items()):
        bark = key in ("bark", "twig")
        a.add(key, (i * w, 0, (i + 1) * w, TEX), stops, across=0.1 if bark else 0.0, streaks=0.12 if bark else 0.05, seed=61 + i,
              relief="tube" if bark else "flat", relief_strength=0.6, grooves=1.0 if bark else 0.0, rough=0.85 if bark else 0.7, ao=0.3)
    return a


def crown_parts(fb, blobs, target, region, phase, height_ref, seed, z_range):
    verts, faces = canopy_shell(blobs, voxel=0.18, target_tris=target, flatten=0.4, wobble=0.14, seed=seed)
    centre = sum((c for c, _ in blobs), Vector()) / len(blobs)
    fb.faceted(verts, faces, region, centre, phase, height_ref, z_range, facet=0.5, jitter=0.08, rng=random.Random(seed))


def tree(atlas, bark, leaves, rng):
    """A broadleaf tree, 5.6 m: a trunk forking into three limbs under a crown of three lobes."""
    height = 5.6
    lean = Vector((rng.uniform(-0.15, 0.15), rng.uniform(-0.15, 0.15), 0))
    trunk = [Vector((0, 0, 0)), Vector((0, 0, 1.0)) + lean * 0.3, Vector((0, 0, 2.1)) + lean * 0.7, Vector((0, 0, 2.9)) + lean]
    limbs = []
    for k in range(3):
        a = k * 2 * math.pi / 3 + rng.uniform(-0.3, 0.3)
        d = Vector((math.cos(a), math.sin(a), 0))
        limbs.append([trunk[2], trunk[2] + d * 0.5 + Vector((0, 0, 0.7)), trunk[2] + d * 1.0 + Vector((0, 0, 1.3))])
    top = trunk[-1]
    blobs = [(top + Vector((0, 0, 1.1)), (1.6, 1.5, 1.2)), (top + Vector((0.9, 0.3, 0.4)), (1.1, 1.0, 0.9)), (top + Vector((-0.6, -0.8, 0.6)), (1.2, 1.1, 0.9))]
    # (trunk sides, limb sides, limbs kept, crown triangles)
    levels = [(7, 4, 3, 640), (5, 3, 2, 270), (4, 0, 0, 96)]
    objs = []
    for lod, (sides, limb_sides, n_limbs, crown) in enumerate(levels):
        wood = PlantBuilder(atlas, up_bias=UP_BIAS)
        wood.tube(trunk, [0.2, 0.15, 0.12, 0.09], sides, "bark", 0.0, height, flutter=0.0, thin=0.0)
        for limb in limbs[:n_limbs]:
            wood.tube(limb, [0.08, 0.06, 0.0], limb_sides, "twig", 0.1, height, flutter=0.1, thin=0.0)
        crown_b = PlantBuilder(atlas, up_bias=UP_BIAS)
        crown_parts(crown_b, blobs, crown, "leaf0", rng.random(), height, 17, (top.z - 0.4, height))
        objs.append(join_levels(f"basic-tree_LOD{lod}", [wood.build("_wood", bark), crown_b.build("_crown", leaves)]))
    col = collider_cylinder("basic-tree_COL", 2.6, 0.2, sides=8)
    return objs, col


def bush(atlas, bark, leaves, rng):
    """A round bush, 1.1 m tall and 1.6 m across, on a few short stems."""
    height = 1.1
    blobs = [(Vector((0, 0, 0.55)), (0.75, 0.7, 0.5)), (Vector((0.35, 0.2, 0.45)), (0.5, 0.5, 0.4)), (Vector((-0.3, -0.25, 0.4)), (0.5, 0.45, 0.38))]
    stems = []
    for k in range(3):
        a = k * 2 * math.pi / 3 + rng.uniform(-0.4, 0.4)
        d = Vector((math.cos(a), math.sin(a), 0))
        stems.append([d * 0.05, d * 0.18 + Vector((0, 0, 0.35))])
    levels = [(4, 3, 300), (3, 2, 120), (0, 0, 44)]
    objs = []
    for lod, (sides, n_stems, crown) in enumerate(levels):
        parts = []
        if n_stems > 0:
            wood = PlantBuilder(atlas, up_bias=UP_BIAS)
            for s in stems[:n_stems]:
                wood.tube(s, [0.035, 0.025], sides, "twig", 0.0, height, flutter=0.0, thin=0.0)
            parts.append(wood.build("_stems", bark))
        leaf = PlantBuilder(atlas, up_bias=UP_BIAS)
        crown_parts(leaf, blobs, crown, "leaf1", rng.random(), height, 23, (0.0, height))
        parts.append(leaf.build("_leaves", leaves))
        objs.append(join_levels(f"basic-bush_LOD{lod}", parts))
    col = collider_cylinder("basic-bush_COL", 0.45, 0.14, sides=6)
    return objs, col


def join_levels(name, parts):
    """One object of a level from its parts (each keeps its material)."""
    if len(parts) == 1:
        parts[0].name = parts[0].data.name = name
        return parts[0]
    for o in bpy.context.scene.objects:
        o.select_set(o in parts)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active
    obj.name = name
    obj.data.name = name
    return obj


# ---- the rock: a high-poly sculpt baked onto its low-poly levels ------------------------------------------------------

def rock_high(seed):
    """The sculpt: a squashed, noise-displaced sphere with cracks, cut flat at the ground (it stands sunk in)."""
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=6, radius=1.0)
    obj = bpy.context.active_object
    obj.name = "rock_high"
    me = obj.data
    off = Vector((seed * 3.1, seed * 1.7, seed * 0.9))
    for v in me.vertices:
        p = v.co.copy()
        big = noise.fractal(p * 1.1 + off, 0.6, 2.0, 3)
        crack = abs(noise.noise(p * 4.5 + off * 2))
        chip = noise.fractal(p * 9.0 - off, 0.5, 2.0, 2)
        r = 1.0 + 0.22 * big - 0.07 * (1 - min(crack * 6, 1.0)) + 0.025 * chip
        v.co = Vector((p.x * 0.75, p.y * 0.55, p.z * 0.5)) * r
    bm = bmesh.new()
    bm.from_mesh(me)
    # Sunk 0.12 m: nothing under the ground is kept.
    bmesh.ops.bisect_plane(bm, geom=bm.verts[:] + bm.edges[:] + bm.faces[:], plane_co=(0, 0, -0.12), plane_no=(0, 0, 1), clear_inner=True)
    for v in bm.verts:
        v.co.z += 0.12
    bm.to_mesh(me)
    bm.free()
    mat = bpy.data.materials.new("rock_sculpt")
    mat.use_nodes = True
    nt = mat.node_tree
    p = nt.nodes["Principled BSDF"]
    tex = nt.nodes.new("ShaderNodeTexNoise")
    tex.inputs["Scale"].default_value = 3.5
    tex.inputs["Detail"].default_value = 6.0
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.color_ramp.elements[0].color = (0.085, 0.08, 0.072, 1)
    ramp.color_ramp.elements[1].color = (0.2, 0.19, 0.17, 1)
    nt.links.new(tex.outputs["Fac"], ramp.inputs["Fac"])
    nt.links.new(ramp.outputs["Color"], p.inputs["Base Color"])
    p.inputs["Roughness"].default_value = 0.85
    me.materials.append(mat)
    return obj


def decimated(src, name, tris):
    obj = src.copy()
    obj.data = src.data.copy()
    obj.name = obj.data.name = name
    bpy.context.scene.collection.objects.link(obj)
    dec = obj.modifiers.new("decimate", "DECIMATE")
    dec.ratio = min(1.0, tris / max(tri_count(src), 1))
    dec.use_collapse_triangulate = True
    apply_modifiers(obj)
    return obj


def bake_rock(high, low, out, size, samples):
    """The rock's colour and tangent-space normal, baked from the sculpt onto LOD0's UVs."""
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "CPU"
    s.cycles.samples = samples
    s.render.bake.margin = 8
    s.render.bake.use_selected_to_active = True
    s.render.bake.cage_extrusion = 0.06
    mat = bpy.data.materials.new("rock_bake")
    mat.use_nodes = True
    low.data.materials.clear()
    low.data.materials.append(mat)
    results = {}
    for kind, path, colour in (("NORMAL", "rock_normal.png", False), ("DIFFUSE", "rock_albedo.png", True)):
        img = util.new_image(f"rock_{kind.lower()}", size, non_color=not colour)
        node = mat.node_tree.nodes.new("ShaderNodeTexImage")
        node.image = img
        mat.node_tree.nodes.active = node
        for o in s.objects:
            o.select_set(o in (high, low))
        bpy.context.view_layer.objects.active = low
        if kind == "DIFFUSE":
            s.render.bake.use_pass_direct = False
            s.render.bake.use_pass_indirect = False
            s.render.bake.use_pass_color = True
        bpy.ops.object.bake(type=kind, normal_space="TANGENT")
        util.save_image(img, os.path.join(out, path))
        results[kind] = os.path.join(out, path)
        mat.node_tree.nodes.remove(node)
    return results


def rock(seed, out, bake_samples):
    """A boulder, 1.5 m long and 0.6 m tall above the ground."""
    high = rock_high(seed)
    lod0 = decimated(high, "basic-rock_LOD0", BUDGET["basic-rock"][0] - 8)
    bpy.context.view_layer.objects.active = lod0
    for o in bpy.context.scene.objects:
        o.select_set(o is lod0)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.02)
    bpy.ops.object.mode_set(mode="OBJECT")
    maps = bake_rock(high, lod0, out, ROCK_TEX, bake_samples)
    lods = [lod0, decimated(lod0, "basic-rock_LOD1", BUDGET["basic-rock"][1] - 4), decimated(lod0, "basic-rock_LOD2", BUDGET["basic-rock"][2] - 2)]
    col = decimated(lod0, "basic-rock_COL", 48)
    bpy.data.objects.remove(high)
    for o in lods + [col]:
        o.data.shade_smooth() if o is not col else None
    return lods, col, maps


# ---- files ------------------------------------------------------------------------------------------------------------

def linear(v):
    return v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4


def mean_colour(keys):
    rgb = [0.0, 0.0, 0.0]
    n = 0
    for k in keys:
        for stop in COLUMNS[k]:
            for c in range(3):
                rgb[c] += linear(int(stop[1 + 2 * c:3 + 2 * c], 16) / 255)
            n += 1
    return tuple(c / n for c in rgb)


def file_material(name, rgb, double_sided=False):
    mat = bpy.data.materials.new(name)
    mat.use_backface_culling = not double_sided
    mat.use_nodes = True
    p = mat.node_tree.nodes["Principled BSDF"]
    p.inputs["Base Color"].default_value = (*rgb, 1)
    p.inputs["Roughness"].default_value = 0.8
    return mat


def export_model(objs, path, colours):
    for o in bpy.context.scene.objects:
        o.select_set(o in objs)
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, export_texcoords=True, export_normals=True,
                              export_tangents=True, export_vertex_color="ACTIVE" if colours else "NONE", export_all_vertex_colors=False,
                              export_image_format="NONE", export_yup=True, export_materials="EXPORT")


def sha(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def bounds(obj):
    xs = [obj.matrix_world @ v.co for v in obj.data.vertices]
    return [round(max(abs(c.x) for c in xs), 3), round(max(abs(c.y) for c in xs), 3), round(max(c.z for c in xs), 3)]


def check_level(name, lod, obj):
    """A level is inside its budget and holds no loose or zero-area face (no hidden geometry the script did not mean).
    Its pivot is the ground: what a tilted ring or the decimation put a few millimetres under it is lifted onto it."""
    for v in obj.data.vertices:
        if v.co.z < 0.0:
            v.co.z = 0.0
    n = tri_count(obj)
    most = BUDGET[name][lod]
    if n > most:
        raise SystemExit(f"{name} LOD{lod}: {n} triangles, over its budget of {most}")
    zero = sum(1 for p in obj.data.polygons if p.area < 1e-8)
    if zero > 0:
        raise SystemExit(f"{name} LOD{lod}: {zero} faces of no area")
    return n


def previews(glbs, maps, out, samples):
    """The exported files with their maps: each model's three levels in a row, a 2 m post for scale."""
    util.reset_scene()
    for g in glbs.values():
        bpy.ops.import_scene.gltf(filepath=g)

    def textured(name, albedo, normal, double):
        mat = bpy.data.materials.new(name)
        mat.use_backface_culling = not double
        mat.use_nodes = True
        nt = mat.node_tree
        p = nt.nodes["Principled BSDF"]
        t = nt.nodes.new("ShaderNodeTexImage")
        t.image = bpy.data.images.load(albedo, check_existing=True)
        nt.links.new(t.outputs["Color"], p.inputs["Base Color"])
        if normal is not None:
            n = nt.nodes.new("ShaderNodeTexImage")
            n.image = bpy.data.images.load(normal, check_existing=True)
            n.image.colorspace_settings.name = "Non-Color"
            nm = nt.nodes.new("ShaderNodeNormalMap")
            nt.links.new(n.outputs["Color"], nm.inputs["Color"])
            nt.links.new(nm.outputs["Normal"], p.inputs["Normal"])
        p.inputs["Roughness"].default_value = 0.8
        return mat

    looks = {"bark": textured("p_bark", maps["plants_albedo"], maps["plants_normal"], False), "leaves": textured("p_leaves", maps["plants_albedo"], None, True),
             "rock": textured("p_rock", maps["rock_albedo"], maps["rock_normal"], False)}
    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    for o in meshes:
        for i, m in enumerate(o.data.materials):
            key = next((k for k in looks if m is not None and m.name.startswith(k)), None)
            if key is not None:
                o.data.materials[i] = looks[key]
        o.hide_render = o.name.endswith("_COL")
    rows = {"basic-tree": 0, "basic-bush": 1, "basic-rock": 2}
    for o in meshes:
        base, _, lod = o.name.rpartition("_LOD")
        if base in rows:
            o.matrix_world.translation = (int(lod) * 4.5 - 4.5, rows[base] * 4.0, 0)
    s = bpy.context.scene
    s.render.engine = "CYCLES"
    s.cycles.device = "CPU"
    s.cycles.samples = samples
    s.cycles.use_denoising = True
    s.render.resolution_x, s.render.resolution_y = 1600, 1000
    s.view_settings.view_transform = "Standard"
    world = bpy.data.worlds.new("sky")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.45, 0.55, 0.7, 1)
    world.node_tree.nodes["Background"].inputs["Strength"].default_value = 0.8
    s.world = world
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 3.5
    sun.rotation_euler = (math.radians(50), 0, math.radians(30))
    s.collection.objects.link(sun)
    bpy.ops.mesh.primitive_plane_add(size=80)
    floor = bpy.context.active_object
    fm = bpy.data.materials.new("ground")
    fm.use_nodes = True
    fm.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.16, 0.24, 0.07, 1)
    floor.data.materials.append(fm)
    bpy.ops.mesh.primitive_cube_add(size=1, location=(8.0, 0, 1.0), scale=(0.08, 0.08, 2.0))
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    s.collection.objects.link(cam)
    s.camera = cam

    def shot(target, eye, lens, name):
        cam.location = Vector(eye)
        cam.data.lens = lens
        cam.rotation_euler = (Vector(target) - cam.location).to_track_quat("-Z", "Y").to_euler()
        s.render.filepath = os.path.join(out, "preview", name)
        bpy.ops.render.render(write_still=True)

    shot((0.5, 3.5, 1.6), (2.0, -14.0, 4.5), 30, "large_lineup.png")
    shot((-4.5, 8.0, 0.35), (-3.0, 5.4, 1.4), 45, "rock_closeup.png")


def main():
    a = util.parse_args(args)
    out = os.path.abspath(a.out)
    os.makedirs(os.path.join(out, "preview"), exist_ok=True)
    util.reset_scene()
    atlas = make_atlas()
    albedo = atlas.bake(os.path.join(out, "plants_albedo.png"), normal_path=os.path.join(out, "plants_normal.png"))
    bark = file_material("bark", mean_colour(["bark"]))
    leaves = file_material("leaves", mean_colour(["leaf0", "leaf1"]), double_sided=True)
    rng = lambda i: random.Random(a.seed * 101 + i)
    tree_objs, tree_col = tree(atlas, bark, leaves, rng(0))
    bush_objs, bush_col = bush(atlas, bark, leaves, rng(1))
    rock_objs, rock_col, rock_maps = rock(a.seed, out, a.bake_samples)
    rock_mat = file_material("rock", (0.18, 0.17, 0.155))
    for o in rock_objs:
        o.data.materials.clear()
        o.data.materials.append(rock_mat)
    models = {"basic-tree": (tree_objs, tree_col, True), "basic-bush": (bush_objs, bush_col, True), "basic-rock": (rock_objs, rock_col, False)}
    report = {}
    glbs = {}
    for name, (objs, col, colours) in models.items():
        tris = [check_level(name, lod, o) for lod, o in enumerate(objs)]
        col.data.materials.clear()
        glb = os.path.join(out, f"{name}.glb")
        export_model(objs + [col], glb, colours)
        glbs[name] = glb
        report[name] = {"file": os.path.basename(glb), "bytes": os.path.getsize(glb), "digest": sha(glb), "triangles": tris, "budget": list(BUDGET[name]),
                        "collisionTriangles": tri_count(col), "halfExtentAndHeight": bounds(objs[0]),
                        "materials": ["rock"] if name == "basic-rock" else ["bark", "leaves"], "collision": f"{name}_COL"}
    export.save_blend(os.path.join(out, "large-plants.blend"))
    maps = {"plants_albedo": albedo, "plants_normal": os.path.join(out, "plants_normal.png"), "rock_albedo": rock_maps["DIFFUSE"], "rock_normal": rock_maps["NORMAL"]}
    if not a.no_previews:
        previews(glbs, maps, out, a.samples)
    textures = {k: {"file": os.path.basename(p), "size": [ROCK_TEX if k.startswith("rock") else TEX] * 2, "bytes": os.path.getsize(p), "digest": sha(p)} for k, p in maps.items()}
    manifest = {"name": "Basic Kit large plants", "seed": a.seed, "models": report, "textures": textures,
                "normals": "rock: baked from a high-poly sculpt (tangent space, OpenGL +Y); bark: grooves in the plants' atlas; crowns: faceted, none"}
    with open(os.path.join(out, "manifest.json"), "w") as f:
        json.dump(manifest, f, indent=1)
    print("[large] triangles per level (LOD0 / LOD1 / LOD2), budget, collision, file:")
    for name, r in report.items():
        print(f"[large]   {name}: {' / '.join(map(str, r['triangles']))} (budget {' / '.join(map(str, r['budget']))}), _COL {r['collisionTriangles']} tris, {r['bytes']} B, "
              f"half extent and height {r['halfExtentAndHeight']} m")
    for k, t in textures.items():
        print(f"[large] {t['file']}: {t['size'][0]}x{t['size'][1]}, {t['bytes']} B")


main()
