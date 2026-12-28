import { describe, it, expect, afterAll } from 'vitest';
import { commands } from '@vitest/browser/context';
import type { Table } from 'apache-arrow';
import { GPUCommandGraph } from '@luma.gl/graph/api';
import { makeGPUAnalyticsTableFromArrowTable } from '@luma.gl/graph/arrow';
import { GPUDataFrame, type GPUDataFrameQueryContribution } from '@luma.gl/graph/gpu-dataframe';
import { parseExpr } from '@noodles.gl/planner';
import { attachLuma, toLumaExpr } from '../../src/luma/index.js';
import { graphId } from '../../src/luma/dataframe.js';
import { duck, gpuDevice, readBufferU32, expectNoGpuError } from './harness.js';

/**
 * DuckDB's record batches through luma's own Arrow upload, with and without `packBatches`.
 *
 * The `luma-batched` engine in `engines.browser.test.ts` slices one buffer we uploaded, so its
 * batches are contiguous and luma can fuse them (luma.gl#3326). A DuckDB result handed to luma
 * as it comes is the other case: about one 2048-row batch per vector, each in its own GPU
 * buffer, which nothing can fuse. `packBatches` (luma.gl#3337) is luma's answer. Three uploads
 * of one Arrow table, then the same filter over each:
 *
 *   separate   luma's default, one buffer per DuckDB batch
 *   64k        `packBatches: { minBatchSize: 65536 }`
 *   packed     `packBatches: true`, one batch over the whole table
 *
 * `npm run perf:gpu` writes `tests/browser/__perf__/batches.json`.
 */

const PERF = import.meta.env.VITE_PERF === '1';
const SIZES = PERF ? [1_000_000, 4_000_000] : [20_000];
const REPS = PERF ? 9 : 3;
const MODES = [
  { name: 'separate', packBatches: false },
  { name: '64k', packBatches: { minBatchSize: 65_536 } },
  { name: 'packed', packBatches: true },
] as const;

interface Row {
  rows: number; mode: string; arrowBatches: number; gpuBatches: number;
  uploadMs: number; compileMs: number; firstMs: number; filterMs: number; dispatches: number;
}
const results: Row[] = [];

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

async function measure(table: Table, v: Float32Array, mode: (typeof MODES)[number]): Promise<Row> {
  const device = await gpuDevice();
  const luma = await attachLuma(device);
  const drain = () => device.queue.onSubmittedWorkDone();
  const expected = (cut: number) => v.reduce((n, x) => n + (x > cut ? 1 : 0), 0);

  await drain();
  let t = performance.now();
  const uploaded = makeGPUAnalyticsTableFromArrowTable(luma, table, { columns: ['v'], packBatches: mode.packBatches });
  await drain();
  const uploadMs = performance.now() - t;

  t = performance.now();
  const frame = new GPUDataFrame({ ...uploaded, ownership: 'owned' });
  const graph = new GPUCommandGraph<Record<string, number>>(luma, { id: graphId('bench-batches') });
  graph.add(frame.query().filter(toLumaExpr(parseExpr('v > {{cut}}'), { cut: 50 })!), { id: 'query' });
  const { selectedCounts } = graph.getContribution<GPUDataFrameQueryContribution>('query');
  const compiled = graph.compile();
  const compileMs = performance.now() - t;

  const run = async (cut: number) => {
    const s = performance.now();
    const encoder = luma.createCommandEncoder({});
    compiled.encode(encoder, { parameters: { cut } });
    luma.submit(encoder.finish() as Parameters<typeof luma.submit>[0]);
    await drain();
    return performance.now() - s;
  };
  const firstMs = await expectNoGpuError(device, () => run(50));
  const times: number[] = [];
  for (let i = 0; i < REPS; i++) times.push(await run(50 + (i % 2) * 0.001));

  // Summed on the CPU after the timing, one read per distinct buffer.
  const last = 50 + ((REPS - 1) % 2) * 0.001;
  const byBuffer = new Map<GPUBuffer, number[]>();
  for (const view of selectedCounts.data) {
    // luma-internal, and only to check the answer. `exposeOutputs` in src/luma/dataframe.ts is the
    // public route; it would add a pass to the graph this benchmark times.
    const handle = (view.buffer.defaultBuffer as unknown as { handle: GPUBuffer }).handle;
    byBuffer.set(handle, [...(byBuffer.get(handle) ?? []), view.byteOffset / 4]);
  }
  let selected = 0;
  for (const [buffer, slots] of byBuffer) {
    const words = await readBufferU32(device, buffer, Math.max(...slots) + 1);
    for (const slot of slots) selected += words[slot];
  }
  expect(selected, `${mode.name} count`).toBe(expected(last));

  const row: Row = {
    rows: v.length, mode: mode.name, arrowBatches: table.batches.length, gpuBatches: uploaded.table.batches.length,
    uploadMs, compileMs, firstMs, filterMs: median(times), dispatches: compiled.stats.nodeOrder.length,
  };
  compiled.destroy();
  frame.destroy();
  return row;
}

describe('DuckDB batches through luma’s Arrow upload', () => {
  for (const rows of SIZES) {
    it(`${rows.toLocaleString()} rows`, async () => {
      const sql = await duck();
      await sql.exec('SELECT setseed(0.42)');
      const { table } = await sql.run(`SELECT (random() * 100)::FLOAT AS v FROM range(0, ${rows})`);
      expect(table.batches.length).toBeGreaterThan(1);
      const v = table.getChild('v')!.toArray() as Float32Array;
      for (const mode of MODES) results.push(await measure(table, v, mode));
      const last = results.slice(-MODES.length);
      expect(last[0].gpuBatches).toBe(table.batches.length);
      expect(last[2].gpuBatches).toBe(1);
    });
  }

  afterAll(async () => {
    const fmt = (n: number) => n.toFixed(n < 10 ? 2 : 1);
    const md = [
      '| rows | upload | Arrow batches | GPU batches | graph nodes | upload ms | compile ms | first run ms | filter ms |',
      '|---:|---|---:|---:|---:|---:|---:|---:|---:|',
      ...results.map((r) => `| ${r.rows.toLocaleString()} | ${r.mode} | ${r.arrowBatches} | ${r.gpuBatches} | ${r.dispatches} | ${fmt(r.uploadMs)} | ${fmt(r.compileMs)} | ${fmt(r.firstMs)} | ${fmt(r.filterMs)} |`),
    ].join('\n');
    console.log(`\n${md}\n`);
    if (!PERF) return;
    const { vendor, architecture } = (await gpuDevice()).adapterInfo;
    await commands.writeFile('./__perf__/batches.json', JSON.stringify({ date: new Date().toISOString(), adapter: { vendor, architecture }, results }, null, 2));
    await commands.writeFile('./__perf__/batches.md', `${md}\n`);
  });
});
