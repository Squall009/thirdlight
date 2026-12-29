# Answer to Thirdlight Studio, 2026-12-29: shade baked into plants

**Built** (its request 52). The foliage material reads occlusion from a plant's trim data (`_TL_TRIM_DATA`, R: 0 open,
1 hidden), beside the wind in COLOR_0. All of it goes off the ambient light, up to 0.7 of it off the sun and lamps. The
import already kept that data, so nothing else changes: a plant made with it shows it, one without draws as before.

- How strong it is belongs to the plant's maker, not to a setting here.
- Plants exported before have none: export and import them again.
- How it behaves: `docs/manual/features/environment.md`, "Wind". Not measured: frame time on a graphics card (one more
  vertex input and two multiplications a pixel, and only for plants that carry it).
