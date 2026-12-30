"""
Realistic field scene for Blender (built and tested on Blender 5.3, EEVEE).

What it builds
  * Rolling meadow terrain with PBR soil (albedo, roughness and a normal map)
  * PBR rocks and grass blades that also use normal maps
  * A Geometry Nodes modifier ("Field_Scatter") that instances grass clumps,
    wildflowers and rocks over the terrain. Noise drives the patchiness and
    density thins out with distance from the camera.
  * An emitter particle system ("Floating_Dust") of drifting dust motes
    (no gravity, Brownian motion, a gentle wind and turbulence)
  * Golden-hour sun with a small angle for crisp shadows, a physical sky,
    and world volumetrics for atmospheric haze and light shafts
  * EEVEE ray tracing (screen-space reflections), Fast GI (global
    illumination), high-resolution shadows, volumetric shadows and an
    irradiance-volume light probe

How to use
  1. Open Blender, go to the Scripting tab, open this file and press Run Script.
     Or run it from a terminal:
         blender --background --python field_scene.py
         blender --background --python field_scene.py -- --render
     Run from a terminal, it saves field_scene.blend next to this script
     (textures packed inside). With --render it also writes field_render.png.
  2. Press F12 to render, or Ctrl+F12 to render the dust animation.

All textures are generated procedurally by this script, so no downloads are needed.
"""

import math
import os
import random
import sys

import bpy
import numpy as np
from mathutils import Matrix, Vector

# ---------------------------------------------------------------------------
# Settings
# ---------------------------------------------------------------------------
SEED = 7
FIELD_SIZE = 90.0            # metres, square meadow
TEX_RES = 1024               # resolution of generated PBR maps
GRASS_DENSITY = 9.0          # grass clumps per m² near the camera
FLOWER_DENSITY = 0.55
ROCK_DENSITY = 0.035
DUST_COUNT = 2500
SUN_ELEVATION_DEG = 11.0     # low sun = long shadows + golden light
SUN_AZIMUTH_DEG = 60.0       # compass angle from +X; the sun sits just right of frame, back-lighting the grass
CAM_LOC = (0.0, -26.0, 1.15)
CAM_TARGET = (3.0, 8.0, 1.6)
RES = (1920, 1080)

rng = np.random.default_rng(SEED)
random.seed(SEED)

ARGV = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def script_dir():
    try:
        return os.path.dirname(os.path.abspath(__file__))
    except NameError:
        return bpy.path.abspath("//") or os.getcwd()


# ---------------------------------------------------------------------------
# Scene reset
# ---------------------------------------------------------------------------
def reset_scene():
    if bpy.app.background:
        bpy.ops.wm.read_factory_settings(use_empty=True)
    else:
        # Inside the Blender UI: clear the current file's data, keep the open script
        if bpy.context.object and bpy.context.object.mode != "OBJECT":
            bpy.ops.object.mode_set(mode="OBJECT")
        for coll in (bpy.data.objects, bpy.data.meshes, bpy.data.materials, bpy.data.lights,
                     bpy.data.cameras, bpy.data.lightprobes, bpy.data.particles, bpy.data.node_groups,
                     bpy.data.images, bpy.data.textures, bpy.data.worlds):
            bpy.data.batch_remove(list(coll))
        for c in list(bpy.data.collections):
            bpy.data.collections.remove(c)
    scn = bpy.context.scene
    scn.name = "Field"
    return scn


# ---------------------------------------------------------------------------
# Procedural texture helpers (tileable, numpy)
# ---------------------------------------------------------------------------
def tile_noise(n, beta=2.0, lo=1.0, hi=None):
    """Periodic 1/f^beta noise in [0,1]. Wraps seamlessly at the edges."""
    f = np.fft.fftfreq(n) * n
    fx, fy = np.meshgrid(f, f)
    r = np.sqrt(fx * fx + fy * fy)
    r[0, 0] = 1.0
    amp = 1.0 / r ** (beta / 2.0)
    amp[r < lo] = 0.0
    if hi is not None:
        amp[r > hi] = 0.0
    ph = np.exp(2j * np.pi * rng.random((n, n)))
    img = np.real(np.fft.ifft2(amp * ph))
    img -= img.min()
    img /= max(img.max(), 1e-8)
    return img


def cells(n, count, rmin, rmax):
    """Tileable field of rounded bumps (pebbles / clods)."""
    h = np.zeros((n, n))
    yy, xx = np.mgrid[0:n, 0:n]
    for _ in range(count):
        cx, cy = rng.random(2) * n
        r = rmin + rng.random() * (rmax - rmin)
        dx = np.minimum(np.abs(xx - cx), n - np.abs(xx - cx))
        dy = np.minimum(np.abs(yy - cy), n - np.abs(yy - cy))
        d = np.sqrt(dx * dx + dy * dy) / r
        h = np.maximum(h, np.clip(1 - d * d, 0, 1) ** 0.6 * (0.5 + 0.5 * rng.random()))
    return h


def height_to_normal(h, strength):
    """Tangent-space (OpenGL, +Y up) normal map from a tileable height field."""
    dx = (np.roll(h, -1, axis=1) - np.roll(h, 1, axis=1)) * strength
    dy = (np.roll(h, -1, axis=0) - np.roll(h, 1, axis=0)) * strength
    nx, ny, nz = -dx, -dy, np.ones_like(h)
    ln = np.sqrt(nx * nx + ny * ny + nz * nz)
    return np.stack([nx / ln * 0.5 + 0.5, ny / ln * 0.5 + 0.5, nz / ln * 0.5 + 0.5], -1)


def make_image(name, rgb, non_color=False):
    if rgb.ndim == 2:
        rgb = np.repeat(rgb[..., None], 3, -1)
    hgt, wid = rgb.shape[:2]
    img = bpy.data.images.new(name, wid, hgt, alpha=False)
    px = np.ones((hgt, wid, 4), np.float32)
    px[..., :3] = np.clip(rgb, 0, 1)
    img.pixels.foreach_set(px.ravel())
    if non_color:
        img.colorspace_settings.name = "Non-Color"
    img.pack()
    return img


def lerp(a, b, t):
    t = t[..., None]
    return np.asarray(a) * (1 - t) + np.asarray(b) * t


def srgb_to_lin(c):
    c = np.asarray(c, float)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def build_textures():
    n = TEX_RES
    tex = {}

    # --- Soil / meadow floor: dirt, clods, pebbles and dry straw litter ---
    big = tile_noise(n, 2.2, lo=2)
    mid = tile_noise(n, 1.6, lo=8)
    fine = tile_noise(n, 1.0, lo=60)
    peb = cells(n, 260, 3, 11)
    straw_n = tile_noise(n, 1.2, lo=20)
    straw = np.clip((straw_n - 0.55) * 5, 0, 1)
    h = big * 0.5 + mid * 0.35 + fine * 0.15 + peb * 0.6 + straw * 0.15
    soil_dark = srgb_to_lin([0.20, 0.15, 0.10])
    soil_lite = srgb_to_lin([0.40, 0.31, 0.21])
    straw_col = srgb_to_lin([0.62, 0.52, 0.30])
    peb_col = srgb_to_lin([0.50, 0.47, 0.42])
    alb = lerp(soil_dark, soil_lite, np.clip(mid * 0.8 + fine * 0.4 - 0.1, 0, 1))
    alb = lerp(alb, peb_col, np.clip(peb * 2, 0, 1))
    alb = lerp(alb, straw_col, straw * 0.85)
    alb *= (0.8 + 0.4 * fine)[..., None]
    tex["soil_alb"] = make_image("T_Soil_Albedo", alb)
    tex["soil_rough"] = make_image("T_Soil_Roughness", np.clip(0.92 - peb * 0.25 - straw * 0.1, 0, 1), True)
    tex["soil_nrm"] = make_image("T_Soil_Normal", height_to_normal(h, 6.0), True)

    # --- Rock: ridged noise, cracks and lichen ---
    r1 = tile_noise(n, 2.0, lo=2)
    r2 = tile_noise(n, 1.4, lo=12)
    ridge = 1 - np.abs(tile_noise(n, 1.8, lo=4) * 2 - 1)
    crack = np.clip((ridge - 0.9) * 10, 0, 1)
    rh = r1 * 0.5 + r2 * 0.4 + tile_noise(n, 0.8, lo=80) * 0.1 - crack * 0.5
    rock_a = srgb_to_lin([0.36, 0.35, 0.33])
    rock_b = srgb_to_lin([0.55, 0.53, 0.49])
    lich = np.clip((tile_noise(n, 1.5, lo=6) - 0.62) * 6, 0, 1)
    ralb = lerp(rock_a, rock_b, np.clip(r2 * 1.2 - 0.1, 0, 1))
    ralb = lerp(ralb, srgb_to_lin([0.55, 0.55, 0.30]), lich * 0.8)
    ralb = lerp(ralb, srgb_to_lin([0.12, 0.11, 0.10]), crack)
    tex["rock_alb"] = make_image("T_Rock_Albedo", ralb)
    tex["rock_rough"] = make_image("T_Rock_Roughness", np.clip(0.72 + r2 * 0.2 + lich * 0.08, 0, 1), True)
    tex["rock_nrm"] = make_image("T_Rock_Normal", height_to_normal(rh, 9.0), True)

    # --- Grass blade: midrib + parallel veins along the blade ---
    gw, gh = 128, 512
    u = np.linspace(0, 1, gw)[None, :].repeat(gh, 0)
    veins = 0.5 + 0.5 * np.cos(u * np.pi * 14)
    midrib = np.exp(-((u - 0.5) / 0.05) ** 2)
    gheight = veins * 0.25 - midrib * 0.6 + tile_noise(gh, 1.0, lo=30)[:, :gw] * 0.05
    tex["grass_nrm"] = make_image("T_Grass_Normal", height_to_normal(gheight, 4.0), True)
    return tex


# ---------------------------------------------------------------------------
# Material helpers
# ---------------------------------------------------------------------------
def new_mat(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (600, 0)
    return m, nt, out


def img_node(nt, image, loc, vec=None):
    n = nt.nodes.new("ShaderNodeTexImage")
    n.image = image
    n.location = loc
    n.interpolation = "Cubic" if image.colorspace_settings.name != "Non-Color" else "Linear"
    if vec is not None:
        nt.links.new(vec, n.inputs["Vector"])
    return n


def pbr_material(name, alb, rough, nrm, uv_scale, normal_strength=1.0, tint=None):
    m, nt, out = new_mat(name)
    L = nt.links
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (250, 0)
    L.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.location = (-1100, 0)
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.location = (-900, 0)
    mp.inputs["Scale"].default_value = (uv_scale, uv_scale, uv_scale)
    L.new(tc.outputs["UV"], mp.inputs["Vector"])

    a = img_node(nt, alb, (-600, 300), mp.outputs["Vector"])
    r = img_node(nt, rough, (-600, 0), mp.outputs["Vector"])
    nm = img_node(nt, nrm, (-600, -300), mp.outputs["Vector"])

    col_out = a.outputs["Color"]
    if tint is not None:
        # Large-scale colour variation to break up tiling
        nz = nt.nodes.new("ShaderNodeTexNoise")
        nz.location = (-600, 600)
        nz.inputs["Scale"].default_value = tint[2]
        L.new(tc.outputs["Object"], nz.inputs["Vector"])
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        mix.location = (-250, 400)
        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.location = (-420, 650)
        ramp.color_ramp.elements[0].color = (*tint[0], 1)
        ramp.color_ramp.elements[1].color = (*tint[1], 1)
        L.new(nz.outputs[0], ramp.inputs[0])
        mix.inputs["Factor"].default_value = 1.0
        L.new(col_out, mix.inputs["A"])
        L.new(ramp.outputs["Color"], mix.inputs["B"])
        col_out = mix.outputs["Result"]

    L.new(col_out, bsdf.inputs["Base Color"])
    L.new(r.outputs["Color"], bsdf.inputs["Roughness"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.location = (-250, -300)
    nmap.inputs["Strength"].default_value = normal_strength
    L.new(nm.outputs["Color"], nmap.inputs["Color"])
    L.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
    bsdf.inputs["Specular IOR Level"].default_value = 0.35
    return m


def foliage_material(name, base, tip, nrm, translucency=0.3, rough=0.62):
    """Two-sided leaf shader: colour gradient along the blade, normal map, back-lit translucency."""
    m, nt, out = new_mat(name)
    L = nt.links
    uv = nt.nodes.new("ShaderNodeTexCoord")
    uv.location = (-1000, 0)
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    sep.location = (-800, 200)
    L.new(uv.outputs["UV"], sep.inputs["Vector"])
    ramp = nt.nodes.new("ShaderNodeValToRGB")
    ramp.location = (-600, 250)
    ramp.color_ramp.elements[0].color = (*base, 1)
    ramp.color_ramp.elements[1].color = (*tip, 1)
    ramp.color_ramp.elements[0].position = 0.05
    L.new(sep.outputs["Y"], ramp.inputs[0])

    # Per-instance colour variation (Object Info random works on GN instances)
    oi = nt.nodes.new("ShaderNodeObjectInfo")
    oi.location = (-600, 500)
    hsv = nt.nodes.new("ShaderNodeHueSaturation")
    hsv.location = (-300, 300)
    mr = nt.nodes.new("ShaderNodeMapRange")
    mr.location = (-450, 550)
    mr.inputs["To Min"].default_value = 0.47
    mr.inputs["To Max"].default_value = 0.53
    L.new(oi.outputs["Random"], mr.inputs["Value"])
    L.new(mr.outputs["Result"], hsv.inputs["Hue"])
    vr = nt.nodes.new("ShaderNodeMapRange")
    vr.location = (-450, 380)
    vr.inputs["To Min"].default_value = 0.75
    vr.inputs["To Max"].default_value = 1.15
    L.new(oi.outputs["Random"], vr.inputs["Value"])
    L.new(vr.outputs["Result"], hsv.inputs["Value"])
    L.new(ramp.outputs["Color"], hsv.inputs["Color"])

    nm = img_node(nt, nrm, (-600, -250), uv.outputs["UV"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.location = (-300, -250)
    nmap.inputs["Strength"].default_value = 0.8
    L.new(nm.outputs["Color"], nmap.inputs["Color"])

    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (0, 150)
    L.new(hsv.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = rough
    bsdf.inputs["Specular IOR Level"].default_value = 0.3
    L.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    trans = nt.nodes.new("ShaderNodeBsdfTranslucent")
    trans.location = (0, -200)
    L.new(hsv.outputs["Color"], trans.inputs["Color"])
    L.new(nmap.outputs["Normal"], trans.inputs["Normal"])

    mix = nt.nodes.new("ShaderNodeMixShader")
    mix.location = (350, 0)
    mix.inputs[0].default_value = translucency
    L.new(bsdf.outputs["BSDF"], mix.inputs[1])
    L.new(trans.outputs["BSDF"], mix.inputs[2])
    L.new(mix.outputs["Shader"], out.inputs["Surface"])
    m.use_backface_culling = False
    return m


def simple_material(name, color, rough=0.5, emission=None, translucent=0.0, alpha=1.0):
    m, nt, out = new_mat(name)
    b = nt.nodes.new("ShaderNodeBsdfPrincipled")
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    if translucent:
        b.inputs["Subsurface Weight"].default_value = translucent
        b.inputs["Subsurface Radius"].default_value = (0.05, 0.05, 0.02)
    if emission:
        b.inputs["Emission Color"].default_value = (*emission[0], 1)
        b.inputs["Emission Strength"].default_value = emission[1]
    if alpha < 1:
        b.inputs["Alpha"].default_value = alpha
        m.surface_render_method = "BLENDED"
    nt.links.new(b.outputs["BSDF"], out.inputs["Surface"])
    return m


# ---------------------------------------------------------------------------
# Geometry
# ---------------------------------------------------------------------------
def collection(name, parent=None, hide=False):
    c = bpy.data.collections.new(name)
    (parent or bpy.context.scene.collection).children.link(c)
    if hide:
        c.hide_render = True
        c.hide_viewport = False
        lc = bpy.context.view_layer.layer_collection.children.get(name)
        if lc is None and parent is not None:
            for p in bpy.context.view_layer.layer_collection.children:
                lc = p.children.get(name) or lc
        if lc:
            lc.exclude = True
    return c


def mesh_object(name, verts, faces, uvs=None, coll=None, mats=None, face_mats=None, smooth=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    if uvs is not None:
        uvl = me.uv_layers.new(name="UVMap")
        loop_uv = [uvs[vi] for poly in me.polygons for vi in poly.vertices]
        uvl.data.foreach_set("uv", np.array(loop_uv, np.float32).ravel())
    if mats:
        for m in mats:
            me.materials.append(m)
        if face_mats is not None:
            me.polygons.foreach_set("material_index", np.array(face_mats, np.int32))
    me.update()
    if smooth:
        me.shade_smooth()
    ob = bpy.data.objects.new(name, me)
    (coll or bpy.context.scene.collection).objects.link(ob)
    return ob


def fbm2(x, y, octaves=5, seed=0):
    """Smooth value-noise fbm for terrain heights (vectorised)."""
    g = np.random.default_rng(seed)
    total = np.zeros_like(x)
    amp, freq = 1.0, 1.0
    for _ in range(octaves):
        kx, ky = g.normal(size=2)
        ph = g.random(4) * 6.28
        total += amp * (np.sin(x * freq * 0.9 + ph[0] + np.sin(y * freq * 0.7 + ph[1]))
                        * np.cos(y * freq * 1.1 + ph[2] + 0.6 * np.sin(x * freq * 0.5 + ph[3]))
                        + 0.3 * np.sin((x * kx + y * ky) * freq))
        amp *= 0.5
        freq *= 2.03
    return total


def terrain_height(x, y):
    h = fbm2(x * 0.035, y * 0.035, 5, SEED) * 0.9
    h += fbm2(x * 0.25, y * 0.25, 3, SEED + 1) * 0.05
    # gentle rise toward the back of the field
    h += np.clip(y / FIELD_SIZE, -0.5, 0.5) * 2.5
    return h


def build_terrain(coll, mat):
    res = 260
    s = FIELD_SIZE
    xs = np.linspace(-s / 2, s / 2, res)
    X, Y = np.meshgrid(xs, xs)
    Z = terrain_height(X, Y)
    verts = np.stack([X.ravel(), Y.ravel(), Z.ravel()], -1)
    idx = np.arange(res * res).reshape(res, res)
    a, b = idx[:-1, :-1].ravel(), idx[:-1, 1:].ravel()
    c, d = idx[1:, 1:].ravel(), idx[1:, :-1].ravel()
    faces = np.stack([a, b, c, d], -1)
    uvs = np.stack([(X.ravel() + s / 2) / s, (Y.ravel() + s / 2) / s], -1)
    ob = mesh_object("Meadow_Ground", verts, faces, uvs, coll, [mat])
    return ob


def build_far_hills(coll, mat):
    """Ring of low hills that frames the horizon."""
    res_r, res_a = 40, 220
    rs = np.linspace(FIELD_SIZE * 0.45, 600, res_r)
    ang = np.linspace(0, 2 * np.pi, res_a, endpoint=False)
    R, A = np.meshgrid(rs, ang)
    X, Y = R * np.cos(A), R * np.sin(A)
    t = np.clip((R - FIELD_SIZE * 0.5) / 180, 0, 1)
    base = terrain_height(np.clip(X, -FIELD_SIZE / 2, FIELD_SIZE / 2),
                          np.clip(Y, -FIELD_SIZE / 2, FIELD_SIZE / 2))
    hills = (fbm2(X * 0.006, Y * 0.006, 5, SEED + 5) + 1.6) * 14 * t ** 1.4
    Z = base * (1 - t) + hills - t * 1.0
    verts = np.stack([X.ravel(), Y.ravel(), Z.ravel()], -1)
    idx = np.arange(res_a * res_r).reshape(res_a, res_r)
    nxt = np.roll(idx, -1, axis=0)
    a, b = idx[:, :-1].ravel(), idx[:, 1:].ravel()
    c, d = nxt[:, 1:].ravel(), nxt[:, :-1].ravel()
    faces = np.stack([a, d, c, b], -1)
    uvs = np.stack([X.ravel() / 40, Y.ravel() / 40], -1)
    return mesh_object("Far_Hills", verts, faces, uvs, coll, [mat])


def blade(verts, faces, uvs, base, height, width, bend_dir, bend, segs=6, lean=0.0):
    """Append one tapered, curved grass blade (UV v runs base→tip)."""
    bx, by, bz = base
    dx, dy = math.cos(bend_dir), math.sin(bend_dir)
    px, py = -dy, dx
    start = len(verts)
    for i in range(segs + 1):
        t = i / segs
        off = bend * t * t + lean * t
        cx, cy, cz = bx + dx * off, by + dy * off, bz + height * t * (1 - 0.25 * bend * t)
        w = width * (1 - t) ** 0.8 if i < segs else 0.0
        if i < segs:
            verts.append((cx - px * w / 2, cy - py * w / 2, cz))
            verts.append((cx + px * w / 2, cy + py * w / 2, cz))
            uvs.append((0.0, t))
            uvs.append((1.0, t))
        else:
            verts.append((cx, cy, cz))
            uvs.append((0.5, 1.0))
    for i in range(segs - 1):
        a = start + i * 2
        faces.append((a, a + 1, a + 3, a + 2))
    a = start + (segs - 1) * 2
    faces.append((a, a + 1, a + 2))


def grass_clump(name, coll, mat, n_blades, hmin, hmax, radius, width):
    verts, faces, uvs = [], [], []
    for _ in range(n_blades):
        r = radius * math.sqrt(random.random())
        a = random.random() * math.tau
        h = random.uniform(hmin, hmax)
        blade(verts, faces, uvs, (r * math.cos(a), r * math.sin(a), -0.02), h,
              width * random.uniform(0.7, 1.3), a + random.uniform(-0.8, 0.8),
              h * random.uniform(0.15, 0.55), segs=6)
    return mesh_object(name, verts, faces, uvs, coll, [mat])


def flower(name, coll, stem_mat, petal_mat, centre_mat, petal_count, petal_len, petal_w, height, cup=0.0):
    verts, faces, uvs = [], [], []
    blade(verts, faces, uvs, (0, 0, -0.02), height, 0.006, random.random() * 6, 0.04, segs=5)
    nstem = len(faces)
    # a couple of leaves on the stem
    for k in range(2):
        blade(verts, faces, uvs, (0, 0, -0.02), height * 0.45, 0.02, k * 3.1 + 0.4, 0.12, segs=4)
    nleaf = len(faces)
    # stem tip location (last vertex of first blade)
    tip = verts[2 * 5]
    cx, cy, cz = tip
    for i in range(petal_count):
        a = i / petal_count * math.tau + random.uniform(-0.05, 0.05)
        ca, sa = math.cos(a), math.sin(a)
        pa, pb = -sa, ca
        s = len(verts)
        rise = cup * petal_len
        pts = [(0.012, -petal_w * 0.25, 0.0), (petal_len * 0.45, -petal_w / 2, rise * 0.4),
               (petal_len, -petal_w * 0.3, rise), (petal_len, petal_w * 0.3, rise),
               (petal_len * 0.45, petal_w / 2, rise * 0.4), (0.012, petal_w * 0.25, 0.0)]
        for (l, w, z) in pts:
            verts.append((cx + ca * l + pa * w, cy + sa * l + pb * w, cz + z - 0.004 * (l / petal_len) ** 2))
        uvs += [(0, 0), (0, 0.5), (0, 1), (1, 1), (1, 0.5), (1, 0)]
        faces += [(s, s + 1, s + 4, s + 5), (s + 1, s + 2, s + 3, s + 4)]
    npetal = len(faces)
    # domed centre disc
    s = len(verts)
    seg = 10
    verts.append((cx, cy, cz + 0.012))
    uvs.append((0.5, 0.5))
    for i in range(seg):
        a = i / seg * math.tau
        verts.append((cx + math.cos(a) * 0.016, cy + math.sin(a) * 0.016, cz + 0.003))
        uvs.append((0.5 + 0.5 * math.cos(a), 0.5 + 0.5 * math.sin(a)))
    for i in range(seg):
        faces.append((s, s + 1 + i, s + 1 + (i + 1) % seg))
    fm = [0] * nleaf + [1] * (npetal - nleaf) + [2] * (len(faces) - npetal)
    return mesh_object(name, verts, faces, uvs, coll, [stem_mat, petal_mat, centre_mat], fm)


def rock(name, coll, mat, seed):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=4, radius=1.0)
    ob = bpy.context.active_object
    ob.name = name
    me = ob.data
    g = np.random.default_rng(seed)
    co = np.zeros(len(me.vertices) * 3)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)
    d = co / np.linalg.norm(co, axis=1, keepdims=True)
    disp = np.zeros(len(co))
    for k in range(6):
        v = g.normal(size=3)
        v /= np.linalg.norm(v)
        disp += np.sin(d @ v * (2 + k * 2.2) + g.random() * 6) * (0.22 / (k + 1))
    co = d * (1 + disp)[:, None]
    co[:, 2] = np.where(co[:, 2] < -0.2, -0.2 + (co[:, 2] + 0.2) * 0.2, co[:, 2])  # flat bottom
    co *= np.array([1.0 + g.random() * 0.6, 0.8 + g.random() * 0.4, 0.55 + g.random() * 0.25])
    me.vertices.foreach_set("co", co.ravel())
    me.update()
    bpy.ops.object.shade_smooth()
    # UVs via smart project so the PBR maps wrap cleanly
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.02)
    bpy.ops.object.mode_set(mode="OBJECT")
    me.materials.append(mat)
    for c in ob.users_collection:
        c.objects.unlink(ob)
    coll.objects.link(ob)
    return ob


def tree(name, coll, bark_mat, leaf_mat, seed):
    """Simple broadleaf tree for the horizon line (clustered leaf blobs)."""
    g = random.Random(seed)
    parts = []
    bpy.ops.mesh.primitive_cylinder_add(vertices=8, radius=0.35, depth=5, location=(0, 0, 2.5))
    trunk = bpy.context.active_object
    trunk.data.materials.append(bark_mat)
    parts.append(trunk)
    # A few limbs from the trunk into the crown
    for k in range(4):
        a = k * 1.6 + g.uniform(-0.3, 0.3)
        bpy.ops.mesh.primitive_cylinder_add(vertices=6, radius=0.12, depth=3.2,
                                            location=(math.cos(a) * 0.9, math.sin(a) * 0.9, 5.6),
                                            rotation=(math.sin(a) * -0.6, math.cos(a) * 0.6, 0))
        limb = bpy.context.active_object
        limb.data.materials.append(bark_mat)
        parts.append(limb)
    # Crown: many small, lumpy leaf clusters inside an irregular ellipsoid
    crown_r, crown_h = g.uniform(3.0, 4.2), g.uniform(7.0, 8.5)
    for _ in range(g.randint(60, 80)):
        while True:
            v = Vector((g.uniform(-1, 1), g.uniform(-1, 1), g.uniform(-1, 1)))
            if v.length <= 1:
                break
        loc = (v.x * crown_r, v.y * crown_r, crown_h + v.z * crown_r * 0.75)
        bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=g.uniform(0.45, 0.95), location=loc)
        b = bpy.context.active_object
        b.scale = (1, 1, g.uniform(0.7, 0.95))
        b.data.materials.append(leaf_mat)
        dm = b.modifiers.new("Leafy", "DISPLACE")
        t = bpy.data.textures.get("LeafNoise")
        if t is None:
            t = bpy.data.textures.new("LeafNoise", "CLOUDS")
            t.noise_scale = 0.18
            t.noise_depth = 3
        dm.texture = t
        dm.texture_coords = "GLOBAL"
        dm.strength = 0.55
        dm.mid_level = 0.5
        parts.append(b)
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = trunk
    for p in parts[1:]:
        bpy.context.view_layer.objects.active = p
        bpy.ops.object.modifier_apply(modifier="Leafy")
    bpy.context.view_layer.objects.active = trunk
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.ops.object.join()
    ob = bpy.context.active_object
    ob.name = name
    bpy.ops.object.shade_smooth()
    for c in ob.users_collection:
        c.objects.unlink(ob)
    coll.objects.link(ob)
    return ob


# ---------------------------------------------------------------------------
# Geometry Nodes scatter
# ---------------------------------------------------------------------------
def sock(node, name, kind=None, out=False):
    socks = node.outputs if out else node.inputs
    for s in socks:
        if s.name == name and (kind is None or s.type == kind) and s.enabled:
            return s
    for s in socks:
        if s.name == name and (kind is None or s.type == kind):
            return s
    raise KeyError(f"{node.bl_idname}: {name} {kind}")


def build_scatter_group(layers, cam_xy):
    ng = bpy.data.node_groups.new("Field_Scatter", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    dens_sockets = []
    for lay in layers:
        s = ng.interface.new_socket(f"{lay['name']} Density", in_out="INPUT", socket_type="NodeSocketFloat")
        s.default_value = lay["density"]
        s.min_value = 0.0
        dens_sockets.append(s)
    fs = ng.interface.new_socket("Falloff Distance", in_out="INPUT", socket_type="NodeSocketFloat")
    fs.default_value = 45.0
    ss = ng.interface.new_socket("Seed", in_out="INPUT", socket_type="NodeSocketInt")
    ss.default_value = SEED

    N, L = ng.nodes, ng.links
    gi = N.new("NodeGroupInput")
    gi.location = (-1600, 0)
    go = N.new("NodeGroupOutput")
    go.location = (900, 0)
    join = N.new("GeometryNodeJoinGeometry")
    join.location = (650, 0)
    L.new(gi.outputs["Geometry"], join.inputs["Geometry"])

    # Distance from camera: full density close up, thinning toward the horizon
    pos = N.new("GeometryNodeInputPosition")
    pos.location = (-1400, -500)
    dist = N.new("ShaderNodeVectorMath")
    dist.operation = "DISTANCE"
    dist.location = (-1200, -500)
    L.new(pos.outputs["Position"], dist.inputs[0])
    dist.inputs[1].default_value = (cam_xy[0], cam_xy[1], 0)
    fall = N.new("ShaderNodeMapRange")
    fall.location = (-1000, -500)
    L.new(sock(dist, "Value", out=True), sock(fall, "Value", "VALUE"))
    sock(fall, "From Min", "VALUE").default_value = 8.0
    L.new(gi.outputs["Falloff Distance"], sock(fall, "From Max", "VALUE"))
    sock(fall, "To Min", "VALUE").default_value = 1.0
    sock(fall, "To Max", "VALUE").default_value = 0.12

    y = 600
    for i, lay in enumerate(layers):
        x0 = -800
        # Patchiness: noise texture → map range → density factor
        nz = N.new("ShaderNodeTexNoise")
        nz.location = (x0 - 400, y)
        nz.inputs["Scale"].default_value = lay["patch_scale"]
        nz.inputs["Detail"].default_value = 3.0
        if hasattr(nz, "noise_dimensions"):
            nz.noise_dimensions = "4D"
            nz.inputs["W"].default_value = i * 3.7
        mr = N.new("ShaderNodeMapRange")
        mr.location = (x0 - 200, y)
        L.new(nz.outputs[0], sock(mr, "Value", "VALUE"))
        sock(mr, "From Min", "VALUE").default_value = lay["patch_lo"]
        sock(mr, "From Max", "VALUE").default_value = lay["patch_hi"]
        mul = N.new("ShaderNodeMath")
        mul.operation = "MULTIPLY"
        mul.location = (x0, y - 120)
        L.new(sock(mr, "Result", out=True), mul.inputs[0])
        L.new(sock(fall, "Result", out=True), mul.inputs[1])

        dist_n = N.new("GeometryNodeDistributePointsOnFaces")
        dist_n.location = (x0 + 200, y)
        dist_n.distribute_method = "RANDOM"
        L.new(gi.outputs["Geometry"], sock(dist_n, "Mesh"))
        L.new(gi.outputs[f"{lay['name']} Density"], sock(dist_n, "Density"))
        L.new(mul.outputs["Value"], sock(dist_n, "Density Factor"))
        seed_add = N.new("FunctionNodeIntegerMath") if hasattr(bpy.types, "FunctionNodeIntegerMath") else None
        if seed_add:
            seed_add.operation = "ADD"
            seed_add.location = (x0, y + 150)
            L.new(gi.outputs["Seed"], seed_add.inputs[0])
            seed_add.inputs[1].default_value = i * 101
            L.new(seed_add.outputs[0], sock(dist_n, "Seed"))
        else:
            sock(dist_n, "Seed").default_value = SEED + i * 101

        ci = N.new("GeometryNodeCollectionInfo")
        ci.location = (x0 + 200, y - 300)
        ci.transform_space = "ORIGINAL"
        sock(ci, "Collection").default_value = lay["collection"]
        sock(ci, "Separate Children").default_value = True
        sock(ci, "Reset Children").default_value = True

        rot = N.new("FunctionNodeRandomValue")
        rot.data_type = "FLOAT_VECTOR"
        rot.location = (x0 + 200, y - 500)
        t = lay["tilt"]
        sock(rot, "Min", "VECTOR").default_value = (-t, -t, 0)
        sock(rot, "Max", "VECTOR").default_value = (t, t, math.tau)
        sock(rot, "Seed", "INT").default_value = i * 7 + 1

        scl = N.new("FunctionNodeRandomValue")
        scl.data_type = "FLOAT"
        scl.location = (x0 + 200, y - 700)
        sock(scl, "Min", "VALUE").default_value = lay["scale"][0]
        sock(scl, "Max", "VALUE").default_value = lay["scale"][1]
        sock(scl, "Seed", "INT").default_value = i * 7 + 2

        pick = N.new("FunctionNodeRandomValue")
        pick.data_type = "INT"
        pick.location = (x0 + 200, y - 900)
        sock(pick, "Min", "INT").default_value = 0
        sock(pick, "Max", "INT").default_value = 100
        sock(pick, "Seed", "INT").default_value = i * 7 + 3

        inst = N.new("GeometryNodeInstanceOnPoints")
        inst.location = (x0 + 500, y)
        L.new(dist_n.outputs["Points"], sock(inst, "Points"))
        L.new(ci.outputs[0], sock(inst, "Instance"))
        sock(inst, "Pick Instance").default_value = True
        L.new(sock(pick, "Value", "INT", out=True), sock(inst, "Instance Index"))
        L.new(sock(rot, "Value", "VECTOR", out=True), sock(inst, "Rotation"))
        L.new(sock(scl, "Value", "VALUE", out=True), sock(inst, "Scale"))
        L.new(inst.outputs["Instances"], join.inputs["Geometry"])
        y -= 1200

    L.new(join.outputs["Geometry"], go.inputs["Geometry"])
    return ng


# ---------------------------------------------------------------------------
# Dust particles
# ---------------------------------------------------------------------------
def build_dust(coll, assets):
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1, radius=1.0)
    mote = bpy.context.active_object
    mote.name = "Dust_Mote"
    mote.data.materials.append(simple_material(
        "M_Dust", (1.0, 0.85, 0.6), rough=0.6, emission=((1.0, 0.78, 0.5), 1.6), alpha=0.75))
    for c in mote.users_collection:
        c.objects.unlink(mote)
    assets.objects.link(mote)

    # Emitter volume in front of the camera, where the sun back-lights the dust
    cx, cy = CAM_LOC[0] + 1.0, CAM_LOC[1] + 9.0
    bpy.ops.mesh.primitive_cube_add(size=1, location=(cx, cy, terrain_height(np.array(cx), np.array(cy)) + 1.6))
    em = bpy.context.active_object
    em.name = "Dust_Emitter"
    em.scale = (9, 12, 1.6)
    em.display_type = "WIRE"
    em.hide_render = False
    for c in em.users_collection:
        c.objects.unlink(em)
    coll.objects.link(em)

    ps_mod = em.modifiers.new("Floating_Dust", "PARTICLE_SYSTEM")
    ps = ps_mod.particle_system
    ps.seed = SEED
    st = ps.settings
    st.name = "Floating_Dust"
    st.type = "EMITTER"
    st.count = DUST_COUNT
    st.frame_start = -300        # pre-roll so dust is already in the air at frame 1
    st.frame_end = 250
    st.lifetime = 600
    st.lifetime_random = 0.4
    st.emit_from = "VOLUME"
    st.distribution = "RAND"
    st.use_emit_random = True
    st.normal_factor = 0.0
    st.factor_random = 0.05
    st.object_align_factor = (0.0, 0.0, 0.0)
    st.physics_type = "NEWTON"
    st.mass = 0.001
    st.brownian_factor = 0.08
    st.drag_factor = 0.6
    st.damping = 0.05
    st.effector_weights.gravity = 0.0
    st.render_type = "OBJECT"
    st.instance_object = mote
    st.particle_size = 0.0035
    st.size_random = 0.7
    st.use_rotations = True
    st.rotation_mode = "NONE"
    st.use_dynamic_rotation = True
    st.display_method = "DOT"
    em.show_instancer_for_render = False
    em.show_instancer_for_viewport = True

    # Gentle breeze + turbulence so the motes swirl instead of drifting straight
    bpy.ops.object.effector_add(type="WIND", location=(cx - 10, cy, 2))
    wind = bpy.context.active_object
    wind.name = "Breeze"
    wind.rotation_euler = (0, math.radians(90), math.radians(10))
    wind.field.strength = 0.08
    wind.field.flow = 0.6
    bpy.ops.object.effector_add(type="TURBULENCE", location=(cx, cy, 2))
    turb = bpy.context.active_object
    turb.name = "Dust_Turbulence"
    turb.field.strength = 0.15
    turb.field.size = 1.5
    turb.field.flow = 0.4
    for o in (wind, turb):
        for c in o.users_collection:
            c.objects.unlink(o)
        coll.objects.link(o)
    return em


# ---------------------------------------------------------------------------
# Lighting, world, render settings
# ---------------------------------------------------------------------------
def sun_vector():
    el, az = math.radians(SUN_ELEVATION_DEG), math.radians(SUN_AZIMUTH_DEG)
    return el, az


def build_lighting(coll):
    el, az = sun_vector()
    sun_d = bpy.data.lights.new("Sun", "SUN")
    sun_d.energy = 3.4
    sun_d.color = (1.0, 0.86, 0.68)
    sun_d.angle = math.radians(0.55)          # small angular size → crisp shadow edges
    sun_d.use_shadow = True
    if hasattr(sun_d, "shadow_maximum_resolution"):
        sun_d.shadow_maximum_resolution = 0.0005
    if hasattr(sun_d, "shadow_filter_radius"):
        sun_d.shadow_filter_radius = 0.5
    if hasattr(sun_d, "use_shadow_jitter"):
        sun_d.use_shadow_jitter = True        # soft→crisp penumbra based on angle
    if hasattr(sun_d, "volume_factor"):
        sun_d.volume_factor = 1.0
    sun = bpy.data.objects.new("Sun", sun_d)
    # Blender suns point down -Z; rotate so the light travels from (az, el)
    # Point the lamp's +Z axis at the sun, so light travels along -Z toward the scene
    sun_dir = Vector((math.cos(el) * math.cos(az), math.cos(el) * math.sin(az), math.sin(el)))
    sun.rotation_euler = sun_dir.to_track_quat("Z", "Y").to_euler()
    coll.objects.link(sun)

    # Subtle cool sky-fill so shadows don't go black (GI does the rest)
    fill_d = bpy.data.lights.new("Sky_Fill", "SUN")
    fill_d.energy = 0.25
    fill_d.color = (0.65, 0.78, 1.0)
    fill_d.angle = math.radians(40)
    fill_d.use_shadow = False
    if hasattr(fill_d, "volume_factor"):
        fill_d.volume_factor = 0.0
    fill = bpy.data.objects.new("Sky_Fill", fill_d)
    fill_dir = Vector((-math.cos(az), -math.sin(az), 1.2)).normalized()
    fill.rotation_euler = fill_dir.to_track_quat("Z", "Y").to_euler()
    coll.objects.link(fill)

    # Irradiance volume for baked indirect light (bounce from the grass and soil)
    try:
        pd = bpy.data.lightprobes.new("Field_GI", "VOLUME")
        probe = bpy.data.objects.new("Field_GI_Volume", pd)
        probe.location = (CAM_LOC[0], CAM_LOC[1] + 18, 2.5)
        probe.scale = (24, 30, 5)
        if hasattr(pd, "resolution_x"):
            pd.resolution_x, pd.resolution_y, pd.resolution_z = 12, 16, 4
        coll.objects.link(probe)
    except Exception as e:  # pragma: no cover
        print("Light probe skipped:", e)
    return sun


def build_world():
    el, az = sun_vector()
    w = bpy.data.worlds.new("Golden_Hour")
    bpy.context.scene.world = w
    w.use_nodes = True
    nt = w.node_tree
    nt.nodes.clear()
    L = nt.links
    out = nt.nodes.new("ShaderNodeOutputWorld")
    out.location = (600, 0)
    sky = nt.nodes.new("ShaderNodeTexSky")
    sky.location = (0, 100)
    for t in ("MULTIPLE_SCATTERING", "NISHITA", "SINGLE_SCATTERING", "HOSEK_WILKIE"):
        try:
            sky.sky_type = t
            break
        except TypeError:
            continue
    if hasattr(sky, "sun_elevation"):
        sky.sun_elevation = el
        sky.sun_rotation = math.pi / 2 - az  # Blender's sky measures rotation clockwise from +Y
        sky.sun_disc = True
        if hasattr(sky, "sun_intensity"):
            sky.sun_intensity = 0.6
        sky.air_density = 1.0
        sky.aerosol_density = 2.5           # dusty late-afternoon air
        sky.ozone_density = 1.0
        sky.altitude = 50.0
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.location = (300, 100)
    bg.inputs["Strength"].default_value = 0.35
    L.new(sky.outputs["Color"], bg.inputs["Color"])
    L.new(bg.outputs["Background"], out.inputs["Surface"])

    return w


def build_atmosphere(coll):
    """Large volume domain: height-fading haze for light shafts and aerial perspective.

    (A box domain is used instead of a world volume, because EEVEE treats a world
    volume as infinite and it would swallow the sky.)"""
    m, nt, out = new_mat("M_Atmosphere")
    L = nt.links
    geo = nt.nodes.new("ShaderNodeNewGeometry")
    geo.location = (-800, 0)
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    sep.location = (-600, 0)
    L.new(geo.outputs["Position"], sep.inputs["Vector"])
    fade = nt.nodes.new("ShaderNodeMapRange")
    fade.location = (-400, 0)
    fade.inputs["From Min"].default_value = 0.0
    fade.inputs["From Max"].default_value = 45.0
    fade.inputs["To Min"].default_value = 1.0
    fade.inputs["To Max"].default_value = 0.15
    L.new(sep.outputs["Z"], fade.inputs["Value"])
    dens = nt.nodes.new("ShaderNodeMath")
    dens.operation = "MULTIPLY"
    dens.location = (-200, 0)
    dens.inputs[1].default_value = 0.0016
    L.new(fade.outputs["Result"], dens.inputs[0])
    vol = nt.nodes.new("ShaderNodeVolumePrincipled")
    vol.location = (100, 0)
    vol.inputs["Color"].default_value = (0.95, 0.90, 0.84, 1)
    vol.inputs["Anisotropy"].default_value = 0.6    # forward scattering → glow and shafts toward the sun
    L.new(dens.outputs["Value"], vol.inputs["Density"])
    L.new(vol.outputs["Volume"], out.inputs["Volume"])
    bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 60, 30))
    box = bpy.context.active_object
    box.name = "Atmosphere_Volume"
    box.scale = (700, 700, 80)
    box.data.materials.append(m)
    box.display_type = "BOUNDS"
    for c in box.users_collection:
        c.objects.unlink(box)
    coll.objects.link(box)
    return box


def render_settings(scn, cam):
    scn.render.engine = "BLENDER_EEVEE"
    scn.render.resolution_x, scn.render.resolution_y = RES
    scn.render.resolution_percentage = 100
    scn.camera = cam
    scn.frame_start, scn.frame_end = 1, 250
    scn.render.fps = 24
    ee = scn.eevee

    def setp(obj, name, value):
        if hasattr(obj, name):
            try:
                setattr(obj, name, value)
            except Exception as e:
                print("skip", name, e)

    setp(ee, "taa_render_samples", 128)
    setp(ee, "taa_samples", 32)
    # Ray tracing: screen-space traced reflections/refractions (SSR)
    setp(ee, "use_raytracing", True)
    setp(ee, "ray_tracing_method", "SCREEN")
    rto = getattr(ee, "ray_tracing_options", None)
    if rto:
        setp(rto, "resolution_scale", "1")
        setp(rto, "trace_max_roughness", 0.6)
        setp(rto, "screen_trace_quality", 0.75)
        setp(rto, "screen_trace_thickness", 0.3)
        setp(rto, "use_denoise", True)
    # Global illumination: Fast GI screen-space bounce + the irradiance volume probe
    setp(ee, "use_fast_gi", True)
    setp(ee, "fast_gi_method", "GLOBAL_ILLUMINATION")
    setp(ee, "fast_gi_resolution", "2")
    setp(ee, "fast_gi_ray_count", 4)
    setp(ee, "fast_gi_step_count", 12)
    setp(ee, "fast_gi_distance", 6.0)
    setp(ee, "gi_diffuse_bounces", 3)
    setp(ee, "gi_irradiance_pool_size", "64")
    # Crisp shadows: full-resolution virtual shadow maps, multiple rays
    setp(ee, "use_shadows", True)
    setp(ee, "shadow_resolution_scale", 1.0)
    setp(ee, "shadow_ray_count", 2)
    setp(ee, "shadow_step_count", 8)
    setp(ee, "shadow_pool_size", "1024")
    # Volumetrics
    setp(ee, "volumetric_start", 0.5)
    setp(ee, "volumetric_end", 400.0)
    setp(ee, "volumetric_tile_size", "4")
    setp(ee, "volumetric_samples", 96)
    setp(ee, "volumetric_sample_distribution", 0.85)
    setp(ee, "use_volumetric_shadows", True)
    setp(ee, "volumetric_shadow_samples", 32)
    setp(ee, "volumetric_light_clamp", 0.0)
    # Legacy EEVEE (Blender ≤ 4.1) equivalents, ignored on newer versions
    for name, val in (("use_ssr", True), ("use_ssr_refraction", True), ("use_gtao", True),
                      ("use_soft_shadows", True), ("shadow_cascade_size", "4096"),
                      ("use_volumetric_lights", True), ("use_bloom", True)):
        setp(ee, name, val)

    # Colour management: filmic-style highlight roll-off
    for vt in ("AgX", "Filmic"):
        try:
            scn.view_settings.view_transform = vt
            break
        except TypeError:
            pass
    for lk in ("AgX - Medium High Contrast", "Medium High Contrast"):
        try:
            scn.view_settings.look = lk
            break
        except TypeError:
            pass
    scn.view_settings.exposure = 0.0

    # Cycles fallback (if you switch engines): sensible quality defaults
    try:
        scn.cycles.samples = 256
        scn.cycles.use_denoising = True
    except Exception:
        pass


def build_camera(coll):
    cd = bpy.data.cameras.new("Camera")
    cd.lens = 32
    cd.sensor_width = 36
    cd.clip_start = 0.05
    cd.clip_end = 1500
    cd.dof.use_dof = True
    cd.dof.focus_distance = 7.0
    cd.dof.aperture_fstop = 5.6
    cam = bpy.data.objects.new("Camera", cd)
    x, y, _ = CAM_LOC
    cam.location = (x, y, float(terrain_height(np.array(x), np.array(y))) + CAM_LOC[2])
    tx, ty, tz = CAM_TARGET
    d = np.array([tx, ty, float(terrain_height(np.array(tx), np.array(ty))) + tz]) - np.array(cam.location)
    yaw = math.atan2(d[1], d[0]) - math.pi / 2
    pitch = math.atan2(d[2], math.hypot(d[0], d[1]))
    cam.rotation_euler = (math.pi / 2 + pitch, 0, yaw)
    coll.objects.link(cam)
    return cam


# ---------------------------------------------------------------------------
# Main
# ---------------------------------------------------------------------------
def main():
    scn = reset_scene()
    print("Generating PBR textures…")
    tex = build_textures()

    env = collection("Environment")
    lights = collection("Lighting")
    fx = collection("FX_Dust")
    assets = collection("Foliage_Assets")
    grass_c = collection("Grass", assets)
    flower_c = collection("Flowers", assets)
    rock_c = collection("Rocks", assets)
    # Templates only: excluded from the view layer, still used by Geometry Nodes and particles
    bpy.context.view_layer.layer_collection.children["Foliage_Assets"].exclude = True

    # Materials
    m_ground = pbr_material("M_Meadow_Soil", tex["soil_alb"], tex["soil_rough"], tex["soil_nrm"],
                            uv_scale=60, normal_strength=1.0,
                            tint=((0.75, 0.80, 0.65), (1.0, 0.95, 0.85), 0.08))
    m_hills = pbr_material("M_Far_Hills", tex["soil_alb"], tex["soil_rough"], tex["soil_nrm"],
                           uv_scale=8, normal_strength=0.5,
                           tint=((0.22, 0.30, 0.10), (0.42, 0.44, 0.16), 0.05))
    m_rock = pbr_material("M_Rock", tex["rock_alb"], tex["rock_rough"], tex["rock_nrm"],
                          uv_scale=1.5, normal_strength=1.2)
    m_grass = foliage_material("M_Grass_Green", (0.035, 0.07, 0.012), (0.16, 0.24, 0.05), tex["grass_nrm"])
    m_grass2 = foliage_material("M_Grass_Lush", (0.022, 0.055, 0.010), (0.10, 0.20, 0.035), tex["grass_nrm"])
    m_dry = foliage_material("M_Grass_Dry", (0.12, 0.10, 0.04), (0.38, 0.30, 0.14), tex["grass_nrm"],
                             translucency=0.25, rough=0.7)
    m_stem = foliage_material("M_Flower_Stem", (0.04, 0.08, 0.02), (0.12, 0.22, 0.05), tex["grass_nrm"])
    m_daisy = simple_material("M_Petal_White", (0.85, 0.84, 0.80), rough=0.45, translucent=0.3)
    m_poppy = simple_material("M_Petal_Red", (0.70, 0.04, 0.02), rough=0.4, translucent=0.4)
    m_butter = simple_material("M_Petal_Yellow", (0.85, 0.60, 0.02), rough=0.3, translucent=0.3)
    m_centre = simple_material("M_Flower_Centre", (0.60, 0.38, 0.01), rough=0.7)
    m_dark = simple_material("M_Flower_Centre_Dark", (0.02, 0.02, 0.02), rough=0.6)
    m_bark = simple_material("M_Bark", (0.07, 0.05, 0.035), rough=0.9)
    m_leaf = simple_material("M_Tree_Leaves", (0.025, 0.045, 0.012), rough=0.75)

    print("Building terrain…")
    ground = build_terrain(env, m_ground)
    build_far_hills(env, m_hills)

    print("Building foliage assets…")
    grass_clump("Grass_Short", grass_c, m_grass, 22, 0.18, 0.38, 0.09, 0.010)
    grass_clump("Grass_Tall", grass_c, m_grass2, 16, 0.45, 0.85, 0.08, 0.011)
    grass_clump("Grass_Mixed", grass_c, m_grass, 18, 0.30, 0.60, 0.10, 0.009)
    grass_clump("Grass_Dry", grass_c, m_dry, 14, 0.40, 0.90, 0.10, 0.008)
    grass_clump("Grass_Lush_Short", grass_c, m_grass2, 26, 0.15, 0.32, 0.10, 0.012)
    flower("Flower_Daisy", flower_c, m_stem, m_daisy, m_centre, 14, 0.028, 0.009, 0.42)
    flower("Flower_Daisy_Short", flower_c, m_stem, m_daisy, m_centre, 13, 0.024, 0.008, 0.30)
    flower("Flower_Poppy", flower_c, m_stem, m_poppy, m_dark, 4, 0.035, 0.040, 0.55, cup=0.5)
    flower("Flower_Buttercup", flower_c, m_stem, m_butter, m_centre, 5, 0.014, 0.016, 0.38, cup=0.6)
    for i in range(4):
        r = rock(f"Rock_{i}", rock_c, m_rock, SEED + i)
        r.data.transform(Matrix.Scale(0.35, 4))
    for o in list(grass_c.objects) + list(flower_c.objects) + list(rock_c.objects):
        o.location = (0, 0, 0)

    # Horizon tree line (real geometry, placed on the far hills)
    trees_c = collection("Tree_Line", env)
    base_tree = [tree(f"Tree_{i}", trees_c, m_bark, m_leaf, SEED + i) for i in range(3)]
    for k in range(60):
        src = base_tree[k % 3]
        t = src if k < 3 else src.copy()
        if k >= 3:
            trees_c.objects.link(t)
        ang = math.radians(35 + k * 1.9 + random.uniform(-1.5, 1.5))
        rad = random.uniform(125, 175) + 25 * math.sin(k * 0.37)
        x, y = rad * math.cos(ang), rad * math.sin(ang)
        xx, yy = np.clip(x, -FIELD_SIZE / 2, FIELD_SIZE / 2), np.clip(y, -FIELD_SIZE / 2, FIELD_SIZE / 2)
        tt = min(max((rad - FIELD_SIZE * 0.5) / 180, 0), 1)
        z = float(terrain_height(np.array(xx), np.array(yy))) * (1 - tt) \
            + float((fbm2(np.array(x * 0.006), np.array(y * 0.006), 5, SEED + 5) + 1.6) * 14 * tt ** 1.4) - tt
        t.location = (x, y, z - 0.3)
        s = random.uniform(0.9, 1.6)
        t.scale = (s, s, s * random.uniform(0.9, 1.2))
        t.rotation_euler = (0, 0, random.random() * math.tau)

    print("Building Geometry Nodes scatter…")
    layers = [
        dict(name="Grass", collection=grass_c, density=GRASS_DENSITY, patch_scale=0.06,
             patch_lo=0.25, patch_hi=0.5, tilt=0.12, scale=(0.75, 1.35)),
        dict(name="Flowers", collection=flower_c, density=FLOWER_DENSITY, patch_scale=0.12,
             patch_lo=0.52, patch_hi=0.68, tilt=0.15, scale=(0.8, 1.25)),
        dict(name="Rocks", collection=rock_c, density=ROCK_DENSITY, patch_scale=0.2,
             patch_lo=0.45, patch_hi=0.7, tilt=0.4, scale=(0.4, 1.6)),
    ]
    ng = build_scatter_group(layers, CAM_LOC[:2])
    gn = ground.modifiers.new("Field_Scatter", "NODES")
    gn.node_group = ng

    print("Building dust particles…")
    build_dust(fx, assets)

    print("Lighting, world and render settings…")
    build_lighting(lights)
    build_world()
    build_atmosphere(lights)
    cam = build_camera(lights)
    render_settings(scn, cam)
    scn.frame_set(1)

    # Try to bake the irradiance volume (works in the UI / with a GPU)
    try:
        for o in scn.objects:
            o.select_set(o.type == "LIGHT_PROBE")
        bpy.ops.object.lightprobe_cache_bake(subset="ALL")
        print("Irradiance volume baked.")
    except Exception as e:
        print("Light probe not baked here (bake it from Object Data > Bake Light Cache):", e)

    out_dir = script_dir()
    if bpy.app.background:
        path = os.path.join(out_dir, "field_scene.blend")
        bpy.ops.wm.save_as_mainfile(filepath=path, compress=True)
        print("Saved", path)
    if "--render" in ARGV:
        pct = 100
        for a in ARGV:
            if a.startswith("--percent="):
                pct = int(a.split("=")[1])
        scn.render.resolution_percentage = pct
        scn.render.filepath = os.path.join(out_dir, "field_render.png")
        bpy.ops.render.render(write_still=True)
        print("Rendered", scn.render.filepath)


if __name__ == "__main__":
    main()
