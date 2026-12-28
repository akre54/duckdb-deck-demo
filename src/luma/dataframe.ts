/**
 * luma.gl's GPU Dataframe as a filter backend: our expression IR in, compacted row ids out.
 *
 * `@luma.gl/graph/gpu-dataframe` is a WebGPU executor that compiles a
 * predicate into a command graph producing three GPU-resident outputs: a 0/1 selection mask,
 * the *compacted* ids of the selected rows, and a per-batch selected count. The last two are
 * what our own GPU path lacks — a kernel-evaluated filter here can only write a discard mask,
 * so a rejected row still costs an instance slot every frame (FINDINGS §4). luma's ids plus a
 * GPU-resident count feed `drawIndirect` directly, so row reduction happens on the GPU with no
 * readback and no requery.
 *
 * What it cannot do is most of what our kernels do. Its expression language is closed:
 * `+ - * /`, comparisons, `and`/`or`/`not`, null tests. No `%`, no function calls, no vectors,
 * no conditionals. So this is not a replacement GPU backend; it is a filter engine, and
 * `toLumaExpr` answering `null` is the capability test, in the same spirit as `enginesFor`.
 *
 * It runs over buffers we already own. A luma `Buffer` accepts an existing `GPUBuffer` as its
 * `handle`, and `attachLuma` wraps our existing `GPUDevice`, so luma reads our attribute
 * buffers in place — no second upload, no second device, and none of the default-limits
 * problem FINDINGS §5a hit when luma created the device itself.
 */

import { Buffer as LumaBuffer, type CommandEncoder, type QuerySet } from '@luma.gl/core';
import { webgpuAdapter, type WebGPUDevice } from '@luma.gl/core/webgpu';
import {
  GPUCommandGraph, GPUData, GPURecordBatch, GPUTable,
  type CompiledGPUCommandGraph, type GPUCommandGraphInspector, type GPUCommandGraphInspectorObservation,
  type GPUGraphDataView,
} from '@luma.gl/graph/api';
import {
  GPUDataFrame, column, literal, parameter, and, or, not,
  type GPUExpression, type GPUDataFrameQueryContribution, type GPUDataFrameQueryParameters,
  type GPUDataFrameTableContribution,
} from '@luma.gl/graph/gpu-dataframe';
import type { Expr } from '@noodles.gl/planner';
import type { CompactorFactory } from '../webgpu/compaction.js';

type Numeric = GPUExpression<number | null, string>;
type Bool = GPUExpression<boolean, string>;
type Lowered = { kind: 'num'; e: Numeric } | { kind: 'bool'; e: Bool };


/**
 * Lower a predicate from our IR into a luma expression, or `null` when luma cannot express it.
 *
 * Parameters stay parameters, so a threshold change is an encode-time value rather than a
 * recompile — the same contract as our uniform path. `defaults` supplies the value luma
 * requires at plan time.
 */
export function toLumaExpr(e: Expr, defaults: Record<string, number> = {}): Bool | null {
  const out = lower(e, defaults);
  return out?.kind === 'bool' ? out.e : null;
}

function lower(e: Expr, defaults: Record<string, number>): Lowered | null {
  switch (e.kind) {
    case 'num':
      return { kind: 'num', e: literal(e.value) as Numeric };
    case 'col':
      return { kind: 'num', e: column(e.name) };
    case 'param':
      return { kind: 'num', e: parameter(e.name, defaults[e.name] ?? 0) as Numeric };
    case 'unary': {
      const operand = lower(e.operand, defaults);
      if (!operand) return null;
      if (e.op === '-' && operand.kind === 'num') return { kind: 'num', e: operand.e.negate() };
      if (e.op === '!' && operand.kind === 'bool') return { kind: 'bool', e: not(operand.e) };
      return null;
    }
    case 'binary': {
      const left = lower(e.left, defaults);
      const right = lower(e.right, defaults);
      if (!left || !right) return null;
      if (e.op === '&&' || e.op === '||') {
        if (left.kind !== 'bool' || right.kind !== 'bool') return null;
        return { kind: 'bool', e: e.op === '&&' ? and(left.e, right.e) : or(left.e, right.e) };
      }
      if (left.kind !== 'num' || right.kind !== 'num') return null;
      const [l, r] = [left.e, right.e];
      switch (e.op) {
        case '+': return { kind: 'num', e: l.add(r) };
        case '-': return { kind: 'num', e: l.subtract(r) };
        case '*': return { kind: 'num', e: l.multiply(r) };
        case '/': return { kind: 'num', e: l.divide(r) };
        case '>': return { kind: 'bool', e: l.greaterThan(r) };
        case '>=': return { kind: 'bool', e: l.greaterThanOrEqual(r) };
        case '<': return { kind: 'bool', e: l.lessThan(r) };
        case '<=': return { kind: 'bool', e: l.lessThanOrEqual(r) };
        case '==': return { kind: 'bool', e: l.equal(r) };
        case '!=': return { kind: 'bool', e: l.notEqual(r) };
        // `%` has no luma operator.
        default: return null;
      }
    }
    // Function calls, strings, vectors, swizzles and conditionals have no luma form.
    default:
      return null;
  }
}

/**
 * How the source rows are presented to luma.
 *
 * `packed` is one record batch over the whole buffer. `batched` slices the same buffer into
 * fixed-size record batches — DuckDB-Wasm's 2048-row chunks are the realistic case — without
 * copying anything, which isolates what batch topology costs luma from what memory costs.
 * The compacted ids are per batch, so only `packed` yields one id list a single
 * `drawIndirect` can consume.
 */
export type LumaTopology = { kind: 'packed' } | { kind: 'batched'; rows: number };

export interface LumaFilterProps {
  /** luma's wrapper over the device that owns `columns`, from `attachLuma`. */
  luma: WebGPUDevice;
  /** One f32 column per name, `rows` long, already on the GPU. */
  columns: Record<string, GPUBuffer>;
  rows: number;
  predicate: Expr;
  params?: Record<string, number>;
  topology?: LumaTopology;
  /** Record every run's CPU timings, and GPU timings where the device has `timestamp-query`. */
  inspector?: GPUCommandGraphInspector;
}

/**
 * A compiled luma filter over existing buffers. Re-encode with new parameter values; the
 * graph, pipelines and output buffers are built once.
 */
export class LumaFilter {
  readonly luma: WebGPUDevice;
  readonly batches: number;
  private readonly frame: GPUDataFrame;
  private readonly outputs: { rowIndices: GPUData[]; selectedCounts: GPUData[]; selectionMask: GPUData[] };
  private readonly runner: CommandGraphRunner;
  private readonly wrapped: LumaBuffer[] = [];
  private readonly batchData: GPURecordBatch[];

  constructor(props: LumaFilterProps) {
    const { luma, columns, rows, predicate, params = {}, topology = { kind: 'packed' }, inspector } = props;
    const expr = toLumaExpr(predicate, params);
    if (!expr) throw new Error('predicate has no luma GPU Dataframe form');

    this.luma = luma;
    const step = topology.kind === 'packed' ? Math.max(1, rows) : topology.rows;
    const formatted = Object.fromEntries(Object.entries(columns).map(([name, buffer]) => [name, { buffer, format: 'float32' as const }]));
    const recordBatches = borrowColumns(this.luma, formatted, rows, step, this.wrapped);
    this.batchData = recordBatches;
    this.batches = recordBatches.length;

    this.frame = new GPUDataFrame({ table: new GPUTable({ batches: recordBatches }), ownership: 'borrowed' });
    const graph = new GPUCommandGraph<GPUDataFrameQueryParameters>(this.luma, { id: graphId('noodles-luma-filter') });
    graph.add(this.frame.query().filter(expr), { id: 'query' });
    const { rowIndices, selectedCounts, selectionMask } = graph.getContribution<GPUDataFrameQueryContribution>('query');
    const resolve = exposeOutputs(graph, [...rowIndices.data, ...selectedCounts.data, ...selectionMask.data]);
    const compiled = graph.compile();
    const outputData = resolve(this.luma, compiled, params);
    this.outputs = {
      rowIndices: rowIndices.data.map(outputData),
      selectedCounts: selectedCounts.data.map(outputData),
      selectionMask: selectionMask.data.map(outputData),
    };
    this.runner = new CommandGraphRunner(this.luma, compiled, inspector);
  }

  /** The compiled command graph, for `describeCommandGraph` and the inspector. */
  get commandGraph(): CompiledGPUCommandGraph<GPUDataFrameQueryParameters> {
    return this.runner.graph;
  }

  /**
   * Record the filter into a fresh luma encoder and submit it. luma's `encode` takes its own
   * `CommandEncoder`, not a `GPUCommandEncoder`, so this is a separate submission; queue order
   * still puts it ahead of any render pass submitted afterwards.
   */
  run(params: Record<string, number> = {}): void {
    this.runner.run(params);
  }

  /**
   * luma's handles on this filter's buffers: the input columns as it reads them, and its outputs.
   * A graph that imports these (`importGPUData`) reads the same luma buffers, so
   * `describeCommandGraphs` draws the two graphs as one.
   */
  data(batch = 0): { columns: Record<string, GPUData>; rowIndices: GPUData; selectedCount: GPUData; selectionMask: GPUData } {
    return {
      columns: this.batchData[batch].gpuData,
      rowIndices: this.outputs.rowIndices[batch],
      selectedCount: this.outputs.selectedCounts[batch],
      selectionMask: this.outputs.selectionMask[batch],
    };
  }

  /**
   * Compacted selected-row ids for batch `i` (u32, source-row numbering). luma packs the
   * outputs of contiguous batches into one buffer, so a batch's range can start past zero.
   */
  rowIndices(batch = 0): BufferRange {
    return rangeOf(this.outputs.rowIndices[batch]);
  }

  /** One u32: how many rows batch `i` selected. Stays on the GPU. */
  selectedCount(batch = 0): BufferRange {
    return rangeOf(this.outputs.selectedCounts[batch]);
  }

  /** 0/1 u32 per source row, for comparison with our own discard mask. */
  selectionMask(batch = 0): BufferRange {
    return rangeOf(this.outputs.selectionMask[batch]);
  }

  /**
   * Copy the selected count into the `instanceCount` slot of a `drawIndirect` argument buffer,
   * so the draw that follows sizes itself without the CPU ever learning the count.
   */
  writeIndirectCount(encoder: GPUCommandEncoder, indirect: GPUBuffer, batch = 0): void {
    const { buffer, byteOffset } = this.selectedCount(batch);
    encoder.copyBufferToBuffer(buffer, byteOffset, indirect, 4, 4);
  }

  destroy(): void {
    this.runner.destroy();
    // Releases the query's outputs too: a compiled graph owns its contributions.
    this.runner.graph.destroy();
    this.frame.destroy();
    // The wrappers borrow our buffers; luma's destroy would destroy the handle, so drop them
    // without calling it.
    this.wrapped.length = 0;
  }
}

/** One aggregate over the filtered rows, per group: luma's dense count/sum/min/max/mean. */
export type LumaAggregate = 'count' | { sum: string } | { min: string } | { max: string } | { mean: string };

export interface LumaGroupByProps {
  /** luma's wrapper over the device that owns the buffers, from `attachLuma`. */
  luma: WebGPUDevice;
  /**
   * The group key: u32, dense in `[0, groupCount)`. luma's group-by only takes dense keys, so
   * it never has to size an output on the CPU; DuckDB makes a key dense at load time
   * (`floor(...)` for a bin, `dense_rank()` for a sparse id).
   */
  key: { name: string; buffer: GPUBuffer };
  groupCount: number;
  /** f32 columns the predicate and the aggregates read, `rows` long, already on the GPU. */
  columns: Record<string, GPUBuffer>;
  rows: number;
  aggregates: Record<string, LumaAggregate>;
  /** Optional filter ahead of the grouping, in our IR; must be `compactable`. */
  predicate?: Expr;
  params?: Record<string, number>;
  /** As `LumaFilterProps.inspector`. */
  inspector?: GPUCommandGraphInspector;
}

/**
 * A compiled luma dense group-by over existing buffers: `WHERE predicate GROUP BY key`.
 *
 * Every output is `groupCount` long and stays on the GPU. A parameter change re-encodes the
 * same graph — no recompile, no allocation, no readback — which is what makes a linked
 * histogram's brush a uniform write rather than a requery.
 */
export class LumaGroupBy {
  readonly luma: WebGPUDevice;
  readonly groupCount: number;
  private readonly frame: GPUDataFrame;
  private readonly table: GPUTable;
  private readonly runner: CommandGraphRunner;
  private readonly wrapped: LumaBuffer[] = [];
  private readonly batchData: GPURecordBatch[];

  constructor(props: LumaGroupByProps) {
    const { luma, key, groupCount, columns, rows, aggregates, predicate, params = {}, inspector } = props;
    const expr = predicate ? toLumaExpr(predicate, params) : null;
    if (predicate && !expr) throw new Error('predicate has no luma GPU Dataframe form');

    this.luma = luma;
    this.groupCount = groupCount;
    const formatted: Record<string, ColumnRef> = { [key.name]: { buffer: key.buffer, format: 'uint32' } };
    for (const [name, buffer] of Object.entries(columns)) formatted[name] = { buffer, format: 'float32' };
    const batches = borrowColumns(this.luma, formatted, rows, Math.max(1, rows), this.wrapped);
    this.batchData = batches;

    this.frame = new GPUDataFrame({ table: new GPUTable({ batches }), ownership: 'borrowed' });
    const graph = new GPUCommandGraph<GPUDataFrameQueryParameters>(this.luma, { id: graphId('noodles-luma-group-by') });
    // Column names are runtime strings here, so luma's schema-typed builders see `never`. LuSQL
    // crosses the same boundary the same way.
    const base = (expr ? this.frame.query().filter(expr) : this.frame.query()) as unknown as {
      groupBy(key: string, options: { groupCount: number }): {
        aggregate(definitions: Record<string, LumaAggregate>): Parameters<typeof graph.add>[0];
      };
    };
    graph.add(base.groupBy(key.name, { groupCount }).aggregate(aggregates), { id: 'query' });
    this.table = graph.getContribution<GPUDataFrameTableContribution>('query').table;
    this.runner = new CommandGraphRunner(this.luma, graph.compile(), inspector);
  }

  /** The compiled command graph, for `describeCommandGraph` and the inspector. */
  get commandGraph(): CompiledGPUCommandGraph<GPUDataFrameQueryParameters> {
    return this.runner.graph;
  }

  /** Re-run the graph with new parameter values; a separate submission, like `LumaFilter.run`. */
  run(params: Record<string, number> = {}): void {
    this.runner.run(params);
  }

  /** luma's handles on the input columns and on each aggregate's output, as `LumaFilter.data`. */
  data(): { columns: Record<string, GPUData>; outputs: Record<string, GPUData> } {
    return { columns: this.batchData[0].gpuData, outputs: this.table.batches[0].gpuData };
  }

  /** One aggregate's `groupCount` values: u32 for `count`, f32 otherwise. */
  output(name: string): GPUBuffer {
    const data = this.table.batches[0].gpuData[name];
    if (!data) throw new Error(`no group-by output "${name}"`);
    return rangeOf(data).buffer;
  }

  destroy(): void {
    this.runner.destroy();
    this.runner.graph.destroy();
    this.frame.destroy();
    this.wrapped.length = 0;
  }
}

/**
 * Encodes and submits one compiled command graph, through a `GPUCommandGraphInspector` when given
 * one, so CPU timings are recorded on every run. A GPU Dataframe query's `encode` is
 * `graph.encode(encoder, { parameters })` underneath, so running its graph directly is the same.
 *
 * GPU timings need a timestamp query set on the encoder. One set is reused, so a run whose
 * previous timing read has not resolved goes untimed: writing new timestamps into a set that is
 * still being read back returns the new run's numbers as the old one's, or a mix of the two.
 */
export class CommandGraphRunner<P extends GPUDataFrameQueryParameters = GPUDataFrameQueryParameters> {
  private readonly observation?: GPUCommandGraphInspectorObservation<P>;
  private readonly querySet?: QuerySet;
  private reading = false;

  constructor(
    private readonly luma: WebGPUDevice,
    readonly graph: CompiledGPUCommandGraph<P>,
    inspector?: GPUCommandGraphInspector,
  ) {
    if (!inspector) return;
    this.observation = inspector.observeGraph(this.graph);
    if (this.luma.features.has('timestamp-query')) {
      // Two timestamps per pass; luma keeps every node in its own pass while profiling.
      this.querySet = this.luma.createQuerySet({ type: 'timestamp', count: 2 * this.graph.stats.nodeOrder.length });
    }
  }

  run(parameters: P): void {
    const timed = this.querySet !== undefined && !this.reading;
    const encoder: CommandEncoder = this.luma.createCommandEncoder({
      id: this.graph.id, timeProfilingQuerySet: timed ? this.querySet : null,
    });
    if (!this.observation) {
      this.graph.encode(encoder, { parameters });
      this.luma.submit(encoder.finish() as Parameters<WebGPUDevice['submit']>[0]);
      return;
    }
    const encoding = this.observation.encode(encoder, { parameters });
    this.luma.submit(encoder.finish() as Parameters<WebGPUDevice['submit']>[0]);
    if (timed) {
      this.reading = true;
      // The inspector counts a failed read rather than rethrowing it.
      void this.observation.recordGPUTimings(encoding).finally(() => { this.reading = false; });
    }
  }

  destroy(): void {
    this.observation?.detach();
    this.querySet?.destroy();
  }
}

/**
 * A graph id unique to this page. luma's inspector keys registrations by graph id, and a second
 * graph registered under an id replaces the first: two filters sharing `noodles-luma-filter`
 * left the first one's timings silently going nowhere.
 */
let graphCount = 0;
export function graphId(prefix: string): string {
  return `${prefix}-${++graphCount}`;
}

/**
 * Hand a query's output buffers to a consumer outside its graph.
 *
 * A contribution publishes its selection as graph views, which name a buffer but do not carry it:
 * luma's intent is that a consumer joins the same graph. Our draw is a raw WebGPU pass outside
 * it. luma resolves a view to its buffer only through the `getBuffer` a pass gets while encoding,
 * so this adds a pass that records nothing and keeps what it is given. The function it returns
 * encodes the compiled graph once, into an encoder that is thrown away, so the buffers are known
 * before the first run. After that the pass is skipped. It declares no resources because it reads
 * none: declaring them would make the outputs look consumed to `describeCommandGraph`.
 */
function exposeOutputs(graph: GPUCommandGraph<GPUDataFrameQueryParameters>, views: GPUGraphDataView<'uint32'>[]) {
  // Fused batches are ranges of one buffer, so there are far fewer buffers than views.
  const handles = [...new Set(views.map((v) => v.buffer))];
  const found = new Map<GPUGraphDataView['buffer'], LumaBuffer>();
  graph.addCopyPass({
    id: 'query-expose-outputs',
    description: 'Records no commands. Resolves the output buffers once, for the draw outside this graph.',
    condition: { id: 'outputs unresolved', source: 'cpu', evaluate: () => found.size === 0 },
    compile: () => ({
      encode: ({ getBuffer }) => { for (const h of handles) found.set(h, getBuffer(h)); },
    }),
  });
  return (luma: WebGPUDevice, compiled: CompiledGPUCommandGraph<GPUDataFrameQueryParameters>, parameters: GPUDataFrameQueryParameters) => {
    const encoder = luma.createCommandEncoder({ id: 'resolve outputs' });
    compiled.encode(encoder, { parameters });
    encoder.destroy();
    return (view: GPUGraphDataView<'uint32'>): GPUData => new GPUData({
      buffer: found.get(view.buffer)! as GPUData['buffer'],
      format: view.format, length: view.length, byteOffset: view.byteOffset, bufferOwnership: 'borrow',
    });
  };
}

/** A buffer and where in it the data starts. */
export interface BufferRange {
  buffer: GPUBuffer;
  byteOffset: number;
}

type ColumnRef = { buffer: GPUBuffer; format: 'float32' | 'uint32' };

/**
 * Present our buffers to luma as record batches of `step` rows, borrowed rather than copied.
 * The luma wrappers are pushed onto `wrapped` so the owner can drop them without destroying
 * the handles.
 */
function borrowColumns(
  luma: WebGPUDevice, columns: Record<string, ColumnRef>, rows: number, step: number, wrapped: LumaBuffer[],
): GPURecordBatch[] {
  const buffers: Record<string, { buffer: LumaBuffer; format: ColumnRef['format'] }> = {};
  for (const [name, { buffer: handle, format }] of Object.entries(columns)) {
    const buffer = luma.createBuffer({
      id: `luma:${name}`,
      handle,
      byteLength: handle.size,
      usage: LumaBuffer.STORAGE | LumaBuffer.COPY_SRC | LumaBuffer.COPY_DST,
    });
    wrapped.push(buffer);
    buffers[name] = { buffer, format };
  }

  const batches: GPURecordBatch[] = [];
  for (let offset = 0, index = 0; offset < rows; offset += step, index++) {
    const length = Math.min(step, rows - offset);
    const gpuData: Record<string, GPUData> = {};
    for (const [name, { buffer, format }] of Object.entries(buffers)) {
      // A view at a byte offset, not a copy. Storage bindings need 256-byte-aligned offsets,
      // which 2048 four-byte rows (8 KiB) satisfy.
      gpuData[name] = new GPUData({ buffer, format, length, byteOffset: offset * 4, bufferOwnership: 'borrow' });
    }
    batches.push(new GPURecordBatch({
      gpuData,
      fields: Object.entries(buffers).map(([name, { format }]) => ({ name, format, nullable: false })),
      sourceInfo: { sourceBatchIndex: index, sourceRowIndexOffset: offset, sourceRowCount: length },
    }));
  }
  return batches;
}

/**
 * luma's wrapper over a `GPUDevice` the application created: same device, same limits, same
 * buffers. luma keeps one wrapper per device, so calling this again returns the first. The
 * device stays ours; destroying the wrapper does not destroy it.
 *
 * `'core'` because `requestDevice` without a feature level is a core device, and a browser with
 * no compatibility mode does not say so in `device.features`; luma would assume the lesser one.
 */
export function attachLuma(device: GPUDevice): Promise<WebGPUDevice> {
  return webgpuAdapter.attach(device, { featureLevel: 'core' });
}

/**
 * The runtime's compaction engine: `new Runtime(gpu, sql, { compactor: await lumaCompactor(gpu.device) })`
 * lets the planner remove rows on the GPU (`TargetCaps.compaction`). Attaching luma is
 * asynchronous and compiling a compaction is not, which is why the factory is made up front.
 */
export async function lumaCompactor(device: GPUDevice): Promise<CompactorFactory> {
  const luma = await attachLuma(device);
  return ({ columns, rows, predicate, params }) => {
    // Packed, so there is one batch and both ranges start at zero, which `Compactor` assumes.
    const filter = new LumaFilter({ luma, columns, rows, predicate, params, topology: { kind: 'packed' } });
    return {
      run: (values) => filter.run(values),
      indices: filter.rowIndices().buffer,
      count: filter.selectedCount().buffer,
      destroy: () => filter.destroy(),
    };
  };
}

function rangeOf(data: GPUData): BufferRange {
  const buffer = data.buffer instanceof LumaBuffer ? data.buffer : data.buffer.buffer;
  return { buffer: (buffer as unknown as { handle: GPUBuffer }).handle, byteOffset: data.byteOffset };
}
