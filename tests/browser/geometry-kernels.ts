/**
 * Pieces shared by the geometry benchmarks: the WGSL that splits a raw IEEE double into f32
 * hi/lo, and the reader for the x/y f64 views of a DuckDB `LIST(STRUCT(x, y))` column.
 */

export const SPLIT_F64_WGSL = /* wgsl */ `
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

export const KERNEL_WGSL = `${SPLIT_F64_WGSL}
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

export interface Chunk {
  x: Float64Array;
  y: Float64Array;
}

/** The x and y f64 views of every Arrow batch of a `LIST(STRUCT(x, y))` column. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function chunksOf(column: any): Chunk[] {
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

