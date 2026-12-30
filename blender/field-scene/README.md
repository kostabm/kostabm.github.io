# Golden-hour meadow (Blender)

![Preview render](field_render.png)

- `field_scene.blend`: the finished scene, textures packed inside (Blender 4.2+, made in 5.3).
- `build_field_scene.py`: builds the whole scene from code. Run it with
  `blender --background --python build_field_scene.py -- --out ./out --render`

PBR materials with generated normal maps, Geometry Nodes instancing for grass, flowers, pebbles and
trees, an emitter particle system for drifting dust, and EEVEE lighting with screen-space ray tracing,
fast global illumination, an irradiance volume, crisp sun shadows and volumetric haze.
Scrub to about frame 40 before rendering so the dust has drifted.
