import { it, expect, beforeAll } from 'vitest';
import {
  Binary, Field, Float64, List, RecordBatch, Schema, Struct, Table, makeData, tableToIPC,
} from 'apache-arrow';
import { duck, gpuDevice, expectNoGpuError } from './harness.js';
import { KERNEL_WGSL, chunksOf, type Chunk } from './geometry-kernels.js';

/**
 * Line geometry from a DuckDB-Wasm query to a buffer the GPU can draw, end to end, on whatever
 * DuckDB-Wasm version the run resolves (`DUCKDB_WASM_DIR` swaps it; see the config).
 *
 * The same 100k lines (50 vertices each) are stored three ways and read back:
 *   wkb      a BLOB column holding WKB, as `ST_AsWKB` returns it
 *   geometry the same bytes as a GEOMETRY column (DuckDB 1.5+), exported as `geoarrow.wkb`
 *   native   LIST(STRUCT(x DOUBLE, y DOUBLE)), the layout of a LINESTRING_2D
 *
 * Each route is timed from the start of the query until `onSubmittedWorkDone` says the GPU has
 * the buffer, which is what a layer needs before its first draw. Two outputs:
 *   f32   interleaved xy, 8 bytes a vertex
 *   hilo  xhi, yhi, xlo, ylo, 16 bytes a vertex (needed to zoom deep)
 * `query` is the await on the DuckDB call (execution, Arrow export, the copy out of the wasm
 * heap, the Arrow decode); `js` is everything after it.
 */

// Lines and points per line. Each shape is built, timed and dropped in turn. The 5M-vertex
// rows hold the vertex count and vary the shape: many short lines make the WKB decoder walk
// more headers, few long ones make it a straight run of doubles. 10M is the ceiling: past it
// the GPU buffers outgrow the default 128 MB binding limit and wasm's heap gets tight.
const SHAPES: [lines: number, points: number][] = [
  [1_000, 50],
  [10_000, 50],
  [100_000, 50],
  [200_000, 50],
  [1_000_000, 5],
  [2_000, 2_500],
];
const REPS = 6;
let LINES = 0;
let POINTS = 0;
let VERTICES = 0;

let device: GPUDevice;
let hasGeometry = false;

const coord = (i: number, k: number): [number, number] => [
  -74 + (i % 1000) * 0.001 + k * 0.0001 * Math.sin(i + k),
  40 + Math.floor(i / 1000) * 0.001 + k * 0.0001 * Math.cos(i + k),
];

function buildTables() {
  const xs = new Float64Array(VERTICES);
  const ys = new Float64Array(VERTICES);
  const wkb = new Uint8Array(LINES * (9 + POINTS * 16));
  const view = new DataView(wkb.buffer);
  const wkbOffsets = new Int32Array(LINES + 1);
  const listOffsets = new Int32Array(LINES + 1);
  let v = 0;
  for (let i = 0; i < LINES; i++) {
    const base = i * (9 + POINTS * 16);
    wkbOffsets[i] = base;
    listOffsets[i] = i * POINTS;
    view.setUint8(base, 1);
    view.setUint32(base + 1, 2, true); // LineString
    view.setUint32(base + 5, POINTS, true);
    for (let k = 0; k < POINTS; k++, v++) {
      const [x, y] = coord(i, k);
      xs[v] = x;
      ys[v] = y;
      view.setFloat64(base + 9 + k * 16, x, true);
      view.setFloat64(base + 17 + k * 16, y, true);
    }
  }
  wkbOffsets[LINES] = wkb.length;
  listOffsets[LINES] = VERTICES;

  const wkbData = makeData({ type: new Binary(), length: LINES, nullCount: 0, valueOffsets: wkbOffsets, data: wkb });
  const batchOf = (field: Field, data: ReturnType<typeof makeData>) => {
    const schema = new Schema([field]);
    const struct = makeData({ type: new Struct(schema.fields), length: LINES, nullCount: 0, children: [data] });
    return tableToIPC(new Table([new RecordBatch(schema, struct)]), 'stream');
  };

  const point = new Struct([new Field('x', new Float64(), false), new Field('y', new Float64(), false)]);
  const pointData = makeData({
    type: point, length: VERTICES, nullCount: 0,
    children: [makeData({ type: new Float64(), data: xs }), makeData({ type: new Float64(), data: ys })],
  });
  const listType = new List(new Field('l', point, false));
  const listData = makeData({ type: listType, length: LINES, nullCount: 0, valueOffsets: listOffsets, child: pointData });

  return {
    wkb: batchOf(new Field('geom', new Binary(), false), wkbData),
    geometry: batchOf(
      new Field('geom', new Binary(), false, new Map([['ARROW:extension:name', 'geoarrow.wkb'], ['ARROW:extension:metadata', '{}']])),
      wkbData,
    ),
    native: batchOf(new Field('geom', listType, false), listData),
  };
}

/** WKB LineStrings across Arrow batches to one Float32Array, interleaved xy or hilo. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function decodeWkb(column: any, hilo: boolean): Float32Array {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const parts = column.data.map((d: any) => ({
    off: d.valueOffsets as Int32Array,
    bytes: d.values as Uint8Array,
    dv: new DataView(d.values.buffer, d.values.byteOffset, d.values.byteLength),
    n: d.length as number,
  }));
  let total = 0;
  for (const { off, bytes, dv, n } of parts) {
    for (let i = 0; i < n; i++) total += dv.getUint32(off[i] + 5, bytes[off[i]] === 1);
  }
  const out = new Float32Array(total * (hilo ? 4 : 2));
  let o = 0;
  for (const { off, bytes, dv, n } of parts) {
    for (let i = 0; i < n; i++) {
      const p = off[i];
      const le = bytes[p] === 1;
      const count = dv.getUint32(p + 5, le);
      for (let k = 0; k < count; k++) {
        const x = dv.getFloat64(p + 9 + k * 16, le);
        const y = dv.getFloat64(p + 17 + k * 16, le);
        if (hilo) {
          const xh = Math.fround(x);
          const yh = Math.fround(y);
          out[o] = xh; out[o + 1] = yh; out[o + 2] = x - xh; out[o + 3] = y - yh;
          o += 4;
        } else {
          out[o] = x; out[o + 1] = y;
          o += 2;
        }
      }
    }
  }
  return out;
}

function narrowNative(chunks: Chunk[], hilo: boolean): Float32Array {
  const out = new Float32Array(VERTICES * (hilo ? 4 : 2));
  let o = 0;
  for (const c of chunks) {
    for (let i = 0; i < c.x.length; i++) {
      const x = c.x[i];
      const y = c.y[i];
      if (hilo) {
        const xh = Math.fround(x);
        const yh = Math.fround(y);
        out[o] = xh; out[o + 1] = yh; out[o + 2] = x - xh; out[o + 3] = y - yh;
        o += 4;
      } else {
        out[o] = x; out[o + 1] = y;
        o += 2;
      }
    }
  }
  return out;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

beforeAll(async () => {
  device = await gpuDevice();
});

it('line geometry, query to GPU buffer', async () => {
  const sql = await duck();
  // VITE_GEOM_LINES=100000 runs one shape alone, for a fresh heap.
  const only = Number(import.meta.env.VITE_GEOM_LINES ?? 0);
  for (const [lines, points] of SHAPES) {
    if (only && lines !== only) continue;
    LINES = lines;
    POINTS = points;
    VERTICES = lines * points;
    await runShape(sql);
  }
}, 900_000);

async function runShape(sql: Awaited<ReturnType<typeof duck>>) {
  for (const t of ['t_wkb', 't_geometry', 't_native']) await sql.exec(`DROP TABLE IF EXISTS ${t}`);
  const tables = buildTables();
  await sql.insertArrowIPC('t_wkb', tables.wkb);
  await sql.insertArrowIPC('t_geometry', tables.geometry);
  await sql.insertArrowIPC('t_native', tables.native);
  const version = (await sql.run('SELECT version() AS v')).table.get(0)!.toJSON().v;
  const types = Object.fromEntries(
    await Promise.all(['t_wkb', 't_geometry', 't_native'].map(async (t) => [t, [...(await sql.describe(t)).values()][0]])),
  );
  hasGeometry = types.t_geometry === 'GEOMETRY';
  console.info(`${LINES} lines x ${POINTS} points = ${VERTICES} vertices. DuckDB-Wasm ${version}; column types ${JSON.stringify(types)}; adapter ${device.adapterInfo.vendor} ${device.adapterInfo.architecture}`);

  const make = (size: number, usage: number) => device.createBuffer({ size, usage });
  const f32Buf = make(VERTICES * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const hiloBuf = make(VERTICES * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const xs = make(VERTICES * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const ys = make(VERTICES * 8, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  const out = make(VERTICES * 16, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC);
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: KERNEL_WGSL }), entryPoint: 'main' },
  });
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [xs, ys, out].map((buffer, binding) => ({ binding, resource: { buffer } })),
  });
  const write = (buf: GPUBuffer, data: Float32Array) =>
    device.queue.writeBuffer(buf, 0, data as unknown as GPUAllowSharedBufferSource);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  type Finish = (table: any) => void;
  const routes: { name: string; query: string; finish: Finish }[] = [
    { name: 'wkb blob -> f32', query: 'SELECT geom FROM t_wkb', finish: (t) => write(f32Buf, decodeWkb(t.getChildAt(0), false)) },
    { name: 'wkb blob -> hilo', query: 'SELECT geom FROM t_wkb', finish: (t) => write(hiloBuf, decodeWkb(t.getChildAt(0), true)) },
    ...(hasGeometry
      ? [
          { name: 'GEOMETRY -> f32', query: 'SELECT geom FROM t_geometry', finish: ((t) => write(f32Buf, decodeWkb(t.getChildAt(0), false))) as Finish },
          { name: 'GEOMETRY -> hilo', query: 'SELECT geom FROM t_geometry', finish: ((t) => write(hiloBuf, decodeWkb(t.getChildAt(0), true))) as Finish },
        ]
      : []),
    { name: 'native -> f32', query: 'SELECT geom FROM t_native', finish: (t) => write(f32Buf, narrowNative(chunksOf(t.getChildAt(0)), false)) },
    { name: 'native -> hilo (cpu)', query: 'SELECT geom FROM t_native', finish: (t) => write(hiloBuf, narrowNative(chunksOf(t.getChildAt(0)), true)) },
    ...(VERTICES * 16 > 128 * 2 ** 20 ? [] : [{
      name: 'native -> hilo (gpu)',
      query: 'SELECT geom FROM t_native',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      finish: (t: any) => {
        let base = 0;
        for (const c of chunksOf(t.getChildAt(0))) {
          device.queue.writeBuffer(xs, base * 8, c.x.buffer as ArrayBuffer, c.x.byteOffset, c.x.byteLength);
          device.queue.writeBuffer(ys, base * 8, c.y.buffer as ArrayBuffer, c.y.byteOffset, c.y.byteLength);
          base += c.x.length;
        }
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bind);
        pass.dispatchWorkgroups(Math.ceil(VERTICES / 256));
        pass.end();
        device.queue.submit([encoder.finish()]);
      },
    }]),
  ];

  const rows: string[] = [];
  await expectNoGpuError(device, async () => {
    for (const route of routes) {
      const q: number[] = [];
      const j: number[] = [];
      for (let r = 0; r < REPS + 1; r++) {
        const t0 = performance.now();
        const { table } = await sql.run(route.query);
        const t1 = performance.now();
        route.finish(table);
        await device.queue.onSubmittedWorkDone();
        const t2 = performance.now();
        if (r > 0) { q.push(t1 - t0); j.push(t2 - t1); } // the first run warms the route
      }
      const total = q.map((x, i) => x + j[i]);
      rows.push(`| ${route.name} | ${median(q).toFixed(0)} | ${median(j).toFixed(0)} | ${median(total).toFixed(0)} | ${Math.min(...total).toFixed(0)} |`);
    }
  });
  console.info(`\n${LINES} x ${POINTS}\n| route | query ms | js + upload ms | total median | total min |\n|---|---|---|---|---|\n${rows.join('\n')}`);
  expect(rows.length).toBe(routes.length);
  for (const b of [f32Buf, hiloBuf, xs, ys, out]) b.destroy();
}
