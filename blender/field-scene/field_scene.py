"""
Realistic field scene for Blender 4.2+ (EEVEE Next; Cycles also supported).

  * PBR materials with generated albedo / roughness / normal maps (written to ./textures)
  * Geometry Nodes instancing for foliage: grass clumps, wildflowers, rocks and a tree line
  * Emitter particle system for floating dust motes
  * Lighting: low sun with crisp shadows, Nishita sky, ray-traced global illumination
    and screen-space reflections, a baked irradiance volume, atmospheric volumetrics

Run inside Blender:
    blender --background --python field_scene.py -- [--render out.png] [--engine eevee|cycles]
                                                    [--res 1920x1080] [--samples 128] [--save field_scene.blend]
or from Blender's Scripting tab (Run Script), which just builds the scene.
"""
import bpy, bmesh, math, os, random, sys
import numpy as np
from mathutils import Vector, Matrix

HERE = os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd()
TEX = os.path.join(HERE, "textures")
SEED = 7


# ----------------------------------------------------------------------------------------------
# command line
# ----------------------------------------------------------------------------------------------
def args():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    o = {"render": None, "engine": "eevee", "res": "1920x1080", "samples": 0, "save": None}
    i = 0
    while i < len(argv):
        k = argv[i].lstrip("-")
        if k in o and i + 1 < len(argv):
            o[k] = argv[i + 1]
            i += 2
        else:
            i += 1
    return o


# ----------------------------------------------------------------------------------------------
# texture generation (tileable value-noise fBm with numpy) -> PNG maps
# ----------------------------------------------------------------------------------------------
def vnoise(n, period, rng):
    g = rng.random((period, period)).astype(np.float32)
    c = np.arange(n, dtype=np.float32) / n * period
    i0 = np.floor(c).astype(int)
    f = c - i0
    f = f * f * (3 - 2 * f)
    i0 %= period
    i1 = (i0 + 1) % period
    a = g[np.ix_(i0, i0)]; b = g[np.ix_(i0, i1)]; cc = g[np.ix_(i1, i0)]; d = g[np.ix_(i1, i1)]
    fx = f[None, :]; fy = f[:, None]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (cc * (1 - fx) + d * fx) * fy


def fbm(n, base, octaves, rng, gain=0.5):
    out = np.zeros((n, n), np.float32); amp = 1.0; tot = 0.0
    for o in range(octaves):
        out += vnoise(n, base * 2 ** o, rng) * amp
        tot += amp; amp *= gain
    return out / tot


def ridged(n, base, octaves, rng):
    out = np.zeros((n, n), np.float32); amp = 1.0; tot = 0.0
    for o in range(octaves):
        out += (1 - np.abs(vnoise(n, base * 2 ** o, rng) * 2 - 1)) ** 2 * amp
        tot += amp; amp *= 0.5
    return out / tot


def normal_from_height(h, strength):
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * 0.5 * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * 0.5 * strength
    nz = np.ones_like(h)
    l = np.sqrt(dx * dx + dy * dy + nz * nz)
    return np.stack([-dx / l, -dy / l, nz / l], -1) * 0.5 + 0.5          # OpenGL convention (+Y up)


def save_png(name, rgb, non_color=False):
    os.makedirs(TEX, exist_ok=True)
    h, w = rgb.shape[:2]
    if rgb.ndim == 2:
        rgb = np.repeat(rgb[..., None], 3, -1)
    rgba = np.concatenate([np.clip(rgb, 0, 1), np.ones((h, w, 1), np.float32)], -1).astype(np.float32)
    path = os.path.join(TEX, name + ".png")
    img = bpy.data.images.new(name + "_tmp", w, h, alpha=False)
    img.pixels.foreach_set(rgba.ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)
    out = bpy.data.images.load(path, check_existing=True)
    out.colorspace_settings.name = "Non-Color" if non_color else "sRGB"
    return out


def lerp3(a, b, t):
    a = np.asarray(a, np.float32); b = np.asarray(b, np.float32)
    return a + (b - a) * t[..., None]


def make_textures(size=1024):
    rng = np.random.default_rng(SEED)
    T = {}
    # --- soil / dirt path: clods, pebbles, cracks
    n = size
    h = fbm(n, 8, 6, rng) * 0.6 + ridged(n, 16, 4, rng) * 0.4
    peb = np.clip((vnoise(n, 96, rng) - 0.78) * 6, 0, 1) ** 0.6
    h = h * 0.75 + peb * 0.35
    col = lerp3((0.20, 0.14, 0.09), (0.42, 0.33, 0.23), np.clip(h * 1.3 - 0.2, 0, 1))
    col = lerp3(col, (0.55, 0.52, 0.47), peb * 0.8)
    col *= (0.85 + 0.3 * fbm(n, 32, 3, rng))[..., None]
    T["soil_albedo"] = save_png("soil_albedo", col)
    T["soil_rough"] = save_png("soil_roughness", np.clip(0.95 - peb * 0.35 - h * 0.1, 0, 1), True)
    T["soil_normal"] = save_png("soil_normal", normal_from_height(h, 14), True)
    # --- grassy ground (what you see between the clumps): fine litter, dead blades, moss
    h = fbm(n, 24, 6, rng)
    strands = ridged(n, 64, 3, rng)
    dry = fbm(n, 6, 4, rng)
    col = lerp3((0.06, 0.10, 0.03), (0.20, 0.26, 0.08), np.clip(h * 1.4 - 0.2, 0, 1))
    col = lerp3(col, (0.36, 0.30, 0.16), np.clip(dry * 1.6 - 0.75, 0, 1) * 0.8)
    col *= (0.75 + 0.5 * strands)[..., None]
    T["turf_albedo"] = save_png("turf_albedo", col)
    T["turf_rough"] = save_png("turf_roughness", np.clip(0.75 + 0.2 * h, 0, 1), True)
    T["turf_normal"] = save_png("turf_normal", normal_from_height(h * 0.6 + strands * 0.4, 10), True)
    # --- granite rock with lichen
    h = fbm(n, 6, 7, rng) * 0.7 + ridged(n, 12, 5, rng) * 0.3
    speck = np.clip((vnoise(n, 160, rng) - 0.6) * 3, 0, 1)
    lichen = np.clip((fbm(n, 10, 5, rng) - 0.58) * 5, 0, 1)
    col = lerp3((0.30, 0.29, 0.27), (0.55, 0.53, 0.50), h)
    col = lerp3(col, (0.12, 0.11, 0.10), speck * 0.6)
    col = lerp3(col, (0.55, 0.58, 0.40), lichen * 0.7)
    T["rock_albedo"] = save_png("rock_albedo", col)
    T["rock_rough"] = save_png("rock_roughness", np.clip(0.78 + 0.15 * speck - 0.2 * lichen * 0 + 0.05 * h, 0, 1), True)
    T["rock_normal"] = save_png("rock_normal", normal_from_height(h, 22), True)
    # --- bark: vertical furrows
    m = size // 2
    u = np.linspace(0, 1, m, endpoint=False)[None, :]
    furrow = np.abs(np.sin((u * 18 + vnoise(m, 8, rng) * 0.9) * math.pi)) ** 0.5
    h = furrow * 0.7 + fbm(m, 16, 5, rng) * 0.3
    col = lerp3((0.10, 0.08, 0.06), (0.36, 0.31, 0.26), h)
    T["bark_albedo"] = save_png("bark_albedo", col)
    T["bark_rough"] = save_png("bark_roughness", np.full((m, m), 0.9, np.float32), True)
    T["bark_normal"] = save_png("bark_normal", normal_from_height(h, 18), True)
    # --- grass blade: mid-rib and parallel veins along the blade (u = across, v = along)
    w, hh = 128, 512
    uu = np.linspace(0, 1, w)[None, :].repeat(hh, 0)
    veins = 0.5 * np.abs(np.sin(uu * math.pi * 9)) ** 3 + np.exp(-((uu - 0.5) / 0.05) ** 2)
    h = veins + 0.15 * np.repeat(vnoise(w, 16, rng), 4, 0)[:hh]
    os.makedirs(TEX, exist_ok=True)
    T["blade_normal"] = save_png("blade_normal", normal_from_height(h.astype(np.float32), 3), True)
    return T


# ----------------------------------------------------------------------------------------------
# scene helpers
# ----------------------------------------------------------------------------------------------
def clean():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def coll(name, parent=None, hide_render=False):
    c = bpy.data.collections.new(name)
    (parent or bpy.context.scene.collection).children.link(c)
    c.hide_render = hide_render
    return c


def obj_from_bm(name, bm, collection, smooth=True, fix_normals=False):
    if fix_normals:
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    if smooth:
        for p in me.polygons:
            p.use_smooth = True
    ob = bpy.data.objects.new(name, me)
    collection.objects.link(ob)
    return ob


def N(nt, kind, loc=(0, 0), **props):
    n = nt.nodes.new(kind)
    n.location = loc
    for k, v in props.items():
        setattr(n, k, v)
    return n


def inp(node, name, typ=None):
    for s in node.inputs:
        if s.name == name and (typ is None or s.type == typ) and s.enabled:
            return s
    for s in node.inputs:
        if s.name == name and (typ is None or s.type == typ):
            return s
    raise KeyError(name)


def out(node, name, typ=None):
    for s in node.outputs:
        if s.name == name and (typ is None or s.type == typ):
            return s
    raise KeyError(name)


def new_material(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    o = N(nt, "ShaderNodeOutputMaterial", (900, 0))
    return m, nt, o


def img_node(nt, img, loc, vec=None, projection=None):
    t = N(nt, "ShaderNodeTexImage", loc)
    t.image = img
    t.interpolation = "Cubic" if img.colorspace_settings.name == "Non-Color" else "Linear"
    if projection:
        t.projection = projection
        t.projection_blend = 0.25
    if vec is not None:
        nt.links.new(vec, t.inputs["Vector"])
    return t


def pbr_set(nt, T, prefix, vec, bsdf, x=-600, y=300, normal_strength=1.0, projection=None):
    """Hook an albedo / roughness / normal-map set into a Principled BSDF; returns the albedo node."""
    a = img_node(nt, T[prefix + "_albedo"], (x, y), vec, projection)
    r = img_node(nt, T[prefix + "_rough"], (x, y - 300), vec, projection)
    nn = img_node(nt, T[prefix + "_normal"], (x, y - 600), vec, projection)
    nm = N(nt, "ShaderNodeNormalMap", (x + 300, y - 600))
    nm.inputs["Strength"].default_value = normal_strength
    nt.links.new(nn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(r.outputs["Color"], bsdf.inputs["Roughness"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    return a, r, nm


# ----------------------------------------------------------------------------------------------
# materials
# ----------------------------------------------------------------------------------------------
def mat_ground(T):
    m, nt, o = new_material("Ground")
    b = N(nt, "ShaderNodeBsdfPrincipled", (500, 0))
    tc = N(nt, "ShaderNodeTexCoord", (-1400, 0))
    mp = N(nt, "ShaderNodeMapping", (-1200, 0))
    mp.inputs["Scale"].default_value = (0.5, 0.5, 0.5)                  # one tile every 2 m
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    v = mp.outputs["Vector"]
    sa = img_node(nt, T["soil_albedo"], (-800, 600), v)
    sr = img_node(nt, T["soil_rough"], (-800, 300), v)
    sn = img_node(nt, T["soil_normal"], (-800, 0), v)
    ta = img_node(nt, T["turf_albedo"], (-800, -300), v)
    tr = img_node(nt, T["turf_rough"], (-800, -600), v)
    tn = img_node(nt, T["turf_normal"], (-800, -900), v)
    # mask: trodden path (vertex attribute) + noisy bare patches
    at = N(nt, "ShaderNodeAttribute", (-800, 900)); at.attribute_name = "path"
    no = N(nt, "ShaderNodeTexNoise", (-800, 1150)); no.inputs["Scale"].default_value = 0.35; no.inputs["Detail"].default_value = 6
    nt.links.new(tc.outputs["Object"], no.inputs["Vector"])
    cr = N(nt, "ShaderNodeValToRGB", (-550, 1150)); cr.color_ramp.elements[0].position = 0.62; cr.color_ramp.elements[1].position = 0.7
    nt.links.new(no.outputs["Fac"], cr.inputs["Fac"])
    mx = N(nt, "ShaderNodeMath", (-300, 1000), operation="MAXIMUM", use_clamp=True)
    nt.links.new(at.outputs["Fac"], mx.inputs[0]); nt.links.new(cr.outputs["Color"], mx.inputs[1])
    mask = mx.outputs[0]
    def mix(a, b, loc, data="RGBA"):
        x = N(nt, "ShaderNodeMix", loc); x.data_type = data
        nt.links.new(mask, x.inputs["Factor"])
        nt.links.new(a, inp(x, "A", "RGBA")); nt.links.new(b, inp(x, "B", "RGBA"))
        return out(x, "Result", "RGBA")
    nt.links.new(mix(ta.outputs["Color"], sa.outputs["Color"], (-100, 500)), b.inputs["Base Color"])
    nt.links.new(mix(tr.outputs["Color"], sr.outputs["Color"], (-100, 200)), b.inputs["Roughness"])
    nm = N(nt, "ShaderNodeNormalMap", (200, -300))
    nt.links.new(mix(tn.outputs["Color"], sn.outputs["Color"], (-100, -300)), nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    nt.links.new(b.outputs[0], o.inputs["Surface"])
    return m


def leafy(name, T, base, tip, translucent, sss=0.15, uv_gradient=True, normal=True, rough=0.45):
    """Thin foliage: Principled (gradient + per-instance hue jitter + blade normal map) mixed with Translucent."""
    m, nt, o = new_material(name)
    b = N(nt, "ShaderNodeBsdfPrincipled", (300, 100))
    b.inputs["Roughness"].default_value = rough
    b.inputs["Subsurface Weight"].default_value = sss
    b.inputs["Subsurface Radius"].default_value = (0.2, 0.4, 0.1)
    b.inputs["Specular IOR Level"].default_value = 0.35
    uv = N(nt, "ShaderNodeUVMap", (-1100, 0))
    sep = N(nt, "ShaderNodeSeparateXYZ", (-900, 0))
    nt.links.new(uv.outputs["UV"], sep.inputs["Vector"])
    ramp = N(nt, "ShaderNodeValToRGB", (-650, 200))
    els = ramp.color_ramp.elements
    els[0].color = tuple(c * 0.45 for c in base) + (1,)          # shaded root
    els[1].color = (*tip, 1)                                     # sunlit tip
    els.new(0.18).color = (*base, 1)
    if uv_gradient:
        nt.links.new(sep.outputs["Y"], ramp.inputs["Fac"])
    else:
        ramp.inputs["Fac"].default_value = 0.6
    # per-instance variation (works for Geometry Nodes instances in EEVEE and Cycles)
    oi = N(nt, "ShaderNodeObjectInfo", (-650, -150))
    hsv = N(nt, "ShaderNodeHueSaturation", (-300, 150))
    mr = N(nt, "ShaderNodeMapRange", (-450, -150)); mr.inputs["To Min"].default_value = 0.46; mr.inputs["To Max"].default_value = 0.54
    nt.links.new(oi.outputs["Random"], mr.inputs["Value"]); nt.links.new(mr.outputs["Result"], hsv.inputs["Hue"])
    mv = N(nt, "ShaderNodeMapRange", (-450, -350)); mv.inputs["To Min"].default_value = 0.75; mv.inputs["To Max"].default_value = 1.2
    nt.links.new(oi.outputs["Random"], mv.inputs["Value"]); nt.links.new(mv.outputs["Result"], hsv.inputs["Value"])
    nt.links.new(ramp.outputs["Color"], hsv.inputs["Color"])
    nt.links.new(hsv.outputs["Color"], b.inputs["Base Color"])
    if normal and "blade_normal" in T:
        tx = img_node(nt, T["blade_normal"], (-300, -450), uv.outputs["UV"])
        nm = N(nt, "ShaderNodeNormalMap", (0, -450)); nm.inputs["Strength"].default_value = 0.6
        nt.links.new(tx.outputs["Color"], nm.inputs["Color"]); nt.links.new(nm.outputs["Normal"], b.inputs["Normal"])
    tl = N(nt, "ShaderNodeBsdfTranslucent", (300, -300)); tl.inputs["Color"].default_value = (*translucent, 1)
    ms = N(nt, "ShaderNodeMixShader", (650, 0)); ms.inputs["Fac"].default_value = 0.32
    nt.links.new(b.outputs[0], ms.inputs[1]); nt.links.new(tl.outputs[0], ms.inputs[2])
    nt.links.new(ms.outputs[0], o.inputs["Surface"])
    m.use_backface_culling = False
    return m


def mat_rock(T):
    m, nt, o = new_material("Granite")
    b = N(nt, "ShaderNodeBsdfPrincipled", (500, 0))
    tc = N(nt, "ShaderNodeTexCoord", (-1200, 0))
    mp = N(nt, "ShaderNodeMapping", (-1000, 0)); mp.inputs["Scale"].default_value = (0.8, 0.8, 0.8)
    nt.links.new(tc.outputs["Object"], mp.inputs["Vector"])
    a, r, nm = pbr_set(nt, T, "rock", mp.outputs["Vector"], b, x=-700, projection="BOX", normal_strength=1.2)
    # moss on the upward faces
    gn = N(nt, "ShaderNodeNewGeometry", (-700, 650))
    sep = N(nt, "ShaderNodeSeparateXYZ", (-500, 650)); nt.links.new(gn.outputs["Normal"], sep.inputs["Vector"])
    no = N(nt, "ShaderNodeTexNoise", (-500, 900)); no.inputs["Scale"].default_value = 3
    add = N(nt, "ShaderNodeMath", (-300, 750), operation="ADD"); nt.links.new(sep.outputs["Z"], add.inputs[0]); nt.links.new(no.outputs["Fac"], add.inputs[1])
    cr = N(nt, "ShaderNodeValToRGB", (-100, 750)); cr.color_ramp.elements[0].position = 1.25; cr.color_ramp.elements[1].position = 1.45
    nt.links.new(add.outputs[0], cr.inputs["Fac"])
    x = N(nt, "ShaderNodeMix", (200, 400)); x.data_type = "RGBA"
    nt.links.new(cr.outputs["Color"], x.inputs["Factor"]); nt.links.new(a.outputs["Color"], inp(x, "A", "RGBA"))
    inp(x, "B", "RGBA").default_value = (0.08, 0.14, 0.03, 1)
    nt.links.new(out(x, "Result", "RGBA"), b.inputs["Base Color"])
    nt.links.new(b.outputs[0], o.inputs["Surface"])
    return m


def mat_bark(T):
    m, nt, o = new_material("Bark")
    b = N(nt, "ShaderNodeBsdfPrincipled", (500, 0))
    uv = N(nt, "ShaderNodeUVMap", (-1100, 0))
    mp = N(nt, "ShaderNodeMapping", (-900, 0)); mp.inputs["Scale"].default_value = (2, 3, 1)
    nt.links.new(uv.outputs["UV"], mp.inputs["Vector"])
    a, _, _ = pbr_set(nt, T, "bark", mp.outputs["Vector"], b, x=-600, normal_strength=1.5)
    nt.links.new(a.outputs["Color"], b.inputs["Base Color"])
    nt.links.new(b.outputs[0], o.inputs["Surface"])
    return m


def mat_canopy(name="Canopy", dark=(0.015, 0.035, 0.01), light=(0.09, 0.16, 0.03), scale=9, translucency=0.25):
    """Tree crowns: leaf-cluster bump (voronoi), translucency, colour variation."""
    m, nt, o = new_material(name)
    b = N(nt, "ShaderNodeBsdfPrincipled", (500, 100)); b.inputs["Roughness"].default_value = 0.55
    tc = N(nt, "ShaderNodeTexCoord", (-1200, 0))
    vo = N(nt, "ShaderNodeTexVoronoi", (-900, 0)); vo.inputs["Scale"].default_value = scale
    nt.links.new(tc.outputs["Object"], vo.inputs["Vector"])
    bump = N(nt, "ShaderNodeBump", (100, -300)); bump.inputs["Strength"].default_value = 0.9
    nt.links.new(vo.outputs["Distance"], bump.inputs["Height"]); nt.links.new(bump.outputs["Normal"], b.inputs["Normal"])
    no = N(nt, "ShaderNodeTexNoise", (-900, 300)); no.inputs["Scale"].default_value = 2.5
    nt.links.new(tc.outputs["Object"], no.inputs["Vector"])
    cr = N(nt, "ShaderNodeValToRGB", (-600, 300))
    cr.color_ramp.elements[0].color = (*dark, 1); cr.color_ramp.elements[1].color = (*light, 1)
    nt.links.new(no.outputs["Fac"], cr.inputs["Fac"])
    mul = N(nt, "ShaderNodeMix", (-200, 300)); mul.data_type = "RGBA"; mul.blend_type = "MULTIPLY"
    inp(mul, "Factor", "VALUE").default_value = 0.7
    nt.links.new(cr.outputs["Color"], inp(mul, "A", "RGBA")); nt.links.new(vo.outputs["Color"], inp(mul, "B", "RGBA"))
    nt.links.new(out(mul, "Result", "RGBA"), b.inputs["Base Color"])
    tl = N(nt, "ShaderNodeBsdfTranslucent", (500, -300)); tl.inputs["Color"].default_value = (0.12, 0.25, 0.03, 1)
    ms = N(nt, "ShaderNodeMixShader", (750, 0)); ms.inputs["Fac"].default_value = translucency
    nt.links.new(b.outputs[0], ms.inputs[1]); nt.links.new(tl.outputs[0], ms.inputs[2]); nt.links.new(ms.outputs[0], o.inputs["Surface"])
    return m


def mat_simple(name, color, rough=0.5, emission=None, strength=0.0, sss=0.0):
    m, nt, o = new_material(name)
    b = N(nt, "ShaderNodeBsdfPrincipled", (500, 0))
    b.inputs["Base Color"].default_value = (*color, 1)
    b.inputs["Roughness"].default_value = rough
    b.inputs["Subsurface Weight"].default_value = sss
    if emission:
        b.inputs["Emission Color"].default_value = (*emission, 1)
        b.inputs["Emission Strength"].default_value = strength
    nt.links.new(b.outputs[0], o.inputs["Surface"])
    return m


# ----------------------------------------------------------------------------------------------
# meshes for instancing
# ----------------------------------------------------------------------------------------------
def strip(bm, uvl, base, height, width, lean_dir, lean, segs=5, twist=0.0, droop=1.6, start_v=0.0):
    """A curved, tapered blade (two-sided card) from base point; UV: u across, v along."""
    rows = []
    for i in range(segs + 1):
        t = i / segs
        up = height * t
        off = lean * height * t ** droop
        c = Vector((base.x + lean_dir.x * off, base.y + lean_dir.y * off, base.z + up - (lean * 0.35 * height) * t ** 3))
        side = Vector((-lean_dir.y, lean_dir.x, 0)) * (width * (1 - t) ** 0.85 + 0.0004)
        rot = Matrix.Rotation(twist * t, 3, "Z")
        side = rot @ side
        rows.append((bm.verts.new(c - side), bm.verts.new(c + side), t))
    for i in range(segs):
        a, b2, ta = rows[i]; c2, d, tb = rows[i + 1]
        f = bm.faces.new((a, b2, d, c2))
        for lp, uvv in zip(f.loops, ((0, ta), (1, ta), (1, tb), (0, tb))):
            lp[uvl].uv = (uvv[0], start_v + (1 - start_v) * uvv[1])
    return rows[-1]


def grass_clump(name, col, rng, blades=26, radius=0.09, hmin=0.25, hmax=0.65):
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new()
    for _ in range(blades):
        a = rng.uniform(0, math.tau); r = radius * math.sqrt(rng.random())
        base = Vector((math.cos(a) * r, math.sin(a) * r, -0.02))
        d = Vector((math.cos(a + rng.uniform(-.6, .6)), math.sin(a + rng.uniform(-.6, .6)), 0)).normalized()
        strip(bm, uvl, base, rng.uniform(hmin, hmax), rng.uniform(0.0035, 0.0065), d, rng.uniform(0.15, 0.55),
              segs=5, twist=rng.uniform(-1, 1))
    return obj_from_bm(name, bm, col)


def daisy(name, col, rng, petal_col_mat, center_mat, stem_mat, h=0.45, petals=16, size=0.022):
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new()
    d = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), 0)).normalized()
    top = strip(bm, uvl, Vector((0, 0, -0.02)), h, 0.0022, d, 0.12, segs=6)
    tip = (top[0].co + top[1].co) / 2
    nstem = len(bm.faces)
    for i in range(petals):
        a = i / petals * math.tau + rng.uniform(-.08, .08)
        dir2 = Vector((math.cos(a), math.sin(a), 0))
        side = Vector((-dir2.y, dir2.x, 0)) * size * 0.22
        p0 = tip; p1 = tip + dir2 * size * 0.5 + Vector((0, 0, 0.003)); p2 = tip + dir2 * size + Vector((0, 0, -0.002))
        vs = [bm.verts.new(p0 - side * .3), bm.verts.new(p1 - side), bm.verts.new(p2), bm.verts.new(p1 + side), bm.verts.new(p0 + side * .3)]
        f = bm.faces.new(vs)
        f.material_index = 1
        for lp in f.loops:
            lp[uvl].uv = (0.5, (lp.vert.co - tip).length / size)
    bm.verts.ensure_lookup_table()
    disc = bmesh.ops.create_uvsphere(bm, u_segments=10, v_segments=6, radius=size * 0.28)
    for v in disc["verts"]:
        v.co = Vector((v.co.x, v.co.y, v.co.z * 0.55)) + tip + Vector((0, 0, 0.003))
    for f in {f for v in disc["verts"] for f in v.link_faces}:
        f.material_index = 2
    ob = obj_from_bm(name, bm, col)
    for m in (stem_mat, petal_col_mat, center_mat):
        ob.data.materials.append(m)
    return ob


def poppy(name, col, rng, petal_mat, center_mat, stem_mat, h=0.5):
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new()
    d = Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), 0)).normalized()
    top = strip(bm, uvl, Vector((0, 0, -0.02)), h, 0.0025, d, 0.18, segs=6)
    tip = (top[0].co + top[1].co) / 2
    for i in range(4):
        a = i / 4 * math.tau + rng.uniform(-.2, .2)
        dir2 = Vector((math.cos(a), math.sin(a), 0))
        side = Vector((-dir2.y, dir2.x, 0))
        pts = []
        for j in range(7):
            s = j / 6 * math.pi
            r = 0.03 * math.sin(s) ** 0.7
            pts.append(tip + dir2 * (0.008 + r * 0.9) + side * math.cos(s) * 0.024 + Vector((0, 0, 0.004 + r * 0.55)))
        f = bm.faces.new([bm.verts.new(tip + Vector((0, 0, 0.002)))] + [bm.verts.new(p) for p in pts])
        f.material_index = 1
        for lp in f.loops:
            lp[uvl].uv = (0.5, min(1.0, (lp.vert.co - tip).length / 0.035))
    disc = bmesh.ops.create_uvsphere(bm, u_segments=8, v_segments=5, radius=0.006)
    for v in disc["verts"]:
        v.co += tip + Vector((0, 0, 0.008))
    for f in {f for v in disc["verts"] for f in v.link_faces}:
        f.material_index = 2
    ob = obj_from_bm(name, bm, col)
    for m in (stem_mat, petal_mat, center_mat):
        ob.data.materials.append(m)
    return ob


def rock(name, col, rng, mat, size=0.35):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=4, radius=size)
    o = Vector((rng.uniform(0, 50), rng.uniform(0, 50), rng.uniform(0, 50)))
    import mathutils.noise as mn
    sx, sy, sz = rng.uniform(.8, 1.4), rng.uniform(.7, 1.2), rng.uniform(.45, .8)
    for v in bm.verts:
        p = v.co
        n = mn.fractal(p * 2.2 + o, 0.6, 2.0, 5) * 0.22 + mn.noise(p * 7 + o) * 0.04
        v.co = p * (1 + n)
        v.co = Vector((v.co.x * sx, v.co.y * sy, max(v.co.z * sz, -size * 0.15)))
    ob = obj_from_bm(name, bm, col)
    ob.data.materials.append(mat)
    return ob


def _trunk(bm, uvl, base, top, r0, r1, segs=10):
    d = (top - base); L = d.length
    res = bmesh.ops.create_cone(bm, cap_ends=False, segments=segs, radius1=r0, radius2=r1, depth=L,
                                matrix=Matrix.Translation((base + top) / 2) @ d.to_track_quat("Z", "Y").to_matrix().to_4x4())
    for f in {f for v in res["verts"] for f in v.link_faces}:
        f.material_index = 0
        for lp in f.loops:
            c = lp.vert.co - base
            lp[uvl].uv = ((math.atan2(c.y, c.x) / math.tau) % 1.0, c.length / 3.0)


def tree(name, col, rng, bark, canopy):
    """Broadleaf: leaning trunk, a few limbs, and a crown built from many lumpy leaf masses."""
    import mathutils.noise as mn
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new()
    h = rng.uniform(9, 14)
    top = Vector((rng.uniform(-.6, .6), rng.uniform(-.6, .6), h * 0.55))
    _trunk(bm, uvl, Vector((0, 0, -0.3)), top, 0.38, 0.2)
    limbs = []
    for k in range(rng.randint(3, 5)):
        a = rng.uniform(0, math.tau)
        end = top + Vector((math.cos(a) * rng.uniform(1.5, 2.8), math.sin(a) * rng.uniform(1.5, 2.8), rng.uniform(1.5, 3.5)))
        _trunk(bm, uvl, top - Vector((0, 0, rng.uniform(0, 1.5))), end, 0.15, 0.06, segs=7)
        limbs.append(end)
    crown_c = top + Vector((0, 0, h * 0.25))
    for k in range(rng.randint(16, 24)):
        if limbs and rng.random() < .6:
            c = rng.choice(limbs) + Vector((rng.uniform(-1, 1), rng.uniform(-1, 1), rng.uniform(-.5, 1.2)))
        else:
            c = crown_c + Vector((rng.gauss(0, 1.8), rng.gauss(0, 1.8), rng.gauss(0, 1.3)))
        r = rng.uniform(0.9, 1.8)
        res = bmesh.ops.create_icosphere(bm, subdivisions=2, radius=r)
        o = Vector((rng.uniform(0, 99), rng.uniform(0, 99), 0))
        for v in res["verts"]:
            p = v.co.copy()
            v.co = c + p * (1 + mn.fractal(p * 1.3 + o, 0.6, 2.0, 4) * 0.45)
        for f in {f for v in res["verts"] for f in v.link_faces}:
            f.material_index = 1
    ob = obj_from_bm(name, bm, col, fix_normals=True)
    ob.data.materials.append(bark); ob.data.materials.append(canopy)
    return ob


def conifer(name, col, rng, bark, needles):
    import mathutils.noise as mn
    bm = bmesh.new(); uvl = bm.loops.layers.uv.new()
    h = rng.uniform(11, 17)
    _trunk(bm, uvl, Vector((0, 0, -0.3)), Vector((0, 0, h * 0.95)), 0.3, 0.05)
    tiers = rng.randint(9, 13)
    for i in range(tiers):
        t = i / tiers
        z = h * (0.18 + 0.8 * t)
        r = (1 - t) ** 0.9 * h * 0.24 + 0.3
        res = bmesh.ops.create_cone(bm, cap_ends=False, segments=14, radius1=r, radius2=0.05, depth=r * 1.1,
                                    matrix=Matrix.Translation((0, 0, z)))
        o = Vector((rng.uniform(0, 99), i * 3.1, 0))
        for v in res["verts"]:
            p = v.co.copy()
            v.co = p + Vector((p.x, p.y, 0)) * mn.fractal(p * 1.7 + o, 0.6, 2.0, 3) * 0.35 + Vector((0, 0, -abs(p.x + p.y) * 0.08))
        for f in {f for v in res["verts"] for f in v.link_faces}:
            f.material_index = 1
    ob = obj_from_bm(name, bm, col, fix_normals=True)
    ob.data.materials.append(bark); ob.data.materials.append(needles)
    return ob


# ----------------------------------------------------------------------------------------------
# ground
# ----------------------------------------------------------------------------------------------
SIZE = 90.0


def ground_height(x, y):
    import mathutils.noise as mn
    p = Vector((x * 0.025, y * 0.025, 0.3))
    return mn.fractal(p, 0.55, 2.0, 5) * 1.6 + mn.noise(Vector((x * 0.2, y * 0.2, 1.7))) * 0.06 + max(0.0, (y - 25) * 0.05)


def path_mask(x, y):
    cx = math.sin(y * 0.09) * 2.2 + y * 0.12                          # a winding trodden path
    d = abs(x - cx)
    return max(0.0, min(1.0, (1.25 - d) / 0.6))


def make_backdrop(col):
    """Distant mountain range; its shader blends toward the haze colour with distance (aerial perspective)."""
    import mathutils.noise as mn
    m, nt, o = new_material("DistantMountains")
    b = N(nt, "ShaderNodeBsdfPrincipled", (300, 100)); b.inputs["Roughness"].default_value = 0.9
    gm = N(nt, "ShaderNodeNewGeometry", (-900, 0)); sep = N(nt, "ShaderNodeSeparateXYZ", (-700, 0))
    nt.links.new(gm.outputs["Normal"], sep.inputs["Vector"])
    cr = N(nt, "ShaderNodeValToRGB", (-500, 0))
    cr.color_ramp.elements[0].position = 0.55; cr.color_ramp.elements[0].color = (0.16, 0.15, 0.14, 1)   # steep rock
    cr.color_ramp.elements[1].position = 0.8; cr.color_ramp.elements[1].color = (0.05, 0.08, 0.04, 1)    # forested slopes
    nt.links.new(sep.outputs["Z"], cr.inputs["Fac"])
    no = N(nt, "ShaderNodeTexNoise", (-500, 300)); no.inputs["Scale"].default_value = 0.08
    bump = N(nt, "ShaderNodeBump", (0, -250)); bump.inputs["Strength"].default_value = 0.4
    nt.links.new(no.outputs["Fac"], bump.inputs["Height"]); nt.links.new(bump.outputs["Normal"], b.inputs["Normal"])
    nt.links.new(cr.outputs["Color"], b.inputs["Base Color"])
    haze = N(nt, "ShaderNodeEmission", (300, -250)); haze.inputs["Color"].default_value = (0.78, 0.84, 0.92, 1); haze.inputs["Strength"].default_value = 0.55
    ms = N(nt, "ShaderNodeMixShader", (650, 0)); ms.inputs["Fac"].default_value = 0.62
    nt.links.new(b.outputs[0], ms.inputs[1]); nt.links.new(haze.outputs[0], ms.inputs[2]); nt.links.new(ms.outputs[0], o.inputs["Surface"])
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=300, y_segments=60, size=1.0)
    for v in bm.verts:
        x = v.co.x * 900; y = 260 + (v.co.y + 1) * 120
        r = mn.ridged_multi_fractal(Vector((x * 0.004, y * 0.004, 0.5)), 1.0, 2.1, 6, 1.0, 2.0)
        edge = min(1.0, (v.co.y + 1) * 1.5)
        v.co = Vector((x, y, (r * 55 + mn.fractal(Vector((x * 0.002, 3, 0)), 0.5, 2.0, 3) * 60 + 20) * edge - 15))
    ob = obj_from_bm("DistantMountains", bm, col, fix_normals=True)
    ob.data.materials.append(m)
    return ob


def make_ground(col, mat, res=260):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=res, y_segments=res, size=SIZE / 2)
    for v in bm.verts:
        v.co.z = ground_height(v.co.x, v.co.y) - 0.06 * path_mask(v.co.x, v.co.y)
    ob = obj_from_bm("Ground", bm, col)
    me = ob.data
    pa = me.attributes.new("path", "FLOAT", "POINT")
    pa.data.foreach_set("value", [path_mask(v.co.x, v.co.y) for v in me.vertices])
    me.materials.append(mat)
    return ob


# ----------------------------------------------------------------------------------------------
# Geometry Nodes: foliage scattering
# ----------------------------------------------------------------------------------------------
def scatter_nodes(collections):
    ng = bpy.data.node_groups.new("FieldScatter", "GeometryNodeTree")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    gi = N(ng, "NodeGroupInput", (-1600, 0)); go = N(ng, "NodeGroupOutput", (1400, 0))
    join = N(ng, "GeometryNodeJoinGeometry", (1200, 0))
    ng.links.new(gi.outputs[0], join.inputs[0])
    path = N(ng, "GeometryNodeInputNamedAttribute", (-1400, -600)); path.data_type = "FLOAT"
    inp(path, "Name").default_value = "path"
    pos = N(ng, "GeometryNodeInputPosition", (-1400, -800))
    sepp = N(ng, "ShaderNodeSeparateXYZ", (-1200, -800)); ng.links.new(pos.outputs[0], sepp.inputs[0])

    def layer(y, coll, density, dmin, seed, smin, smax, noise_scale, lo, hi, avoid_path=1.0, band=None, tilt=0.12):
        dist = N(ng, "GeometryNodeDistributePointsOnFaces", (-200, y)); dist.distribute_method = "POISSON"
        ng.links.new(gi.outputs[0], inp(dist, "Mesh"))
        inp(dist, "Distance Min").default_value = dmin
        inp(dist, "Density Max").default_value = density
        inp(dist, "Seed").default_value = seed
        no = N(ng, "ShaderNodeTexNoise", (-1000, y + 150)); no.inputs["Scale"].default_value = noise_scale
        no.inputs["Detail"].default_value = 3; no.noise_dimensions = "3D"
        mr = N(ng, "ShaderNodeMapRange", (-800, y + 150)); mr.clamp = True
        mr.inputs["From Min"].default_value = lo; mr.inputs["From Max"].default_value = hi
        ng.links.new(no.outputs["Fac"], mr.inputs["Value"])
        fac = mr.outputs["Result"]
        # thin out on the trodden path
        inv = N(ng, "ShaderNodeMath", (-800, y - 50), operation="MULTIPLY_ADD")
        ng.links.new(path.outputs["Attribute"] if "Attribute" in path.outputs else path.outputs[0], inv.inputs[0])
        inv.inputs[1].default_value = -avoid_path; inv.inputs[2].default_value = 1.0
        m1 = N(ng, "ShaderNodeMath", (-600, y + 50), operation="MULTIPLY", use_clamp=True)
        ng.links.new(fac, m1.inputs[0]); ng.links.new(inv.outputs[0], m1.inputs[1])
        fac = m1.outputs[0]
        if band:                                    # restrict to a band of Y (tree line)
            bm_ = N(ng, "ShaderNodeMapRange", (-800, y - 250)); bm_.clamp = True
            bm_.inputs["From Min"].default_value = band[0]; bm_.inputs["From Max"].default_value = band[1]
            ng.links.new(sepp.outputs["Y"], bm_.inputs["Value"])
            m2 = N(ng, "ShaderNodeMath", (-400, y - 50), operation="MULTIPLY", use_clamp=True)
            ng.links.new(fac, m2.inputs[0]); ng.links.new(bm_.outputs["Result"], m2.inputs[1])
            fac = m2.outputs[0]
        ng.links.new(fac, inp(dist, "Density Factor"))
        ci = N(ng, "GeometryNodeCollectionInfo", (0, y - 300)); ci.transform_space = "ORIGINAL"
        inp(ci, "Collection").default_value = coll
        inp(ci, "Separate Children").default_value = True
        inp(ci, "Reset Children").default_value = True
        iop = N(ng, "GeometryNodeInstanceOnPoints", (500, y))
        ng.links.new(out(dist, "Points"), inp(iop, "Points"))
        ng.links.new(ci.outputs[0], inp(iop, "Instance"))
        inp(iop, "Pick Instance").default_value = True
        ri = N(ng, "FunctionNodeRandomValue", (200, y - 450)); ri.data_type = "INT"
        inp(ri, "Min", "INT").default_value = 0; inp(ri, "Max", "INT").default_value = 99
        inp(ri, "Seed", "INT").default_value = seed + 11
        ng.links.new(out(ri, "Value", "INT"), inp(iop, "Instance Index"))
        rr = N(ng, "FunctionNodeRandomValue", (200, y - 650)); rr.data_type = "FLOAT_VECTOR"
        inp(rr, "Min", "VECTOR").default_value = (-tilt, -tilt, 0)
        inp(rr, "Max", "VECTOR").default_value = (tilt, tilt, math.tau)
        inp(rr, "Seed", "INT").default_value = seed + 23
        ng.links.new(out(rr, "Value", "VECTOR"), inp(iop, "Rotation"))
        rs = N(ng, "FunctionNodeRandomValue", (200, y - 850)); rs.data_type = "FLOAT"
        inp(rs, "Min", "VALUE").default_value = smin; inp(rs, "Max", "VALUE").default_value = smax
        inp(rs, "Seed", "INT").default_value = seed + 37
        ng.links.new(out(rs, "Value", "VALUE"), inp(iop, "Scale"))
        ng.links.new(out(iop, "Instances"), join.inputs[0])

    c = collections
    layer(1600, c["grass"], 18.0, 0.09, 1, 0.75, 1.4, 0.25, 0.1, 0.4, avoid_path=0.9)
    layer(400, c["grass"], 3.0, 0.20, 2, 0.6, 1.0, 0.25, 0.2, 0.45, avoid_path=0.4)       # short tufts at path edges
    layer(-800, c["flowers"], 5.0, 0.12, 3, 0.9, 1.4, 0.45, 0.45, 0.65, avoid_path=1.0)
    layer(-2000, c["rocks"], 0.05, 1.5, 4, 0.4, 1.6, 1.0, 0.3, 0.6, avoid_path=0.0, tilt=0.4)
    layer(-3200, c["trees"], 0.10, 3.8, 5, 0.55, 0.95, 0.5, 0.15, 0.35, avoid_path=1.0, band=(32.0, 37.0), tilt=0.04)
    ng.links.new(join.outputs[0], go.inputs[0])
    return ng


# ----------------------------------------------------------------------------------------------
# particles: floating dust
# ----------------------------------------------------------------------------------------------
def make_dust(scene_col, proto_col, cam_loc):
    mote_mat = mat_simple("DustMote", (0.95, 0.88, 0.75), rough=0.4, emission=(1.0, 0.85, 0.6), strength=0.8)
    bm = bmesh.new(); bmesh.ops.create_icosphere(bm, subdivisions=1, radius=0.004)
    mote = obj_from_bm("DustMote", bm, proto_col); mote.data.materials.append(mote_mat)
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1.0)
    em = obj_from_bm("DustEmitter", bm, scene_col, smooth=False)
    em.location = (cam_loc.x, cam_loc.y + 9, cam_loc.z + 1.2)
    em.scale = (14, 16, 3.5)
    em.display_type = "WIRE"
    em.show_instancer_for_render = False
    em.show_instancer_for_viewport = False
    ps = em.modifiers.new("Dust", "PARTICLE_SYSTEM").particle_system
    s = ps.settings
    s.name = "FloatingDust"
    s.type = "EMITTER"
    s.count = 2500
    s.frame_start = 1                 # all motes are born on frame 1 and drift from there
    s.frame_end = 1
    s.lifetime = 2000
    s.lifetime_random = 0.3
    s.emit_from = "VOLUME"
    s.distribution = "RAND"
    s.use_emit_random = True
    s.normal_factor = 0.0
    s.factor_random = 0.03
    s.physics_type = "NEWTON"
    s.mass = 0.001
    s.brownian_factor = 0.04
    s.drag_factor = 0.4
    s.effector_weights.gravity = 0.0
    s.render_type = "OBJECT"
    s.instance_object = mote
    s.particle_size = 1.0
    s.size_random = 0.8
    s.use_rotations = True
    s.rotation_factor_random = 1.0
    s.display_method = "DOT"
    ps.seed = SEED
    # a gentle breeze field so the motes drift
    bpy.ops.object.effector_add(type="TURBULENCE", location=em.location)
    tb = bpy.context.object
    tb.name = "DustDrift"
    tb.field.strength = 0.02
    tb.field.size = 2.0
    for c in tb.users_collection:
        c.objects.unlink(tb)
    scene_col.objects.link(tb)
    return em


# ----------------------------------------------------------------------------------------------
# lighting, world, volumetrics, render settings
# ----------------------------------------------------------------------------------------------
SUN_ELEV = math.radians(19)
SUN_AZ = math.radians(32)         # sun behind the tree line, low: back-light, god rays, glowing grass


def make_lighting(scene, col, ground_obj):
    sd = bpy.data.lights.new("Sun", "SUN")
    sd.energy = 6.0
    sd.color = (1.0, 0.86, 0.68)
    sd.angle = math.radians(0.45)                     # small angular size -> crisp shadows
    sd.use_shadow = True
    if hasattr(sd, "shadow_maximum_resolution"):
        sd.shadow_maximum_resolution = 0.001          # EEVEE Next virtual shadow maps: finest texels
    if hasattr(sd, "use_contact_shadow"):
        sd.use_contact_shadow = True
        sd.contact_shadow_distance = 0.15
    if hasattr(sd, "shadow_cascade_max_distance"):
        sd.shadow_cascade_max_distance = 120
    sun = bpy.data.objects.new("Sun", sd)
    col.objects.link(sun)
    # light travels from (az, elev) towards the scene; sun lamps point down their -Z
    d = Vector((math.sin(SUN_AZ) * math.cos(SUN_ELEV), math.cos(SUN_AZ) * math.cos(SUN_ELEV), math.sin(SUN_ELEV)))
    sun.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()

    # world: physical sky matched to the sun + an atmosphere volume (aerial perspective, light shafts)
    w = bpy.data.worlds.new("FieldSky"); scene.world = w; w.use_nodes = True
    nt = w.node_tree; nt.nodes.clear()
    o = N(nt, "ShaderNodeOutputWorld", (600, 0))
    sky = N(nt, "ShaderNodeTexSky", (0, 100)); sky.sky_type = "NISHITA"
    sky.sun_elevation = SUN_ELEV; sky.sun_rotation = SUN_AZ          # Nishita: 0 = +Y, positive turns toward +X
    sky.sun_disc = False; sky.altitude = 1800; sky.air_density = 1.2; sky.dust_density = 2.5; sky.ozone_density = 1.0
    bg = N(nt, "ShaderNodeBackground", (300, 100)); bg.inputs["Strength"].default_value = 0.28
    nt.links.new(sky.outputs[0], bg.inputs[0]); nt.links.new(bg.outputs[0], o.inputs["Surface"])
    # atmosphere: a large box of thin, forward-scattering haze around the field (a world volume would
    # also swallow the sky, because it extends to infinity)
    m, vt, vo = new_material("AtmosphereHaze")
    vol = N(vt, "ShaderNodeVolumePrincipled", (300, -200))
    vol.inputs["Color"].default_value = (0.85, 0.88, 0.95, 1)
    vol.inputs["Density"].default_value = 0.0055
    vol.inputs["Anisotropy"].default_value = 0.6               # forward scattering -> bright shafts toward the sun
    vt.links.new(vol.outputs[0], vo.inputs["Volume"])
    bm = bmesh.new(); bmesh.ops.create_cube(bm, size=1.0)
    haze = obj_from_bm("AtmosphereVolume", bm, col, smooth=False)
    haze.location = (0, 18, 14); haze.scale = (150, 150, 40)
    haze.data.materials.append(m)
    haze.display_type = "BOUNDS"

    # irradiance volume probe over the foreground (baked GI for EEVEE)
    try:
        pr = bpy.data.lightprobes.new("FieldGI", "VOLUME" if bpy.app.version >= (4, 1, 0) else "GRID")
        po = bpy.data.objects.new("FieldGI", pr)
        po.location = (0, 4, 2.0); po.scale = (18, 20, 3)
        col.objects.link(po)
        for k, v in (("grid_resolution_x", 12), ("grid_resolution_y", 16), ("grid_resolution_z", 4)):
            if hasattr(pr, k):
                setattr(pr, k, v)
    except Exception as e:
        print("light probe skipped:", e)
    return sun


def setup_render(scene, engine, res, samples):
    w_, h_ = (int(v) for v in res.lower().split("x"))
    r = scene.render
    r.resolution_x, r.resolution_y, r.resolution_percentage = w_, h_, 100
    r.film_transparent = False
    vs = scene.view_settings
    vs.view_transform = "AgX"
    for look in ("AgX - Medium High Contrast", "AgX - Base Contrast", "None"):
        try:
            vs.look = look
            break
        except TypeError:
            continue
    vs.exposure = 0.0
    e = scene.eevee
    if bpy.app.version >= (4, 2, 0):
        # EEVEE Next: ray tracing covers screen-space reflections and global illumination
        e.use_raytracing = True
        e.ray_tracing_method = "SCREEN"
        rt = e.ray_tracing_options
        rt.resolution_scale = "1"
        rt.trace_max_roughness = 0.6
        rt.screen_trace_quality = 0.75
        rt.screen_trace_thickness = 0.4
        rt.use_denoise = True
        e.fast_gi_method = "GLOBAL_ILLUMINATION"
        e.fast_gi_resolution = "2"
        e.fast_gi_ray_count = 3
        e.fast_gi_step_count = 10
        e.fast_gi_distance = 6.0
        e.fast_gi_quality = 0.5
        e.use_shadows = True
        e.shadow_ray_count = 2
        e.shadow_step_count = 8
        e.shadow_resolution_scale = 1.0
        e.use_volumetric_shadows = True
        e.volumetric_shadow_samples = 32
        e.volumetric_tile_size = "4"
        e.volumetric_samples = 96
        e.volumetric_sample_distribution = 0.85
        e.volumetric_start = 0.5
        e.volumetric_end = 160
        e.volumetric_ray_depth = 8
        e.taa_render_samples = int(samples) or 96
        e.gi_diffuse_bounces = 3
    else:
        # EEVEE Legacy (3.x - 4.1)
        e.use_ssr = True; e.use_ssr_halfres = False; e.ssr_quality = 0.75; e.ssr_max_roughness = 0.6
        e.use_gtao = True; e.gtao_distance = 1.0; e.use_gtao_bounce = True
        e.use_soft_shadows = True; e.shadow_cascade_size = "4096"; e.use_shadow_high_bitdepth = True
        e.use_volumetric_lights = True; e.use_volumetric_shadows = True
        e.volumetric_tile_size = "4"; e.volumetric_samples = 96; e.volumetric_end = 160
        e.use_bloom = True; e.bloom_threshold = 1.2; e.bloom_intensity = 0.03
        e.taa_render_samples = int(samples) or 96
        e.gi_diffuse_bounces = 3
    c = scene.cycles
    c.samples = int(samples) or 128
    c.use_denoising = True
    c.max_bounces = 8; c.diffuse_bounces = 3; c.glossy_bounces = 3; c.transmission_bounces = 6
    c.volume_bounces = 1; c.volume_step_rate = 4.0; c.volume_preview_step_rate = 4.0
    if engine == "cycles":
        r.engine = "CYCLES"
        c.device = "CPU"
    else:
        r.engine = "BLENDER_EEVEE_NEXT" if bpy.app.version >= (4, 2, 0) else "BLENDER_EEVEE"


def make_camera(scene, col):
    cd = bpy.data.cameras.new("Camera")
    cd.lens = 30
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = 4.0
    cd.clip_start = 0.05; cd.clip_end = 1500
    cam = bpy.data.objects.new("Camera", cd)
    col.objects.link(cam)
    x, y = 1.4, -12.0
    cam.location = (x, y, ground_height(x, y) + 1.55)
    target = Vector((-1.5, 30.0, ground_height(-1.5, 30.0) + 2.5))
    cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
    focus = bpy.data.objects.new("Focus", None)
    focus.location = (0.4, -4.5, ground_height(0.4, -4.5) + 0.3)
    col.objects.link(focus)
    cd.dof.focus_object = focus
    scene.camera = cam
    return cam


# ----------------------------------------------------------------------------------------------
# build
# ----------------------------------------------------------------------------------------------
def build(engine="eevee", res="1920x1080", samples=0):
    clean()
    scene = bpy.context.scene
    scene.name = "Field"
    rng = random.Random(SEED)
    print("Generating PBR texture maps...")
    T = make_textures(1024)

    env = coll("Environment")
    protos = coll("Foliage Sources", hide_render=True)
    c = {k: coll(k.capitalize(), protos) for k in ("grass", "flowers", "rocks", "trees")}
    fx = coll("Atmosphere")

    print("Building materials and foliage sources...")
    grass_m = leafy("GrassBlade", T, (0.10, 0.20, 0.03), (0.42, 0.52, 0.14), (0.35, 0.55, 0.08))
    dry_m = leafy("DryGrass", T, (0.20, 0.18, 0.07), (0.62, 0.53, 0.28), (0.55, 0.45, 0.2), sss=0.05)
    for i in range(6):
        g = grass_clump(f"GrassClump.{i}", c["grass"], rng, blades=rng.randint(18, 34), hmin=0.12, hmax=rng.uniform(0.3, 0.55))
        g.data.materials.append(dry_m if i == 5 else grass_m)
    stem = leafy("FlowerStem", T, (0.08, 0.17, 0.03), (0.2, 0.32, 0.06), (0.3, 0.5, 0.08), normal=False)
    white = leafy("DaisyPetal", T, (0.92, 0.92, 0.88), (0.98, 0.98, 0.95), (0.95, 0.95, 0.85), sss=0.3, normal=False, rough=0.5)
    yellow = mat_simple("DaisyCentre", (0.85, 0.55, 0.05), rough=0.7)
    red = leafy("PoppyPetal", T, (0.55, 0.02, 0.01), (0.85, 0.06, 0.02), (0.9, 0.1, 0.02), sss=0.25, normal=False, rough=0.4)
    black = mat_simple("PoppyCentre", (0.02, 0.02, 0.02), rough=0.6)
    for i in range(3):
        daisy(f"Daisy.{i}", c["flowers"], rng, white, yellow, stem, h=rng.uniform(0.3, 0.55), size=0.034)
    for i in range(2):
        poppy(f"Poppy.{i}", c["flowers"], rng, red, black, stem, h=rng.uniform(0.4, 0.6))
    granite = mat_rock(T)
    for i in range(4):
        rock(f"Rock.{i}", c["rocks"], rng, granite, size=rng.uniform(0.25, 0.55))
    bark, canopy = mat_bark(T), mat_canopy()
    for i in range(5):
        tree(f"Tree.{i}", c["trees"], rng, bark, canopy)
    needles = mat_canopy("Needles", (0.01, 0.025, 0.012), (0.04, 0.08, 0.03), scale=16, translucency=0.08)
    for i in range(3):
        conifer(f"Conifer.{i}", c["trees"], rng, bark, needles)

    print("Building ground and Geometry Nodes scatter...")
    ground = make_ground(env, mat_ground(T))
    mod = ground.modifiers.new("Foliage", "NODES")
    mod.node_group = scatter_nodes(c)

    make_backdrop(env)
    cam = make_camera(scene, env)
    make_lighting(scene, env, ground)
    make_dust(fx, protos, cam.location)
    setup_render(scene, engine, res, samples)
    scene.frame_set(1)
    return scene


def bake_gi(scene):
    if scene.render.engine.startswith("BLENDER_EEVEE"):
        try:
            for ob in scene.objects:
                if ob.type == "LIGHT_PROBE":
                    bpy.context.view_layer.objects.active = ob
                    ob.select_set(True)
            bpy.ops.object.lightprobe_cache_bake(subset="ALL")
            print("Baked irradiance volume.")
        except Exception as e:
            print("Irradiance bake skipped:", e)


if __name__ == "__main__":
    a = args()
    scene = build(a["engine"], a["res"], a["samples"])
    if a["save"]:
        path = os.path.abspath(a["save"])
        bpy.ops.wm.save_as_mainfile(filepath=path)
        bpy.ops.file.make_paths_relative()                 # textures referenced as //textures/...
        bpy.ops.wm.save_as_mainfile(filepath=path)
        print("Saved", a["save"])
    if a["render"]:
        bake_gi(scene)
        scene.render.filepath = os.path.abspath(a["render"])
        bpy.ops.render.render(write_still=True)
        print("Rendered", a["render"])
