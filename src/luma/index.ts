/**
 * luma.gl GPU Dataframe integration: an optional filter engine that compacts rows on the GPU,
 * and a dense group-by over the same buffers.
 *
 * Separate from `./webgpu` so that entry keeps no luma dependency; `@luma.gl/graph`
 * is an optional peer and only this entry imports it.
 */

export {
  LumaFilter, LumaGroupBy, CommandGraphRunner, attachLuma, lumaCompactor, toLumaExpr,
  type LumaFilterProps, type LumaGroupByProps, type LumaAggregate, type LumaTopology, type BufferRange,
} from './dataframe.js';
export { describeCommandGraph, describeCommandGraphs, type DescribeCommandGraphOptions, type DescribedGraph } from './graph-description.js';
export {
  previewCommandGraphResource, previewCommandGraphsResource, decodeRows, elementOf, texelBytes, toRgba, floatToRgba,
  type PreviewOptions,
} from './graph-preview.js';
