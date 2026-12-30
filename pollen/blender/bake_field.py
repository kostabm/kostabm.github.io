# Blender pipeline for the Pollen Bots field: clean + simplify the CAD export, UV unwrap,
# bake Cycles ambient occlusion and bounce (global illumination) lightmaps, export a GLB.
import bpy, sys, math, time, bmesh
argv = sys.argv[sys.argv.index('--') + 1:]
src, outdir, RES, SAMPLES = argv[0], argv[1], int(argv[2]), int(argv[3])
t0 = time.time()
def log(*a): print('BAKE', round(time.time() - t0, 1), *a, flush=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
def tris(o): return sum(len(p.vertices) - 2 for p in o.data.polygons)
groups = {'STATIC': [], 'CELL_RED': [], 'CELL_BLUE': []}
for o in list(bpy.context.scene.objects):
    for g in groups:
        if o.type == 'MESH' and o.name.startswith(g): groups[g].append(o)
objs = {}
for g, lst in groups.items():
    bpy.ops.object.select_all(action='DESELECT')
    for o in lst: o.select_set(True)
    bpy.context.view_layer.objects.active = lst[0]
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active; o.name = g; o.data.name = g
    n0 = tris(o)
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.mesh.remove_doubles(threshold=1e-5)
    bpy.ops.mesh.dissolve_limited(angle_limit=math.radians(1.0), delimit={'MATERIAL', 'SEAM', 'SHARP'})
    bpy.ops.mesh.quads_convert_to_tris(); bpy.ops.object.mode_set(mode='OBJECT')
    if g.startswith('CELL'):
        d = o.modifiers.new('dec', 'DECIMATE'); d.ratio = .4; d.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier='dec')
    # smooth shading only across gentle angles, so the CAD edges stay crisp
    for p in o.data.polygons: p.use_smooth = True
    try: bpy.ops.object.shade_auto_smooth(angle=math.radians(35))
    except Exception: pass
    objs[g] = o
    log(g, n0, '->', tris(o))
# floor patch the size of the field, UVs match the game's tile plane (u = +x, v = +file y = Blender +z)
S = 1.8288
me = bpy.data.meshes.new('FLOOR'); bm = bmesh.new()
vs = [bm.verts.new(c) for c in [(-S, 0, -S), (S, 0, -S), (S, 0, S), (-S, 0, S)]]
f = bm.faces.new(vs); uvl = bm.loops.layers.uv.new('UVMap')
for l in f.loops: l[uvl].uv = ((l.vert.co.x + S) / (2 * S), (l.vert.co.z + S) / (2 * S))
bm.normal_update()
if f.normal.y > 0: f.normal_flip()  # Blender -Y is up in this file
bm.to_mesh(me); bm.free()
floor = bpy.data.objects.new('FLOOR', me); bpy.context.scene.collection.objects.link(floor)
fm = bpy.data.materials.new('FLOOR_MAT'); fm.use_nodes = True
fm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (.36, .37, .39, 1)
me.materials.append(fm)
# room around the field (floor carpet + far walls) so bounce light has something to come from
for nm, loc, sc in [('ROOM_FLOOR', (0, .01, 0), (12, 1, 12))]:
    bpy.ops.mesh.primitive_plane_add(size=2, location=loc); r = bpy.context.active_object; r.name = nm
    r.rotation_euler = (math.radians(90), 0, 0); r.scale = sc
    rm = bpy.data.materials.new(nm); rm.use_nodes = True; rm.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (.06, .06, .07, 1); r.data.materials.append(rm)
# lightmap UVs for the exported meshes
for g, o in objs.items():
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
    while o.data.uv_layers: o.data.uv_layers.remove(o.data.uv_layers[0])
    o.data.uv_layers.new(name='UVMap')
    bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
    bpy.ops.uv.smart_project(angle_limit=math.radians(60), island_margin=.004, area_weight=1)
    bpy.ops.object.mode_set(mode='OBJECT')
    log('unwrapped', g)
# clear plastic: lets light through for the bake (alpha .2 in the CAD)
for m in bpy.data.materials:
    b = m.node_tree.nodes.get('Principled BSDF') if m.node_tree else None
    if b and b.inputs['Alpha'].default_value < .9: b.inputs['Alpha'].default_value = .12
sc = bpy.context.scene; sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = SAMPLES
sc.cycles.use_denoising = True; sc.render.bake.margin = 6; sc.cycles.max_bounces = 4
world = bpy.data.worlds.new('W'); sc.world = world; world.use_nodes = True
bg = world.node_tree.nodes['Background']
lights = []
def add_light(kind, loc, rot, energy, size=1, color=(1, 1, 1)):
    d = bpy.data.lights.new('L', kind); d.energy = energy; d.color = color
    if kind == 'AREA': d.size = size
    l = bpy.data.objects.new('L', d); l.location = loc; l.rotation_euler = rot; sc.collection.objects.link(l); lights.append(l); return l
# venue rig: big soft overhead banks (pointing down = +Y in this file), alliance-coloured side washes
add_light('AREA', (0, -5.3, .7), (math.radians(90), 0, 0), 2600, 4)
add_light('AREA', (-3, -4, 0), (math.radians(90), math.radians(-35), 0), 500, 2, (1, .55, .55))
add_light('AREA', (3, -4, 0), (math.radians(90), math.radians(35), 0), 500, 2, (.55, .65, 1))
targets = [('STATIC', objs['STATIC'], RES), ('CELL_RED', objs['CELL_RED'], RES // 2), ('CELL_BLUE', objs['CELL_BLUE'], RES // 2), ('FLOOR', floor, RES // 2)]
def bake(name, o, res, kind):
    img = bpy.data.images.new(f'{name}_{kind}', res, res, float_buffer=True)
    for m in o.data.materials:
        nt = m.node_tree
        for n in [n for n in nt.nodes if n.name == 'BAKE_IMG']: nt.nodes.remove(n)
        n = nt.nodes.new('ShaderNodeTexImage'); n.name = 'BAKE_IMG'; n.image = img; nt.nodes.active = n
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
    bk = sc.render.bake
    if kind == 'ao':      # sky occlusion: uniform white sky, no lamps, light passes the clear panels
        bg.inputs['Color'].default_value = (1, 1, 1, 1); bg.inputs['Strength'].default_value = 1
        for l in lights: l.hide_render = True
        bk.use_pass_direct = bk.use_pass_indirect = True; bk.use_pass_color = False
    else:                 # bounce light only (direct light stays real-time in the game)
        bg.inputs['Color'].default_value = (0, 0, 0, 1)
        for l in lights: l.hide_render = False
        bk.use_pass_direct = False; bk.use_pass_indirect = True; bk.use_pass_color = False
    bpy.ops.object.bake(type='DIFFUSE', pass_filter={'DIRECT', 'INDIRECT'} if kind == 'ao' else {'INDIRECT'})
    sc.render.image_settings.file_format = 'JPEG'; sc.render.image_settings.quality = 88
    sc.view_settings.view_transform = 'Standard'
    img.save_render(f'{outdir}/{name.lower()}_{kind}.jpg', scene=sc)
    log('baked', name, kind, res)
for name, o, res in targets:
    bake(name, o, res, 'ao')
    if name in ('STATIC', 'FLOOR'): bake(name, o, res, 'gi')
# export only the field meshes; drop bake helpers from materials first
for m in bpy.data.materials:
    if m.node_tree:
        for n in [n for n in m.node_tree.nodes if n.name == 'BAKE_IMG']: m.node_tree.nodes.remove(n)
        b = m.node_tree.nodes.get('Principled BSDF')
        if b and b.inputs['Alpha'].default_value < .9: b.inputs['Alpha'].default_value = .2
bpy.ops.object.select_all(action='DESELECT')
for o in objs.values(): o.select_set(True)
bpy.ops.export_scene.gltf(filepath=f'{outdir}/field.glb', export_format='GLB', use_selection=True, export_texcoords=True, export_normals=True, export_materials='EXPORT', export_yup=True, export_apply=True)
log('exported')
