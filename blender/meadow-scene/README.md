# Meadow scene (Blender 4.2+)

A golden-hour meadow: grass and wildflowers scattered with Geometry Nodes, a worn dirt path, granite
boulders, a forest edge, and distant mountains. The low sun sits behind the tree line, so light shafts
cut through the haze and floating dust catches the light.

![EEVEE render](render_eevee.png)

## Files

| File | What it is |
| --- | --- |
| `field_scene.blend` | The finished scene. Open it in Blender 4.2 or newer. |
| `field_scene.py` | The script that builds the whole scene from nothing, including the textures. |
| `textures/` | Generated PBR maps (albedo, roughness, normal) used by the materials. |
| `render_eevee.png` | EEVEE render, 1280×720, 64 samples. |

## What's in it

**PBR materials with normal maps.** Every hero surface uses an albedo, roughness and tangent-space
normal map set: the soil, the grassy turf, granite and bark. Grass blades get a mid-rib and vein
normal map. The ground blends turf and soil using a `path` vertex attribute plus noise, so the
trodden path and bare patches show dirt. Rocks use box-projected maps, with moss growing on their
upward-facing sides.
The foliage materials mix Principled BSDF (with subsurface) and Translucent BSDF, so the back-lit
grass glows. Each instance gets its own hue and brightness from `Object Info → Random`.

**Geometry Nodes instancing.** The ground object carries the `FieldScatter` node group. It has five
Poisson-disk *Distribute Points on Faces* layers, each feeding *Instance on Points* with a random
pick from a collection (in **Foliage Sources**):

| Layer | Source collection | Notes |
| --- | --- | --- |
| Dense grass | 6 grass-clump meshes | Thinned out on the path |
| Short tufts | Same clumps | Grow along the path edges |
| Wildflowers | Daisies and poppies | Patchy, from a noise mask |
| Boulders | 4 displaced rock meshes | Sparse |
| Tree line | Broadleaf trees and conifers | Limited to a band of Y |

Random yaw, slight tilt and random scale come from *Random Value* nodes. Change densities and masks in
the node editor.

**Emitter particle system: floating dust.** `DustEmitter` (hidden in renders) emits 2,500 tiny
glowing motes from its volume on frame 1. They use Newtonian physics with no gravity, Brownian motion
and drag, and a weak Turbulence field (`DustDrift`) moves them. Play the timeline to see them drift.
They catch the sun and blur into bokeh through the camera's depth of field.

**Lighting.**

* **Sun:** 19° elevation, behind the trees, warm 6 W/m². Its angular size is 0.45°, giving **crisp
  shadows**. The virtual shadow-map resolution is at its finest setting and contact shadows are on.
* **Sky:** a Nishita physical sky matched to the sun's direction (sun disc off, so the lamp provides
  the sun).
* **Global illumination:** EEVEE ray tracing with Fast GI in Global Illumination mode, plus a baked
  irradiance volume (`FieldGI`) over the foreground. Cycles computes GI natively.
* **Screen-space reflections:** EEVEE Next's ray tracing method is set to **Screen-Trace**, which is
  Blender 4.2's screen-space reflections. When run in Blender 3.x–4.1 the script enables the legacy
  SSR / GTAO / soft-shadow settings instead.
* **Atmospheric volumetrics:** `AtmosphereVolume` is a 150 m box of thin, forward-scattering
  Principled Volume (anisotropy 0.6). Combined with volumetric shadows, this makes the god rays through
  the trees. A box is used rather than a world volume, because a world volume extends to infinity and
  would swallow the sky. The distant mountains fade toward the haze color in their shader.
* **Camera and color:** a 30 mm lens at eye height, f/4 depth of field focused on the flowers, and
  AgX color management (Medium High Contrast).

## Rebuild or re-render

From a terminal:

```bash
blender --background --python field_scene.py -- --save field_scene.blend --render out.png --res 1920x1080 --samples 128
```

Add `--engine cycles` to render with Cycles instead. Inside Blender, open `field_scene.py` in the
Scripting tab and press **Run Script** to rebuild the scene.

For the cleanest EEVEE result, rebake the irradiance volume after changing the scene: select
`FieldGI`, then **Object Data → Bake**.
