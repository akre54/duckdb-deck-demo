import { describe, it, expect, beforeAll } from 'vitest';
import { splitHiLo } from '@noodles.gl/planner';
import { duck, gpuDevice, expectNoGpuError, readBuffer } from './harness.js';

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

const SPLIT_F64_WGSL = /* wgsl */ `
struct Split { hi: f32, lo: f32 };

// One IEEE double, given as its low and high u32 words (little-endian, as Arrow stores it),
// to f32 hi + f32 lo with hi = round-to-nearest-even(v) and lo = v - hi rounded to f32.
// That is what Math.fround(v) and Math.fround(v - hi) give on the CPU. Zero and subnormals
// flush to zero; an f32 exponent out of range gives a signed infinity. Neither occurs in
// coordinates.
fn splitF64(w0: u32, w1: u32) -> Split {
  let sign = w1 & 0x80000000u;
  let e = i32((w1 >> 20u) & 0x7ffu);
  if (e == 0) { return Split(0.0, 0.0); }
  let mh = w1 & 0xfffffu;
  if (e == 0x7ff) {
    if ((mh | w0) == 0u) { return Split(bitcast<f32>(sign | 0x7f800000u), 0.0); }
    // A constant NaN is a shader-creation error, so derive it from a runtime value.
    return Split(bitcast<f32>(0x7fc00000u | (w1 & 0u)), 0.0);
  }
  let e32 = e - 1023 + 127;
  if (e32 >= 255) { return Split(bitcast<f32>(sign | 0x7f800000u), 0.0); }
  if (e32 <= 0) { return Split(0.0, 0.0); }
  // 52-bit mantissa = mh (20 bits) : w0 (32 bits). f32 keeps the top 23; 29 bits are left over.
  let mant = (mh << 3u) | (w0 >> 29u);
  let rest = w0 & 0x1fffffffu;
  var residual = i32(rest);
  var carry = 0u;
  if (rest > 0x10000000u || (rest == 0x10000000u && (mant & 1u) == 1u)) {
    carry = 1u;
    residual = residual - 0x20000000;
  }
  // A mantissa carry into the exponent field is correct as plain integer addition.
  let hi = bitcast<f32>(sign | (((u32(e32) << 23u) | mant) + carry));
  var lo = ldexp(f32(residual), e - 1023 - 52);
  if (sign != 0u) { lo = -lo; }
  return Split(hi, lo);
}
`;

const KERNEL_WGSL = `${SPLIT_F64_WGSL}
@group(0) @binding(0) var<storage, read> xs: array<u32>;
@group(0) @binding(1) var<storage, read> ys: array<u32>;
@group(0) @binding(2) var<storage, read_write> out: array<vec4<f32>>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= arrayLength(&out)) { return; }
  let x = splitF64(xs[2u * i], xs[2u * i + 1u]);
  let y = splitF64(ys[2u * i], ys[2u * i + 1u]);
  out[i] = vec4<f32>(x.hi, y.hi, x.lo, y.lo);
}`;

interface Chunk {
  x: Float64Array;
  y: Float64Array;
}

/** The x and y f64 views of every Arrow batch of a `LIST(STRUCT(x, y))` column. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function chunksOf(column: any): Chunk[] {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return column.data.map((batch: any) => {
    const struct = batch.children[0];
    const view = (i: number): Float64Array => {
      const child = struct.children[i];
      const start = struct.offset + child.offset;
      return child.values.subarray(start, start + struct.length);
    };
    return { x: view(0), y: view(1) };
  });
}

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
