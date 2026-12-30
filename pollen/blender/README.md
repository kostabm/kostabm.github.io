# Field bake (Blender)

`bake_field.py` turns the team's Onshape CAD export (glTF) into `../field.glb` plus the lightmaps in `../baked/`:

1. Joins the CAD parts into STATIC / CELL_RED / CELL_BLUE, merges duplicate vertices, runs a limited dissolve, and decimates the cells. 418k → ~176k tris.
2. Smart-UV-unwraps everything and adds the floor-tile patch.
3. Uses Cycles to bake sky occlusion (`*_ao.jpg`) and indirect bounce light from the venue lamps (`*_gi.jpg`).
4. Exports `field.glb`. After that: `gltf-transform quantize field.glb field.glb` (KHR_mesh_quantization).

```
pip install bpy
python bake_field.py -- field.gltf out_dir 1024 256   # texture size, samples
```
