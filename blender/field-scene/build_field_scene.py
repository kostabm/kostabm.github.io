"""
Realistic meadow at golden hour, built entirely from code.

Run inside Blender 4.2+ (tested on 5.3):
    blender --background --python build_field_scene.py -- --out /path/to/folder [--render]
or open it in Blender's Text Editor and press Run Script (it writes next to the .blend
or to your home folder).

What it builds
  * PBR materials whose textures (albedo, roughness and tangent-space NORMAL MAPS) are
    generated procedurally here, saved as PNGs and packed into the .blend
  * a rolling terrain with a worn dirt path stored as a mesh attribute
  * Geometry Nodes instancing of grass clumps, wildflowers, pebbles and a distant
    tree line, with density masks, random rotation/scale and per-instance variation
  * an EMITTER particle system of slow, drifting dust motes
  * EEVEE lighting: a low sun with a tiny angle (crisp shadows), screen-space ray
    tracing (reflections), fast global illumination, an irradiance volume probe,
    soft volumetric haze with volumetric shadows (god rays), and AgX colour.
"""
import bpy, bmesh, math, random, os, sys
import numpy as np
from mathutils import Vector, noise

# ------------------------------------------------------------------ setup
argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
OUT = argv[argv.index("--out") + 1] if "--out" in argv else (
    bpy.path.abspath("//") or os.path.join(os.path.expanduser("~"), "field_scene"))
DO_RENDER = "--render" in argv
PREVIEW = "--preview" in argv
os.makedirs(os.path.join(OUT, "textures"), exist_ok=True)
random.seed(7); rng = np.random.default_rng(7)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
CAM_POS = Vector((1.2, -30.0, 1.05))


def link(nt, a, b):
    nt.links.new(a, b)


def sk(sockets, name):
    """The enabled socket with this name (Mix and Random Value keep one socket per data type)."""
    return next(x for x in sockets if x.name == name and x.enabled)


def collection(name, hide_render=False, exclude=False):
    c = bpy.data.collections.new(name)
    scene.collection.children.link(c)
    c.hide_render = hide_render
    if exclude:
        bpy.context.view_layer.layer_collection.children[name].exclude = True
    return c


# ------------------------------------------------------------------ texture generation
def spectral_noise(n, beta, seed, aniso=(1.0, 1.0)):
    """Tileable fractal noise by spectral synthesis (1/f^beta), normalised to 0..1."""
    g = np.random.default_rng(seed)
    fx = np.fft.fftfreq(n)[None, :] * aniso[0]
    fy = np.fft.fftfreq(n)[:, None] * aniso[1]
    f = np.sqrt(fx * fx + fy * fy); f[0, 0] = 1
    spec = (g.normal(size=(n, n)) + 1j * g.normal(size=(n, n))) / f ** beta
    spec[0, 0] = 0
    h = np.real(np.fft.ifft2(spec))
    return (h - h.min()) / (h.max() - h.min())


def normal_from_height(h, strength):
    """Tangent-space (OpenGL, +Y up) normal map from a tileable height field."""
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * strength
    nrm = np.dstack([-dx, -dy, np.ones_like(h)])
    nrm /= np.linalg.norm(nrm, axis=2, keepdims=True)
    return nrm * 0.5 + 0.5


def save_image(name, arr, data):
    """arr: HxWx3 in 0..1 (rows top->bottom). Saves PNG, loads it back and packs it."""
    h, w = arr.shape[:2]
    img = bpy.data.images.new(name, w, h, alpha=False)
    rgba = np.dstack([arr, np.ones((h, w))])[::-1].astype(np.float32)  # Blender rows go bottom-up
    img.pixels.foreach_set(rgba.ravel())
    path = os.path.join(OUT, "textures", name + ".png")
    img.filepath_raw = path; img.file_format = "PNG"; img.save()
    bpy.data.images.remove(img)
    img = bpy.data.images.load(path)
    if data:
        img.colorspace_settings.is_data = True
    img.pack()
    return img


def lerp(a, b, t):
    return a + (b - a) * t[..., None]


print("generating textures ...")
N = 1024
# meadow soil: earth, dry litter and pebbles
h1, h2 = spectral_noise(N, 1.1, 1), spectral_noise(N, 0.8, 2)
peb = np.clip((spectral_noise(N, 0.45, 3) - 0.62) * 7, 0, 1)
soil_h = 0.55 * h1 + 0.25 * h2 + 0.35 * peb
litter = np.clip((spectral_noise(N, 1.4, 4) - 0.45) * 3, 0, 1)
alb = lerp(np.array([0.16, 0.115, 0.075]), np.array([0.20, 0.19, 0.09]), litter)
alb = lerp(alb, np.array([0.33, 0.30, 0.26]), peb) * (0.8 + 0.4 * h2[..., None])
IMG = {
    "soil_albedo": save_image("soil_albedo", np.clip(alb, 0, 1), False),
    "soil_rough": save_image("soil_roughness", np.repeat((0.92 - 0.35 * peb)[..., None], 3, 2), True),
    "soil_normal": save_image("soil_normal", normal_from_height(soil_h, 9.0), True),
}
# grass blade: a central vein and fine parallel ridges (u across, v along the blade)
n = 256
u = np.linspace(0, 1, n)[None, :].repeat(n, 0)
blade_h = 0.6 * np.exp(-((u - 0.5) ** 2) / 0.004) + 0.15 * np.cos(u * math.pi * 14) \
    + 0.1 * spectral_noise(n, 1.0, 5, aniso=(1.0, 0.15))
IMG["blade_normal"] = save_image("grass_blade_normal", normal_from_height(blade_h, 3.0), True)
# rock: granite with lichen
rh = 0.7 * spectral_noise(N, 1.2, 6) + 0.3 * spectral_noise(N, 0.6, 7)
lich = np.clip((spectral_noise(N, 1.3, 8) - 0.6) * 4, 0, 1)
ralb = lerp(np.array([0.30, 0.29, 0.27]) * (0.7 + 0.5 * rh[..., None]), np.array([0.42, 0.42, 0.20]), lich)
IMG["rock_albedo"] = save_image("rock_albedo", np.clip(ralb, 0, 1), False)
IMG["rock_rough"] = save_image("rock_roughness", np.repeat((0.78 - 0.2 * lich + 0.1 * rh)[..., None], 3, 2), True)
IMG["rock_normal"] = save_image("rock_normal", normal_from_height(rh, 14.0), True)
# bark: vertical furrows
bh = spectral_noise(512, 1.0, 9, aniso=(1.0, 0.08))
IMG["bark_albedo"] = save_image("bark_albedo", np.clip(lerp(np.array([0.06, 0.045, 0.035]), np.array([0.22, 0.19, 0.15]), bh), 0, 1), False)
IMG["bark_normal"] = save_image("bark_normal", normal_from_height(bh, 12.0), True)
# foliage clumps
fh = spectral_noise(512, 0.7, 10)
IMG["leaf_normal"] = save_image("foliage_normal", normal_from_height(fh, 8.0), True)


# ------------------------------------------------------------------ materials
def principled(name):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    return m, nt, nt.nodes["Principled BSDF"], nt.nodes["Material Output"]


def tex(nt, img, mapping=None, label=None):
    t = nt.nodes.new("ShaderNodeTexImage"); t.image = img
    if label: t.label = label
    if mapping is not None: link(nt, mapping, t.inputs["Vector"])
    return t


def normal_map(nt, img, bsdf, strength, mapping=None):
    t = tex(nt, img, mapping, "Normal map")
    nm = nt.nodes.new("ShaderNodeNormalMap"); nm.inputs["Strength"].default_value = strength
    link(nt, t.outputs["Color"], nm.inputs["Color"]); link(nt, nm.outputs["Normal"], bsdf.inputs["Normal"])
    return nm


def uv_scale(nt, s):
    tc = nt.nodes.new("ShaderNodeTexCoord"); mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (s, s, s)
    link(nt, tc.outputs["UV"], mp.inputs["Vector"])
    return mp.outputs["Vector"]


def set_translucent(m, nt, bsdf, out, color, amount):
    """Mix in light passing through thin leaves and blades (backlit glow)."""
    tr = nt.nodes.new("ShaderNodeBsdfTranslucent"); tr.inputs["Color"].default_value = (*color, 1)
    mx = nt.nodes.new("ShaderNodeMixShader"); mx.inputs[0].default_value = amount
    link(nt, bsdf.outputs["BSDF"], mx.inputs[1]); link(nt, tr.outputs["BSDF"], mx.inputs[2])
    link(nt, mx.outputs["Shader"], out.inputs["Surface"])


# ground: soil textures + the path attribute + large-scale green/brown variation
m_ground, nt, b, o = principled("Meadow ground")
uv = uv_scale(nt, 26)
ca, ra = tex(nt, IMG["soil_albedo"], uv), tex(nt, IMG["soil_rough"], uv)
normal_map(nt, IMG["soil_normal"], b, 1.0, uv)
att = nt.nodes.new("ShaderNodeAttribute"); att.attribute_name = "path"
nz = nt.nodes.new("ShaderNodeTexNoise"); nz.inputs["Scale"].default_value = 0.08; nz.inputs["Detail"].default_value = 4
grassy = nt.nodes.new("ShaderNodeMix"); grassy.data_type = "RGBA"; grassy.blend_type = "MIX"
sk(grassy.inputs, "B").default_value = (0.075, 0.105, 0.03, 1)
gm = nt.nodes.new("ShaderNodeMath"); gm.operation = "MULTIPLY"
inv = nt.nodes.new("ShaderNodeMath"); inv.operation = "SUBTRACT"; inv.inputs[0].default_value = 1
nzr = nt.nodes.new("ShaderNodeMapRange"); nzr.inputs["From Min"].default_value = 0.3; nzr.inputs["From Max"].default_value = 0.7
nzr.inputs["To Min"].default_value = 0.55; nzr.inputs["To Max"].default_value = 0.92
link(nt, nz.outputs["Fac"], nzr.inputs["Value"])
link(nt, att.outputs["Fac"], inv.inputs[1]); link(nt, inv.outputs[0], gm.inputs[0]); link(nt, nzr.outputs["Result"], gm.inputs[1])
link(nt, gm.outputs[0], sk(grassy.inputs, "Factor")); link(nt, ca.outputs["Color"], sk(grassy.inputs, "A"))
link(nt, sk(grassy.outputs, "Result"), b.inputs["Base Color"]); link(nt, ra.outputs["Color"], b.inputs["Roughness"])

# grass blades: colour gradient along the blade, per-instance hue variation, normal map, translucency
m_grass, nt, b, o = principled("Grass blade")
uvn = nt.nodes.new("ShaderNodeUVMap"); sep = nt.nodes.new("ShaderNodeSeparateXYZ")
link(nt, uvn.outputs["UV"], sep.inputs["Vector"])
ramp = nt.nodes.new("ShaderNodeValToRGB"); r = ramp.color_ramp
r.elements[0].color = (0.02, 0.05, 0.008, 1); r.elements[1].color = (0.30, 0.38, 0.06, 1)
el = r.elements.new(0.55); el.color = (0.07, 0.17, 0.02, 1)
link(nt, sep.outputs["Y"], ramp.inputs["Fac"])
oi = nt.nodes.new("ShaderNodeObjectInfo")
dry = nt.nodes.new("ShaderNodeMix"); dry.data_type = "RGBA"
sk(dry.inputs, "B").default_value = (0.42, 0.36, 0.15, 1)
dm = nt.nodes.new("ShaderNodeMapRange"); dm.inputs["From Min"].default_value = 0.6; dm.inputs["To Max"].default_value = 0.85
link(nt, oi.outputs["Random"], dm.inputs["Value"]); link(nt, dm.outputs["Result"], sk(dry.inputs, "Factor"))
link(nt, ramp.outputs["Color"], sk(dry.inputs, "A")); link(nt, sk(dry.outputs, "Result"), b.inputs["Base Color"])
b.inputs["Roughness"].default_value = 0.42; b.inputs["Specular IOR Level"].default_value = 0.35
normal_map(nt, IMG["blade_normal"], b, 0.6)
set_translucent(m_grass, nt, b, o, (0.35, 0.55, 0.08), 0.32)

# flowers
def flat_mat(name, col, rough=0.5, trans=None):
    m, nt, b, o = principled(name)
    b.inputs["Base Color"].default_value = (*col, 1); b.inputs["Roughness"].default_value = rough
    if trans: set_translucent(m, nt, b, o, trans, 0.3)
    return m


m_pet = [flat_mat("Petal white", (0.85, 0.84, 0.78), 0.55, (0.9, 0.85, 0.7)),
         flat_mat("Petal yellow", (0.85, 0.62, 0.05), 0.5, (0.9, 0.7, 0.1)),
         flat_mat("Petal violet", (0.33, 0.16, 0.55), 0.5, (0.5, 0.25, 0.7)),
         flat_mat("Petal red", (0.65, 0.05, 0.03), 0.45, (0.8, 0.1, 0.05))]
m_core = flat_mat("Flower centre", (0.55, 0.36, 0.03), 0.7)

# rock
m_rock, nt, b, o = principled("Rock")
uv = uv_scale(nt, 1.5)
link(nt, tex(nt, IMG["rock_albedo"], uv).outputs["Color"], b.inputs["Base Color"])
link(nt, tex(nt, IMG["rock_rough"], uv).outputs["Color"], b.inputs["Roughness"])
normal_map(nt, IMG["rock_normal"], b, 1.2, uv)

# bark and foliage
m_bark, nt, b, o = principled("Bark")
uv = uv_scale(nt, 2)
link(nt, tex(nt, IMG["bark_albedo"], uv).outputs["Color"], b.inputs["Base Color"])
b.inputs["Roughness"].default_value = 0.9
normal_map(nt, IMG["bark_normal"], b, 1.5, uv)
m_leaf, nt, b, o = principled("Tree foliage")
oi = nt.nodes.new("ShaderNodeObjectInfo"); lr = nt.nodes.new("ShaderNodeValToRGB")
lr.color_ramp.elements[0].color = (0.035, 0.07, 0.02, 1); lr.color_ramp.elements[1].color = (0.11, 0.15, 0.035, 1)
link(nt, oi.outputs["Random"], lr.inputs["Fac"]); link(nt, lr.outputs["Color"], b.inputs["Base Color"])
b.inputs["Roughness"].default_value = 0.6
uv = uv_scale(nt, 6)
normal_map(nt, IMG["leaf_normal"], b, 1.0, uv)
set_translucent(m_leaf, nt, b, o, (0.2, 0.35, 0.05), 0.25)

# dust mote: faintly glowing, soft
m_dust, nt, b, o = principled("Dust mote")
b.inputs["Base Color"].default_value = (1, 0.9, 0.75, 1)
b.inputs["Emission Color"].default_value = (1.0, 0.82, 0.55, 1); b.inputs["Emission Strength"].default_value = 1.6
b.inputs["Alpha"].default_value = 0.55
try:
    m_dust.surface_render_method = "BLENDED"
except Exception:
    pass


# ------------------------------------------------------------------ terrain
print("building terrain ...")
SIZE, RES = 90, 260


def path_x(y):
    return math.sin(y * 0.075) * 3.2 + math.sin(y * 0.021 + 1) * 5


def ground_z(x, y):
    p = Vector((x * 0.035, y * 0.035, 0.3))
    z = noise.fractal(p, 0.6, 2.0, 4) * 1.1
    z += max(0.0, (y - 5) * 0.09) ** 1.35 * 0.9     # land rises toward the horizon
    d = abs(x - path_x(y))
    z -= 0.05 * math.exp(-d * d / 0.6)                # the path is worn in a little
    return z


bpy.ops.mesh.primitive_grid_add(x_subdivisions=RES, y_subdivisions=RES, size=SIZE, location=(0, 0, 0))
terrain = bpy.context.object; terrain.name = "Terrain"
me = terrain.data
pathv = []
for v in me.vertices:
    x, y = v.co.x, v.co.y
    v.co.z = ground_z(x, y)
    d = abs(x - path_x(y))
    pathv.append(max(0.0, 1.0 - d / 0.9) ** 0.7 if y > -38 else 0.0)
attr = me.attributes.new("path", "FLOAT", "POINT")
attr.data.foreach_set("value", pathv)
for p in me.polygons:
    p.use_smooth = True
me.materials.append(m_ground)


# ------------------------------------------------------------------ foliage source meshes
src = collection("Foliage sources", exclude=True)


def new_obj(name, bm, mats, coll):
    me = bpy.data.meshes.new(name); bm.to_mesh(me); bm.free()
    for m in mats: me.materials.append(m)
    ob = bpy.data.objects.new(name, me); coll.objects.link(ob)
    return ob


def add_blade(bm, uvl, base, height, width, yaw, bend, lean, segs=5, mat=0):
    """A tapered, curved blade as a strip of quads, UV v = 0 at the root, 1 at the tip."""
    rows = []
    c, s = math.cos(yaw), math.sin(yaw)
    side = Vector((c, s, 0)); fwd = Vector((-s, c, 0))
    for i in range(segs + 1):
        t = i / segs
        w = width * (1 - t ** 1.6) + 0.0004
        off = fwd * (bend * t * t + lean * t) + Vector((0, 0, height * t * (1 - 0.25 * bend * t)))
        p = base + off
        rows.append((bm.verts.new(p - side * w / 2), bm.verts.new(p + side * w / 2), t))
    for i in range(segs):
        a, b2 = rows[i], rows[i + 1]
        f = bm.faces.new((a[0], a[1], b2[1], b2[0])); f.material_index = mat; f.smooth = True
        for loop, uvv in zip(f.loops, ((0, a[2]), (1, a[2]), (1, b2[2]), (0, b2[2]))):
            loop[uvl].uv = uvv


def grass_clump(name, blades, hmin, hmax, spread, seed):
    rnd = random.Random(seed); bm = bmesh.new(); uvl = bm.loops.layers.uv.new()
    for _ in range(blades):
        a, r = rnd.uniform(0, 6.283), rnd.uniform(0, spread)
        add_blade(bm, uvl, Vector((math.cos(a) * r, math.sin(a) * r, 0)), rnd.uniform(hmin, hmax),
                  rnd.uniform(0.008, 0.016), rnd.uniform(0, 6.283), rnd.uniform(0.05, 0.25), rnd.uniform(-.03, .08))
    return new_obj(name, bm, [m_grass], src)


grasses = [grass_clump("Grass clump A", 9, 0.25, 0.55, 0.05, 1),
           grass_clump("Grass clump B", 11, 0.35, 0.8, 0.07, 2),
           grass_clump("Grass clump C", 7, 0.15, 0.35, 0.04, 3),
           grass_clump("Grass seed heads", 6, 0.6, 0.95, 0.05, 4)]


def flower(name, petal_mat, petals, prad, height, seed):
    rnd = random.Random(seed); bm = bmesh.new(); uvl = bm.loops.layers.uv.new()
    add_blade(bm, uvl, Vector((0, 0, 0)), height, 0.006, 0, 0.04, 0.0, 6, 0)   # stem
    for k in range(3):                                                         # leaves
        add_blade(bm, uvl, Vector((0, 0, 0)), height * 0.35, 0.02, k * 2.1, 0.12, 0.02, 4, 0)
    top = Vector((0, 0.04 * 1.0 + 0.0, height * (1 - 0.25 * 0.04)))
    for k in range(petals):                                                    # petals around a centre
        a = k / petals * 6.283
        d = Vector((math.cos(a), math.sin(a), 0.18))
        sd = Vector((-math.sin(a), math.cos(a), 0)) * prad * 0.28
        v = [bm.verts.new(top + sd * 0.4), bm.verts.new(top + d * prad + sd),
             bm.verts.new(top + d * prad * 1.15), bm.verts.new(top + d * prad - sd)]
        f = bm.faces.new((v[0], v[1], v[2], v[3])); f.material_index = 1
    c = bmesh.ops.create_icosphere(bm, subdivisions=1, radius=prad * 0.28)
    for v in c["verts"]:
        v.co += top + Vector((0, 0, prad * 0.05))
    for f in {f for v in c["verts"] for f in v.link_faces}:
        f.material_index = 2
    return new_obj(name, bm, [m_grass, petal_mat, m_core], src)


flowers = [flower("Daisy", m_pet[0], 12, 0.022, 0.42, 1), flower("Buttercup", m_pet[1], 5, 0.014, 0.38, 2),
           flower("Cornflower", m_pet[2], 8, 0.018, 0.5, 3), flower("Poppy", m_pet[3], 4, 0.03, 0.55, 4)]
fl_coll = collection("Flower set", exclude=True)
for f in flowers:
    src.objects.unlink(f); fl_coll.objects.link(f)


def rock(name, radius, seed, flat=0.55):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=4, radius=radius)
    off = Vector((seed * 3.1, seed * 1.7, seed * 0.9))
    for v in bm.verts:
        d = noise.fractal(v.co * (2.2 / radius) + off, 0.55, 2.0, 5)
        v.co *= 1 + 0.28 * d
        v.co.z *= flat
        v.co.z = max(v.co.z, -radius * 0.25)
    uvl = bm.loops.layers.uv.new()
    for f in bm.faces:
        f.smooth = True
        for lp in f.loops:
            co = lp.vert.co
            lp[uvl].uv = (co.x / radius + co.z * 0.3, co.y / radius + co.z * 0.3)
    return new_obj(name, bm, [m_rock], src)


rk_coll = collection("Pebble set", exclude=True)
pebbles = [rock("Pebble %d" % i, 0.06 + 0.05 * i, i + 1) for i in range(4)]
for p in pebbles:
    src.objects.unlink(p); rk_coll.objects.link(p)


def tree(name, height, seed):
    """Broadleaf tree: a leaning, tapered trunk, a few limbs and a broken, irregular crown made of
    many small leaf masses (gaps let sky and light through, like a real canopy)."""
    rnd = random.Random(seed); bm = bmesh.new(); uvl = bm.loops.layers.uv.new()
    wood = []

    def limb(a, b, r1, r2):
        d = b - a
        c = bmesh.ops.create_cone(bm, cap_ends=False, segments=8, radius1=r1, radius2=r2, depth=d.length)
        rot = Vector((0, 0, 1)).rotation_difference(d.normalized()).to_matrix().to_4x4()
        bmesh.ops.transform(bm, matrix=rot, verts=c["verts"])
        bmesh.ops.translate(bm, vec=(a + b) / 2, verts=c["verts"])
        wood.extend({f for v in c["verts"] for f in v.link_faces})

    lean = Vector((rnd.uniform(-.3, .3), rnd.uniform(-.3, .3), 0))
    top = Vector((0, 0, height * 0.55)) + lean
    limb(Vector((0, 0, -0.3)), top, 0.34, 0.2)
    tips = []
    for k in range(5):
        a = k / 5 * 6.283 + rnd.uniform(-.4, .4)
        tip = top + Vector((math.cos(a) * rnd.uniform(1.2, 2.1), math.sin(a) * rnd.uniform(1.2, 2.1), rnd.uniform(1.4, 3.6)))
        limb(top - Vector((0, 0, rnd.uniform(0.2, 1.2))), tip, 0.13, 0.04); tips.append(tip)
    tips.append(top + Vector((0, 0, 2.2)))
    for f in wood:
        f.material_index = 0; f.smooth = True
        for lp in f.loops:
            co = lp.vert.co; lp[uvl].uv = (math.atan2(co.y, co.x) / 6.283 * 2, co.z * 0.5)
    crown_c = top + Vector((0, 0, 2.0))
    for k in range(70):
        base = rnd.choice(tips)
        c = base + Vector((rnd.gauss(0, 0.55), rnd.gauss(0, 0.55), rnd.gauss(0.2, 0.7)))
        rad = rnd.uniform(0.5, 0.95)
        sph = bmesh.ops.create_icosphere(bm, subdivisions=3, radius=rad)
        for v in sph["verts"]:
            d = noise.fractal(v.co * 1.7 + Vector((seed * 5.0, k * 1.3, 0)), 0.5, 2.0, 4)
            v.co = c + Vector((v.co.x, v.co.y, v.co.z * 0.8)) * (1 + 0.45 * d)
        for f in {f for v in sph["verts"] for f in v.link_faces}:
            f.material_index = 1; f.smooth = True
            for lp in f.loops:
                lp[uvl].uv = (lp.vert.co.x * 0.5, lp.vert.co.z * 0.5 + lp.vert.co.y * 0.3)
    return new_obj(name, bm, [m_bark, m_leaf], src)


tr_coll = collection("Tree set", exclude=True)
trees = [tree("Tree %d" % i, 6.5 + 1.6 * i, i + 1) for i in range(4)]
for t in trees:
    src.objects.unlink(t); tr_coll.objects.link(t)
gr_coll = collection("Grass set", exclude=True)
for g in grasses:
    src.objects.unlink(g); gr_coll.objects.link(g)


# ------------------------------------------------------------------ Geometry Nodes scattering
print("building geometry nodes ...")
ng = bpy.data.node_groups.new("Meadow scatter", "GeometryNodeTree")
ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
for nm, val in (("Grass density", 16.0 if PREVIEW else 30.0), ("Flower density", 4.0), ("Pebble density", 0.5),
                ("Detail radius", 30.0 if PREVIEW else 40.0)):  # lighter scatter for quick previews
    s = ng.interface.new_socket(nm, in_out="INPUT", socket_type="NodeSocketFloat"); s.default_value = val
N_ = ng.nodes
gin, gout = N_.new("NodeGroupInput"), N_.new("NodeGroupOutput")
L = lambda a, b: ng.links.new(a, b)


def math_node(op, a, b=None, c=None):
    m = N_.new("ShaderNodeMath"); m.operation = op
    for i, v in enumerate((a, b, c)):
        if v is None:
            continue
        if isinstance(v, (int, float)):
            m.inputs[i].default_value = v
        else:
            L(v, m.inputs[i])
    return m.outputs[0]


pos = N_.new("GeometryNodeInputPosition").outputs[0]
sx = N_.new("ShaderNodeSeparateXYZ"); L(pos, sx.inputs[0])
# distance from the camera (in plan) -> full detail near, fading out by "Detail radius"
dxy = N_.new("ShaderNodeVectorMath"); dxy.operation = "DISTANCE"
L(pos, dxy.inputs[0]); dxy.inputs[1].default_value = (CAM_POS.x, CAM_POS.y, 0)
near = math_node("SUBTRACT", 1.0, math_node("DIVIDE", dxy.outputs["Value"], gin.outputs["Detail radius"]))
near = math_node("MAXIMUM", near, 0.07)
in_front = math_node("GREATER_THAN", sx.outputs["Y"], CAM_POS.y - 1.5)
pathatt = N_.new("GeometryNodeInputNamedAttribute"); pathatt.data_type = "FLOAT"; pathatt.inputs["Name"].default_value = "path"
off_path = math_node("SUBTRACT", 1.0, math_node("MULTIPLY", pathatt.outputs["Attribute"], 1.15))
off_path = math_node("MAXIMUM", off_path, 0.0)
# a meadow is patchy: large-scale noise drives where flowers and thick grass grow
nz = N_.new("ShaderNodeTexNoise"); nz.inputs["Scale"].default_value = 0.09; nz.inputs["Detail"].default_value = 3
L(pos, nz.inputs["Vector"])
patch = math_node("MAXIMUM", math_node("MULTIPLY", math_node("SUBTRACT", nz.outputs["Fac"], 0.35), 3.0), 0.0)
patch = math_node("MINIMUM", patch, 1.0)


def scatter(coll_name, density_socket, factor, dmin, seed, smin, smax, upright=True, tilt=0.12):
    dist = N_.new("GeometryNodeDistributePointsOnFaces"); dist.distribute_method = "POISSON"
    L(gin.outputs["Geometry"], dist.inputs["Mesh"])
    if isinstance(density_socket, (int, float)):
        dist.inputs["Density Max"].default_value = density_socket
    else:
        L(density_socket, dist.inputs["Density Max"])
    dist.inputs["Distance Min"].default_value = dmin; dist.inputs["Seed"].default_value = seed
    L(factor, dist.inputs["Density Factor"])
    ci = N_.new("GeometryNodeCollectionInfo"); ci.inputs["Collection"].default_value = bpy.data.collections[coll_name]
    ci.inputs["Separate Children"].default_value = True; ci.inputs["Reset Children"].default_value = True
    iop = N_.new("GeometryNodeInstanceOnPoints"); iop.inputs["Pick Instance"].default_value = True
    L(dist.outputs["Points"], iop.inputs["Points"]); L(ci.outputs[0], iop.inputs["Instance"])
    ri = N_.new("FunctionNodeRandomValue"); ri.data_type = "INT"; sk(ri.inputs, "Seed").default_value = seed + 1
    sk(ri.inputs, "Min").default_value = 0; sk(ri.inputs, "Max").default_value = 99
    L(sk(ri.outputs, "Value"), iop.inputs["Instance Index"])
    # rotation: random yaw, a little lean (or follow the ground normal for stones)
    re = N_.new("FunctionNodeRandomValue"); re.data_type = "FLOAT_VECTOR"; sk(re.inputs, "Seed").default_value = seed + 2
    sk(re.inputs, "Min").default_value = (-tilt, -tilt, 0); sk(re.inputs, "Max").default_value = (tilt, tilt, 6.283)
    e2r = N_.new("FunctionNodeEulerToRotation"); L(sk(re.outputs, "Value"), e2r.inputs[0])
    if upright:
        L(e2r.outputs[0], iop.inputs["Rotation"])
    else:
        rr = N_.new("FunctionNodeRotateRotation"); L(dist.outputs["Rotation"], rr.inputs[0]); L(e2r.outputs[0], rr.inputs[1])
        L(rr.outputs[0], iop.inputs["Rotation"])
    rs = N_.new("FunctionNodeRandomValue"); rs.data_type = "FLOAT"; sk(rs.inputs, "Seed").default_value = seed + 3
    sk(rs.inputs, "Min").default_value = smin; sk(rs.inputs, "Max").default_value = smax
    L(sk(rs.outputs, "Value"), iop.inputs["Scale"])
    return iop.outputs[0]


near_front = math_node("MULTIPLY", near, in_front)
grass = scatter("Grass set", gin.outputs["Grass density"],
                math_node("MULTIPLY", near_front, math_node("ADD", math_node("MULTIPLY", off_path, 0.75), math_node("MULTIPLY", patch, 0.25))),
                0.03, 11, 0.7, 1.35)
flw = scatter("Flower set", gin.outputs["Flower density"],
              math_node("MULTIPLY", near_front, math_node("MULTIPLY", off_path, patch)), 0.08, 21, 1.1, 1.8, tilt=0.2)
peb = scatter("Pebble set", gin.outputs["Pebble density"],
              math_node("MULTIPLY", in_front, math_node("ADD", 0.25, math_node("MULTIPLY", pathatt.outputs["Attribute"], 3.0))),
              0.15, 31, 0.35, 1.2, upright=False, tilt=3.0)
# tree line along the far ridge (no wind-break inside the field itself)
tree_band = math_node("MULTIPLY", math_node("GREATER_THAN", sx.outputs["Y"], 34.0),
                      math_node("GREATER_THAN", math_node("ABSOLUTE", math_node("SUBTRACT", sx.outputs["X"], 6.0)), 3.0))
trs = scatter("Tree set", 0.035, tree_band, 5.5, 41, 0.8, 1.4, tilt=0.03)
# one lone tree in the middle distance
join = N_.new("GeometryNodeJoinGeometry")
for s in (gin.outputs["Geometry"], grass, flw, peb, trs):
    L(s, join.inputs[0])
L(join.outputs[0], gout.inputs[0])
mod = terrain.modifiers.new("Meadow scatter", "NODES"); mod.node_group = ng

lone = bpy.data.objects.new("Lone tree", trees[3].data); scene.collection.objects.link(lone)
lone.location = (-9.0, 4.0, ground_z(-9.0, 4.0) - 0.15); lone.scale = (1.15, 1.15, 1.15)
boulders = []
for i, (x, y, s) in enumerate(((3.5, -21.5, 0.55), (-4.2, -17.0, 0.9), (6.0, -9.0, 1.3), (-2.5, -24.2, 0.35))):
    b_ = rock("Boulder %d" % i, s, 10 + i, 0.7); src.objects.unlink(b_); scene.collection.objects.link(b_)
    b_.location = (x, y, ground_z(x, y) - s * 0.12); b_.rotation_euler.z = i * 1.3; boulders.append(b_)



# ------------------------------------------------------------------ dust: emitter particle system
print("adding dust particles ...")
bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=2, radius=0.0045, location=(0, 0, -50))
mote = bpy.context.object; mote.name = "Dust mote"; mote.data.materials.append(m_dust)
bpy.ops.mesh.primitive_cube_add(size=1, location=(CAM_POS.x, CAM_POS.y + 9, 1.8))
emitter = bpy.context.object; emitter.name = "Dust emitter"; emitter.scale = (9, 14, 3.4)
emitter.show_instancer_for_render = False; emitter.show_instancer_for_viewport = False; emitter.display_type = "WIRE"
emitter.modifiers.new("Dust", "PARTICLE_SYSTEM")
ps = emitter.particle_systems[0].settings; ps.name = "Floating dust"
ps.type = "EMITTER"; ps.emit_from = "VOLUME"; ps.distribution = "RAND"
ps.count = 1400; ps.frame_start = 1; ps.frame_end = 2; ps.lifetime = 600; ps.use_rotations = True
ps.physics_type = "NEWTON"; ps.normal_factor = 0.0; ps.factor_random = 0.02
ps.brownian_factor = 0.06; ps.damping = 0.35; ps.drag_factor = 0.4
ps.effector_weights.gravity = 0.0
ps.render_type = "OBJECT"; ps.instance_object = mote; ps.particle_size = 1.0; ps.size_random = 0.75
ps.display_method = "DOT"
mote.hide_render = False
mote.location = (0, 0, -500)  # the source mote itself sits out of sight under the ground

# ------------------------------------------------------------------ light, sky, atmosphere
print("lighting ...")
SUN_ELEV, SUN_AZ = math.radians(5.5), math.radians(19.0)   # low, ahead-left of the camera: a backlit field
sun_dir = Vector((-math.sin(SUN_AZ) * math.cos(SUN_ELEV), math.cos(SUN_AZ) * math.cos(SUN_ELEV), math.sin(SUN_ELEV)))
sd = bpy.data.lights.new("Sun", "SUN")
sd.energy = 5.0; sd.color = (1.0, 0.82, 0.62); sd.angle = math.radians(0.55)   # tiny angle = crisp shadows
sd.use_shadow = True
for k, v in (("shadow_cascade_max_distance", 120.0), ("shadow_cascade_count", 4), ("shadow_maximum_resolution", 0.001),
             ("volume_factor", 1.0), ("shadow_filter_radius", 0.6)):
    try: setattr(sd, k, v)
    except Exception: pass
sun = bpy.data.objects.new("Sun", sd); scene.collection.objects.link(sun)
sun.rotation_euler = (-sun_dir).to_track_quat("-Z", "Y").to_euler()

world = bpy.data.worlds.new("Golden hour"); scene.world = world; world.use_nodes = True
try:
    world.use_eevee_finite_volume = True   # haze only within the volumetric range, so sky light still reaches the scene
except Exception:
    pass
wn = world.node_tree; wn.nodes.clear()
sky = wn.nodes.new("ShaderNodeTexSky")
try:
    sky.sky_type = "MULTIPLE_SCATTERING"
except Exception:
    sky.sky_type = "NISHITA"
for k, v in (("sun_elevation", SUN_ELEV), ("sun_rotation", math.atan2(sun_dir.x, sun_dir.y)), ("altitude", 300.0),
             ("air_density", 1.2), ("dust_density", 2.5), ("ozone_density", 1.0), ("sun_intensity", 0.35), ("sun_disc", True)):
    try: setattr(sky, k, v)
    except Exception: pass
bg = wn.nodes.new("ShaderNodeBackground"); bg.inputs["Strength"].default_value = 0.45
wo = wn.nodes.new("ShaderNodeOutputWorld")
wn.links.new(sky.outputs[0], bg.inputs[0]); wn.links.new(bg.outputs[0], wo.inputs["Surface"])
# atmospheric haze: a thin, forward-scattering volume filling the whole scene -> aerial perspective
# and light shafts. It lives on a large box rather than the World so it renders the same everywhere.
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 20, 30))
atmo = bpy.context.object; atmo.name = "Atmosphere"; atmo.scale = (320, 320, 62); atmo.display_type = "BOUNDS"
am = bpy.data.materials.new("Atmospheric haze"); am.use_nodes = True; at = am.node_tree; at.nodes.remove(at.nodes["Principled BSDF"])
vol = at.nodes.new("ShaderNodeVolumePrincipled")
vol.inputs["Color"].default_value = (0.9, 0.8, 0.68, 1); vol.inputs["Density"].default_value = 0.0014
vol.inputs["Anisotropy"].default_value = 0.6
at.links.new(vol.outputs[0], at.nodes["Material Output"].inputs["Volume"]); atmo.data.materials.append(am)

# low ground mist near the camera (local volume, densest at the bottom)
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 6, 0.9))
mist = bpy.context.object; mist.display_type = "BOUNDS"; mist.name = "Ground mist"; mist.scale = (80, 80, 1.8)
mm = bpy.data.materials.new("Ground mist"); mm.use_nodes = True; mt = mm.node_tree; mt.nodes.remove(mt.nodes["Principled BSDF"])
pv = mt.nodes.new("ShaderNodeVolumePrincipled"); pv.inputs["Anisotropy"].default_value = 0.55
pv.inputs["Color"].default_value = (0.95, 0.88, 0.78, 1)
tc = mt.nodes.new("ShaderNodeTexCoord"); sxyz = mt.nodes.new("ShaderNodeSeparateXYZ")
mt.links.new(tc.outputs["Object"], sxyz.inputs[0])
fade = mt.nodes.new("ShaderNodeMapRange"); fade.inputs["From Min"].default_value = -0.5; fade.inputs["From Max"].default_value = 0.5
fade.inputs["To Min"].default_value = 0.006; fade.inputs["To Max"].default_value = 0.0
mt.links.new(sxyz.outputs["Z"], fade.inputs["Value"]); mt.links.new(fade.outputs["Result"], pv.inputs["Density"])
mt.links.new(pv.outputs[0], mt.nodes["Material Output"].inputs["Volume"])
mist.data.materials.append(mm)

# irradiance volume over the foreground for baked indirect light (GI)
try:
    bpy.ops.object.lightprobe_add(type="VOLUME", location=(CAM_POS.x, CAM_POS.y + 14, 2.5))
    probe = bpy.context.object; probe.name = "GI volume"; probe.scale = (14, 18, 3.5)
    pd = probe.data
    for k, v in (("resolution_x", 8), ("resolution_y", 12), ("resolution_z", 3)):
        try: setattr(pd, k, v)
        except Exception: pass
except Exception as e:
    print("light probe skipped:", e)

# ------------------------------------------------------------------ camera
cd = bpy.data.cameras.new("Camera"); cd.lens = 32; cd.sensor_width = 36
cd.dof.use_dof = True; cd.dof.focus_distance = 7.5; cd.dof.aperture_fstop = 4.0
cam = bpy.data.objects.new("Camera", cd); scene.collection.objects.link(cam); scene.camera = cam
cam.location = CAM_POS
target = Vector((-1.5, 12.0, 2.6))
cam.rotation_euler = (target - CAM_POS).to_track_quat("-Z", "Y").to_euler()

# ------------------------------------------------------------------ render settings
print("render settings ...")
scene.render.engine = "BLENDER_EEVEE" if "BLENDER_EEVEE" in [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items] else "BLENDER_EEVEE_NEXT"
ee = scene.eevee
settings = {
    "taa_render_samples": 32 if PREVIEW else 128,
    "use_raytracing": True, "ray_tracing_method": "SCREEN",       # screen-space reflections / refraction
    "use_fast_gi": True, "fast_gi_method": "GLOBAL_ILLUMINATION",  # screen-space global illumination
    "fast_gi_resolution": "2", "fast_gi_ray_count": 2, "fast_gi_step_count": 8, "fast_gi_distance": 6.0,
    "use_shadows": True, "shadow_ray_count": 2, "shadow_step_count": 12, "shadow_resolution_scale": 1.0,
    "use_volumetric_shadows": True, "volumetric_tile_size": "4" if PREVIEW else "2",
    "volumetric_samples": 64, "volumetric_start": 0.1, "volumetric_end": 160.0,
    "volumetric_light_clamp": 0.0, "volumetric_shadow_samples": 16, "volumetric_ray_depth": 8,
    "gi_diffuse_bounces": 3, "gi_glossy_clamp": 0.0,
}
for k, v in settings.items():
    try: setattr(ee, k, v)
    except Exception as e: print("  skip", k, e)
rto = ee.ray_tracing_options
for k, v in (("resolution_scale", "1"), ("use_denoise", True), ("trace_max_roughness", 0.6), ("screen_trace_quality", 0.5)):
    try: setattr(rto, k, v)
    except Exception: pass
scene.render.resolution_x, scene.render.resolution_y = (1280, 720) if PREVIEW else (1920, 1080)
scene.render.film_transparent = False
try:
    scene.view_settings.view_transform = "AgX"; scene.view_settings.look = "High Contrast"
except Exception:
    try: scene.view_settings.view_transform = "Filmic"
    except Exception: pass
scene.view_settings.exposure = -0.45
scene.frame_start, scene.frame_end = 1, 240
# Cycles settings too, for anyone who switches engines
try:
    scene.cycles.samples = 256; scene.cycles.use_denoising = True
except Exception:
    pass

# advance the dust simulation so motes have drifted
for f in range(1, 41):
    scene.frame_set(f)

# bake the irradiance volume (GI) where the context allows it
try:
    bpy.ops.object.select_all(action="DESELECT")
    bpy.ops.object.lightprobe_cache_bake(subset="ALL")
    print("GI probe baked")
except Exception as e:
    print("GI probe not baked here (bake it from the Light Probe panel):", e)

blend = os.path.join(OUT, "field_scene.blend")
bpy.ops.wm.save_as_mainfile(filepath=blend, compress=True)
print("saved", blend)

if DO_RENDER:
    scene.render.filepath = os.path.join(OUT, "field_render.png")
    scene.render.image_settings.file_format = "PNG"
    bpy.ops.render.render(write_still=True)
    print("rendered", scene.render.filepath)
