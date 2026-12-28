# Using this with deck.gl and luma.gl

This repo does not replace deck.gl. It sits in front of it.

deck.gl draws layers from attributes: positions, colors, radii. In most apps those attributes
are computed in JavaScript, one accessor call per row. This repo computes them from a
declarative graph instead. A cost-based planner decides, per attribute, whether DuckDB, a
generated JavaScript loop, or a WebGPU compute kernel should produce it. The result reaches
deck in one of two forms:

- **Typed arrays**, handed to a layer as binary attributes. This works on every deck backend
  today, including WebGL2 and a MapLibre basemap.
- **luma.gl `Buffer`s that a compute kernel wrote**, handed to a layer with no readback. This
  needs luma's WebGPU device. deck draws them as long as they are in deck's own layouts, which
  the planner emits for this target. Plain f32 buffers are still rejected, as listed below.

luma.gl is the layer that makes the second form possible. It owns the `Device`, it can run
the planner's WGSL through `createComputePipeline`, and a luma `Buffer` created with
`STORAGE | VERTEX` usage can be written by compute and read by a deck layer.

## The three paths

| path | module | device | derived attributes computed by | status |
|---|---|---|---|---|
| deck, WebGL2 | `src/deck/webgl2-pane.ts` | deck's own | generated JS loop | works |
| deck on MapLibre | `src/deck/maplibre-pane.ts` | MapLibre's WebGL2 context | generated JS loop | works |
| deck, WebGPU | `src/deck/webgpu-pane.ts` | the app's, through luma `attach()` | WGSL compute into luma Buffers | works, in deck's layouts |

All three take the same input: a `PhysicalPlan` from `@noodles.gl/planner`, the source
columns, the current parameter values, and a row count.

## Mapping a plan onto a deck layer

The plan names its render channels once, in `plan.channels`. Those map onto deck accessors:

| plan channel | default name | `ScatterplotLayer` attribute |
|---|---|---|
| `channels.position` | `P` | `getPosition` |
| `channels.color` | `Cd` | `getFillColor` (packed to `Uint8` RGBA with `toUint8Color`) |
| `channels.size` | `pscale` | `getRadius` |
| `plan.maskAttribute` | `__mask` | none. Rows where it is below 0.5 are dropped before binding |

The target tells the planner what deck can do. Plan with the target that matches the pane:

```ts
import { plan, targetCaps } from '@noodles.gl/planner';

plan(graph, schema, { caps: targetCaps('deck-webgl2', device) });   // no compute: no GPU stage
plan(graph, schema, { caps: targetCaps('deck-webgpu', device) });   // compute, device's storage buffers
```

On `deck-webgl2` the GPU stage disappears, and anything with no SQL form (such as `ramp()`)
is placed on the CPU. On `deck-webgpu` the optimizer fits the fused kernel into the device's
`maxStorageBuffersPerShaderStage` (8, the spec default, when no device is given). The pane
attaches deck to the same device you pass here, so the limit the planner reads is the one deck has.

## deck.gl with WebGL2

```ts
import { DeckWebgl2Pane } from '@noodles.gl/gpu-runtime/deck';

const pane = new DeckWebgl2Pane(canvas);
pane.update(physicalPlan, sourceUploads, params, rows);
```

Internally this is `evaluateStage` followed by a `ScatterplotLayer` whose `data.attributes`
are typed arrays. deck runs no accessors. Every parameter change reruns the JS loop, which
is the cost the WebGPU path removes.

## deck.gl on a MapLibre basemap

The integration goes through `@deck.gl/maplibre`. Its `MapLibreOverlay` is deck's adapter for
maplibre-gl (deck 10 split it out, and `MapboxOverlay` now throws on a MapLibre map). It is a map
control, and it keeps deck's view in step with the map's camera. You create the map. The library
never imports `maplibre-gl`.

```ts
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { DeckMaplibrePane } from '@noodles.gl/gpu-runtime/deck';

const map = new maplibregl.Map({ container: 'map', style: STYLE_URL, center: [0, 15], zoom: 1.2 });
const pane = new DeckMaplibrePane(map, { coordinates: 'lnglat' });
pane.update(physicalPlan, sourceUploads, params, rows);
```

`coordinates` says what the position attribute holds:

- `'lnglat'`: `[lng, lat, metres]`, bound directly. A graph written for a map should produce
  this, for example with `project` in `mode: 'identity'` over `lng` and `lat`.
- `'normalized-mercator'`: the output of `project` in `mode: 'mercator'`, which the example
  graphs use for the orbit camera. The pane inverts it back to degrees on the CPU and drops
  Z.

Pass `interleaved: true` to draw inside MapLibre's WebGL2 context, between basemap layers,
instead of on a canvas stacked above it.

In the inspector, pick `deck.gl + maplibre (basemap)` in the mode menu.

## deck.gl with WebGPU and luma buffers

```ts
import { DeckWebgpuPane } from '@noodles.gl/gpu-runtime/deck';

const pane = new DeckWebgpuPane(canvas, gpuDevice);   // your GPUDevice
await pane.update(physicalPlan, sourceUploads, params, rows);
pane.status;   // { device, compute, render, sharedBuffers, detail }
```

The pane attaches luma to your `GPUDevice` (`webgpuAdapter.attach()`, luma 10) and gives that
device to a `Deck`. luma keeps one wrapper per device and only the first attach creates a canvas
context, so create this pane before anything else attaches. It uploads the source
columns into luma Buffers, runs the plan's kernel through luma's compute pipeline, and binds
the output buffers as `data.attributes.getPosition = { buffer }`. No CPU work is done per
attribute.

deck 10.0.0 still rejects the plain layouts a kernel would write, as 9.4 did
([FINDINGS.md](../FINDINGS.md) §5a). The planner avoids both by choosing deck's layouts for this
target:

1. `ScatterplotLayer` expects fp64-encoded positions (a 24-byte stride). WGSL has no f64, and
   `type: 'float32'` on the binary attribute does not override the layer. The kernel writes that
   layout itself, `[hi.xyz, lo.xyz]` per row, and deck binds it as-is (FINDINGS §15c).
   Upstream: deck.gl#10776.
2. A 3-component color becomes `unorm8x3`, which is not a valid WebGPU vertex format. A
   kernel-written color is packed RGBA8 instead, which binds as `unorm8x4` (FINDINGS §15a).
   Upstream: deck.gl#10753.

`tests/browser/deck-layouts.browser.test.ts` checks each layout, and fails when deck starts
accepting one.

## What deck keeps doing

This repo has none of the following, and deck already does them well: the layer catalog,
views and controllers, geographic projection, picking, transitions, basemap integration,
and WebGL2 reach. The recommendation in FINDINGS.md is to keep deck and feed it better
attributes, not to own the render path.

## Suggested next changes

Do next, roughly in order of payoff:

1. **Land the two deck fixes.** deck.gl#10753 (3-component colors) has two named cases left to
   cover before re-review; deck.gl#10776 (float32 positions) needs narrowing to one input
   contract. See FINDINGS §14.
2. **Emit geographic positions from the planner.** Add a `project` mode that outputs lng/lat,
   or deck's common space, so the map path binds positions directly instead of inverting
   mercator on the CPU.
3. **Use `DataFilterExtension` for GPU masks.** The map pane compacts masked rows on the CPU.
   Binding the mask as a filter value would keep the buffer layout stable across parameter
   changes, which is how the cost model already prices a mask.
4. **Wrap a plan as a deck `Layer`.** A `PlannedLayer` would take a graph and parameters as
   props, own the plan, and route uniform parameters to layer uniforms. Apps would use it
   like any other layer, without a pane class.
5. **Map picking back to source rows.** deck picking returns an instance index. After SQL
   filtering that is not the source row, so the plan should carry an id column through.

Worth researching:

- **A GPU stage on WebGL2.** MapLibre and most deck installs are WebGL2, which has no compute.
  luma's transform feedback (`BufferTransform` in `@luma.gl/engine`) could run a GLSL version
  of the fused kernel. That would mean a fourth backend beside SQL, WGSL and JS.
- **Fusing into the vertex shader.** For attributes read only by one layer, the expression
  could be injected into deck's vertex shader through a shader module. That needs no buffer
  and no dispatch. The trade-off is re-evaluation every frame, which the cost model could
  price.
- **deck's GPU aggregation.** Compare `bin2d` with deck 9's GPU aggregation layers
  (`ScreenGridLayer`, `HeatmapLayer`) on the same data.
- **MapLibre on WebGPU.** If MapLibre ships a WebGPU renderer, the basemap and the
  kernel-written buffers could share one device, which would remove the WebGL2 limit on the
  map path.
- **Timing deck fairly.** deck has no hook equivalent to `queue.onSubmittedWorkDone()`, so its
  GPU time cannot be measured from outside. A small upstream hook would make the frame-time
  comparison meaningful.
