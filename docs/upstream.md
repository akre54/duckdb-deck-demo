# Upstream changes

What this prototype has sent to luma.gl, deck.gl and gpuweb, and where each item stands. Status
as of 2026-12-27. [FINDINGS.md](../FINDINGS.md) §14 explains why each one matters and the order to
ask in. This file only tracks state. All PRs are akre54's unless noted. This repo runs luma.gl
10.0.7 (2026-12-22) and deck.gl 10.0.0 (2026-12-25).

## Landed

Everything here is in luma.gl 10.0.7.

| Change | Where |
|---|---|
| `requiredLimits` in `DeviceProps` (§5a #3) | [luma.gl#3312](https://github.com/visgl/luma.gl/pull/3312), merged 2026-10-01 |
| `WebGPUAdapter.attach()` for an app-created `GPUDevice` (§5a #3) | [luma.gl#3313](https://github.com/visgl/luma.gl/pull/3313), merged 2026-10-02, v10 only |
| Deterministic two-pass group-by `sum`/`mean` (§13) | [luma.gl#3391](https://github.com/visgl/luma.gl/pull/3391), merged 2026-11-26 |
| Pack record batches on upload (§12) | [luma.gl#3337](https://github.com/visgl/luma.gl/pull/3337), merged 2026-11-28 |
| `Model` draws caller-owned indirect records (§12a) | [luma.gl#3328](https://github.com/visgl/luma.gl/pull/3328), merged 2026-11-28 |
| Fuse dataframe filters over contiguous batches (§12) | [luma.gl#3326](https://github.com/visgl/luma.gl/pull/3326), merged 2026-11-29 |
| Release replaced model pipeline references | [luma.gl#3302](https://github.com/visgl/luma.gl/pull/3302), merged 2026-12-06 |
| WebGPU compat black screen in the splats example | [luma.gl#3345](https://github.com/visgl/luma.gl/pull/3345), merged 2026-11-29 |
| GPU table binders: empty batches, chunk vertex offsets | [luma.gl#3338](https://github.com/visgl/luma.gl/pull/3338), merged 2026-10-04 |
| `Buffer` `byteOffset`; range-only readback | [luma.gl#3335](https://github.com/visgl/luma.gl/pull/3335), [#3330](https://github.com/visgl/luma.gl/pull/3330); in 9.4 as #3336 and #3386 |
| WebGL and WebGPU draw-call semantics aligned | [luma.gl#3333](https://github.com/visgl/luma.gl/pull/3333), merged 2026-10-09 |
| GPUVector-first deck layer family (ibgreen) | [luma.gl#3169](https://github.com/visgl/luma.gl/pull/3169), merged 2026-10-02 |

## In flight

**deck.gl PRs.** None of these is in deck.gl 10.0.0.

| Change | PR |
|---|---|
| Pad unaligned 8/16-bit attributes on WebGPU (§5a #2) | [deck.gl#10753](https://github.com/visgl/deck.gl/pull/10753), ibgreen requested changes 2026-12-17: two layout cases (inherited stride, scalar x2 alignment) still to cover |
| External float64 buffers on WebGPU (§5a #1) | [deck.gl#10776](https://github.com/visgl/deck.gl/pull/10776), ibgreen asked on 2026-12-17 to narrow it to one input contract |
| Per-frame GPU timings, `_onFrameTimings` | [deck.gl#10778](https://github.com/visgl/deck.gl/pull/10778), no maintainer review; the overlapping [#10279](https://github.com/visgl/deck.gl/pull/10279) closed unmerged 2026-12-08 |
| `Deck#waitForFrameReady()`, `Deck#hasActiveTransitions()` | [deck.gl#10362](https://github.com/visgl/deck.gl/pull/10362), [#10361](https://github.com/visgl/deck.gl/pull/10361), no maintainer review |

**Closed unmerged**

- [deck.gl#10779](https://github.com/visgl/deck.gl/pull/10779), version-based invalidation for `BinaryAttribute`: closed by us 2026-12-27. Writing to
  a bound `Buffer` and redrawing already works without new API.

**Issues and comments, waiting for an answer**

- [luma.gl#2550](https://github.com/visgl/luma.gl/issues/2550) (v10 tracker) closed as completed
  2026-12-06 with D1–D6 unanswered. Its successor,
  [luma.gl#4224](https://github.com/visgl/luma.gl/issues/4224) (v10.1 tracker), links the
  questions as open design work.
- [deck.gl#10781](https://github.com/visgl/deck.gl/issues/10781), RFC 2026-10-01: layers that draw
  a GPU-selected subset. No replies. luma 10.0.7 now has a `GPURowSelection` (compacted row
  indices plus a count that can be an indirect record's), which covers
  what D2 asked on the luma side. luma.gl#4224 lists this RFC under T4.
- [deck.gl#10712](https://github.com/visgl/deck.gl/issues/10712) (v10 tracker), comment
  2026-10-01: the GPU-resident data path checklist.
- [gpuweb#4894](https://github.com/gpuweb/gpuweb/issues/4894), comment 2026-10-08: §13 as a data
  point on the f32 atomics polyfill.

## Not filed

Drafts that were written but not posted. The links are to the last commit that had them.

- **`GPUCommandGraph` topology for inspector UIs**: per-node resource uses and dependency edges,
  so `describeCommandGraph` can stop reading private fields.
  [Draft](https://github.com/akre54/duckdb-deck-demo/blob/8f5cc62ac653bec28900152129ab7beb88db3426/docs/upstream/luma-command-graph-topology.md).
- **More closed `GPUExpression` operators** (`floor`, `clamp`, `min`/`max`, `%`, `select`, a `u32`
  cast), raised as D5 on luma.gl#2550.
  [Draft](https://github.com/akre54/duckdb-deck-demo/blob/8f5cc62ac653bec28900152129ab7beb88db3426/docs/upstream/luma-expression-ops.md).

Found while moving to 10.0.7 and 10.0.0 (2026-12-27), no draft yet:

- **A public way to reach a filter contribution's output buffers.** 10.0.7 publishes the selection
  as graph views, so a consumer outside the graph has to read the internal `defaultBuffer`
  (`outputData` in `src/luma/dataframe.ts`).
- **luma: import cycle in `@luma.gl/graph/gpu-dataframe`.** Pre-bundled by Vite together with
  `@luma.gl/graph/arrow`, it throws "Class extends value undefined". Works as native modules, so
  our Vite configs exclude `@luma.gl/graph` from pre-bundling.
- **luma: `attach()` ignores `createCanvasContext` on a device it already wrapped.** It returns
  the first wrapper with no canvas and no warning.
- **deck: `Deck` throws if its device is destroyed before its animation loop starts.** Seen once
  in a test.
