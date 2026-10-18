import { describe, it, expect, beforeAll } from 'vitest';
import { splitHiLo } from '@noodles.gl/planner';
import { duck, gpuDevice, expectNoGpuError, readBuffer } from './harness.js';
import { KERNEL_WGSL, chunksOf, type Chunk } from './geometry-kernels.js';

/**
 * Getting a DuckDB line column onto the GPU as `hilo` positions, three ways.
 *
 * DuckDB-Wasm returns a `LIST(STRUCT(x DOUBLE, y DOUBLE))` column as 2048-row Arrow batches.
 * Each batch's x and y values are contiguous f64 buffers. WebGPU has no f64, so something has
 * to turn them into the f32 hi/lo pairs the points pass reads. The question is where.
 *
 *   cpu-f32    narrow and interleave to f32 on the CPU, then one writeBuffer (no hilo; the
 *              floor for any CPU path, and not enough precision for deep zoom)
 *   cpu-hilo   `splitHiLo`'s arithmetic on the CPU, then one writeBuffer
 *   gpu-hilo   writeBuffer each batch's raw f64 bytes at an offset (no concatenation), then
 *              split on the GPU. The CPU never touches a coordinate.
 *
 * The GPU kernel decodes the IEEE double from its two u32 halves, since WGSL has no f64. Its
 * output is compared bit for bit with `splitHiLo`, so it is the same representation, not an
 * approximation of it.
 */

const LINES = 100_000;
const VERTS_PER_LINE = 50;
const REPS = 5;

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const summary = (xs: number[]) => `${Math.min(...xs).toFixed(1)} min / ${median(xs).toFixed(1)} median`;

let device: GPUDevice;
let chunks: Chunk[];
let vertices = 0;

beforeAll(async () => {
  device = await gpuDevice();
  const sql = await duck();
  await sql.exec(`
CREATE OR REPLACE TABLE geo_lines AS
SELECT list_transform(range(${VERTS_PER_LINE}), k -> {
  'x': -74 + (i % 1000) * 0.001 + k * 0.0001 * sin(i + k),
  'y':  40 + (i // 1000) * 0.001 + k * 0.0001 * cos(i + k)
}) AS geom
FROM range(${LINES}) t(i)`);
  const { table } = await sql.run('SELECT geom FROM geo_lines');
  chunks = chunksOf(table.getChildAt(0));
  vertices = chunks.reduce((n, c) => n + c.x.length, 0);
});

describe('line geometry to GPU hilo positions', () => {
  it('reads the Arrow batches correctly', async () => {
    // Independent of the extraction code above: DuckDB's own sums over the same column.
    const sql = await duck();
    const { table } = await sql.run(
      'SELECT count(*)::DOUBLE AS n, sum(p.x) AS sx, sum(p.y) AS sy FROM (SELECT unnest(geom) AS p FROM geo_lines)',
    );
    const row = table.get(0)!.toJSON() as { n: number; sx: number; sy: number };
    let sx = 0;
    let sy = 0;
    for (const c of chunks) for (let i = 0; i < c.x.length; i++) { sx += c.x[i]; sy += c.y[i]; }
    expect(vertices).toBe(LINES * VERTS_PER_LINE);
    expect(row.n).toBe(vertices);
    expect(Math.abs(sx - row.sx) / Math.abs(row.sx)).toBeLessThan(1e-9);
    expect(Math.abs(sy - row.sy) / Math.abs(row.sy)).toBeLessThan(1e-9);
    console.info(`batches: ${chunks.length}, vertices: ${vertices}`);
  });

  it('splits f64 on the GPU exactly as splitHiLo does', async () => {
    // Special values first, then the real data. The specials include the f32 rounding ties and
    // a mantissa that carries into the exponent, which are the branches coordinates rarely hit.
    const specials = new Float64Array([
      0, -0, 1, -1, 0.1, -0.1, 74.00390625, -74.00390625, 1e-5, 1e5, 123456.789, -123456.789,
      16777217, 16777219, 1 + 2 ** -24, 1 + 3 * 2 ** -24, 2 - 2 ** -25, 2 - 2 ** -30,
      3.4e38, -3.4e38, 40.7128, -73.9857, 0.31, 0.31 + 2e-8,
    ]);
    const check = async (x: Float64Array, y: Float64Array, label: string) => {
      const n = x.length;
      const out = await runKernel([{ x, y }], n);
      const interleaved = new Float64Array(n * 2);
      for (let i = 0; i < n; i++) { interleaved[2 * i] = x[i]; interleaved[2 * i + 1] = y[i]; }
      const expected = splitHiLo(interleaved, 2, n);
      let bad = 0;
      for (let i = 0; i < expected.length; i++) {
        if (!Object.is(out[i], expected[i]) && !(out[i] === 0 && expected[i] === 0)) {
          if (bad++ < 5) console.error(`${label}[${i}]: gpu ${out[i]} vs cpu ${expected[i]}`);
        }
      }
      expect(bad, `${label}: mismatches`).toBe(0);
    };
    await check(specials, specials.slice().reverse(), 'specials');
    const first = chunks[0];
    await check(first.x, first.y, 'first batch');
    const last = chunks[chunks.length - 1];
    await check(last.x, last.y, 'last batch');
  });

  it('times the three routes', async () => {
    const info = device.adapterInfo;
    console.info(`adapter: ${info.vendor} ${info.architecture} ${info.description}`);

    // Pipeline and buffers are made once. Their cost is not part of the route.
    const { xs, ys, out, pipeline, bind } = setupKernel(vertices);
    const cpuF32Buf = device.createBuffer({ size: vertices * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    const cpuHiloBuf = device.createBuffer({ size: vertices * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });

    const timed = async (run: () => void): Promise<number> => {
      const t = performance.now();
      run();
      await device.queue.onSubmittedWorkDone();
      return performance.now() - t;
    };

    const cpuF32 = () => {
      const f = new Float32Array(vertices * 2);
      let o = 0;
      for (const c of chunks) for (let i = 0; i < c.x.length; i++, o += 2) { f[o] = c.x[i]; f[o + 1] = c.y[i]; }
      device.queue.writeBuffer(cpuF32Buf, 0, f as unknown as GPUAllowSharedBufferSource);
    };
    const cpuHilo = () => {
      const f = new Float32Array(vertices * 4);
      let o = 0;
      for (const c of chunks) {
        for (let i = 0; i < c.x.length; i++, o += 4) {
          const x = c.x[i];
          const y = c.y[i];
          const xh = Math.fround(x);
          const yh = Math.fround(y);
          f[o] = xh; f[o + 1] = yh; f[o + 2] = x - xh; f[o + 3] = y - yh;
        }
      }
      device.queue.writeBuffer(cpuHiloBuf, 0, f as unknown as GPUAllowSharedBufferSource);
    };
    let uploadMs = 0;
    const gpuHilo = async () => {
      const t = performance.now();
      let base = 0;
      for (const c of chunks) {
        device.queue.writeBuffer(xs, base * 8, c.x.buffer as ArrayBuffer, c.x.byteOffset, c.x.byteLength);
        device.queue.writeBuffer(ys, base * 8, c.y.buffer as ArrayBuffer, c.y.byteOffset, c.y.byteLength);
        base += c.x.length;
      }
      await device.queue.onSubmittedWorkDone();
      uploadMs = performance.now() - t;
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bind);
      pass.dispatchWorkgroups(Math.ceil(vertices / 256));
      pass.end();
      device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();
      return performance.now() - t;
    };

    await expectNoGpuError(device, async () => {
      // Warm up each route once: shader compile, driver allocation, JIT.
      cpuF32(); cpuHilo(); await gpuHilo();
      await device.queue.onSubmittedWorkDone();
    });

    const results = { 'cpu-f32': [] as number[], 'cpu-hilo': [] as number[], 'gpu-hilo': [] as number[], 'gpu upload only': [] as number[] };
    for (let r = 0; r < REPS; r++) {
      results['cpu-f32'].push(await timed(cpuF32));
      results['cpu-hilo'].push(await timed(cpuHilo));
      results['gpu-hilo'].push(await gpuHilo());
      results['gpu upload only'].push(uploadMs);
    }
    for (const [name, ms] of Object.entries(results)) console.info(`${name.padEnd(16)} ${summary(ms)} ms`);

    // The GPU result still has to be right after the timing loop.
    const check = await readBuffer(device, out, vertices * 4);
    const first = chunks[0];
    const expected = splitHiLo(Float64Array.from({ length: 2 * first.x.length }, (_, i) => (i % 2 ? first.y[(i - 1) / 2] : first.x[i / 2])), 2, first.x.length);
    // `+ 0` folds -0 to +0: the kernel flushes a zero residual to +0 where the CPU keeps the sign.
    expect(Array.from(check.subarray(0, 8), (v) => v + 0)).toEqual(Array.from(expected.subarray(0, 8), (v) => v + 0));
  });
});

function setupKernel(n: number) {
  const make = (size: number, usage: number) => device.createBuffer({ size, usage });
  const xs = make(n * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const ys = make(n * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const out = make(n * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  const module = device.createShaderModule({ code: KERNEL_WGSL });
  void module.getCompilationInfo().then((info) => {
    for (const m of info.messages) console.error(`wgsl ${m.type} ${m.lineNum}: ${m.message}`);
  });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [xs, ys, out].map((buffer, binding) => ({ binding, resource: { buffer } })),
  });
  return { xs, ys, out, pipeline, bind };
}

/** Upload `parts` batch by batch, run the kernel, and read `n` vertices of hilo back. */
async function runKernel(parts: Chunk[], n: number): Promise<Float32Array> {
  const { xs, ys, out, pipeline, bind } = setupKernel(n);
  return expectNoGpuError(device, async () => {
    let base = 0;
    for (const c of parts) {
      device.queue.writeBuffer(xs, base * 8, c.x.buffer as ArrayBuffer, c.x.byteOffset, c.x.byteLength);
      device.queue.writeBuffer(ys, base * 8, c.y.buffer as ArrayBuffer, c.y.byteOffset, c.y.byteLength);
      base += c.x.length;
    }
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bind);
    pass.dispatchWorkgroups(Math.ceil(n / 256));
    pass.end();
    device.queue.submit([encoder.finish()]);
    const result = await readBuffer(device, out, n * 4);
    for (const b of [xs, ys, out]) b.destroy();
    return result;
  });
}
