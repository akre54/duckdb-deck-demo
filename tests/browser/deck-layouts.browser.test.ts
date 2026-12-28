import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Deck, OrthographicView } from '@deck.gl/core';
import { ScatterplotLayer } from '@deck.gl/layers';
import { Buffer as LumaBuffer, type Device } from '@luma.gl/core';
import { webgpuAdapter } from '@luma.gl/core/webgpu';
import { gpuDevice } from './harness.js';

/**
 * Which compute-written layouts deck draws on WebGPU, one at a time (FINDINGS §5a).
 *
 * `DeckWebgpuPane` hands deck hilo positions and packed RGBA8 colors because the plain layouts
 * failed on deck 9.4. This binds the plain ones, so a deck release that accepts them fails
 * a test here, and the workaround can go. Pixels are checked as well as errors: a layout that
 * binds without complaint can still put the dots in the wrong place.
 *
 * TODO(deck.gl#10776): float32 positions. TODO(deck.gl#10753): 3-component 8-bit colors.
 */

const SIZE = 64;
let gpu: GPUDevice;
let device: Device;
let canvas: HTMLCanvasElement;

beforeAll(async () => {
  // Its own device: luma keeps one wrapper per GPUDevice and only the first attach gets a canvas.
  const adapter = await (await gpuDevice(), navigator.gpu.requestAdapter());
  gpu = await adapter!.requestDevice();
  canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  canvas.style.width = canvas.style.height = `${SIZE}px`;
  document.body.append(canvas);
  device = await webgpuAdapter.attach(gpu, { featureLevel: 'core', createCanvasContext: { canvas } });
});
afterAll(() => canvas.remove());

/** Run WGSL that fills `out`, and return the buffer it wrote. */
function computed(words: number, body: string): LumaBuffer {
  const buffer = device.createBuffer({ byteLength: words * 4, usage: LumaBuffer.STORAGE | LumaBuffer.VERTEX });
  const module = gpu.createShaderModule({
    code: `@group(0) @binding(0) var<storage, read_write> out: array<f32>;
@compute @workgroup_size(1) fn main() { ${body} }`,
  });
  const pipeline = gpu.createComputePipeline({ layout: 'auto', compute: { module } });
  const encoder = gpu.createCommandEncoder();
  const pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, gpu.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: (buffer as unknown as { handle: GPUBuffer }).handle } }],
  }));
  pass.dispatchWorkgroups(1);
  pass.end();
  gpu.queue.submit([encoder.finish()]);
  return buffer;
}

/**
 * Three dots, no two on one axis and none at the center, so a wrong stride or a low half read
 * from the wrong place moves a dot off its pixel instead of passing by luck.
 */
const DOTS = [[-16, -8], [16, -8], [4, 16]];
const RED = [255, 0, 0, 255];

interface Drawn { dots: number[][]; center: number[]; error: string }
const CORRECT: Drawn = { dots: [RED, RED, RED], center: [0, 0, 0, 255], error: '' };

/** Draw `DOTS` from `attributes`; report the pixel at each dot and at the empty center. */
async function draw(attributes: Record<string, unknown>): Promise<Drawn> {
  let error = '';
  const note = (e: unknown) => { error ||= e instanceof Error ? e.message : String(e); };
  const onGpuError = (e: Event) => note((e as GPUUncapturedErrorEvent).error.message);
  gpu.addEventListener('uncapturederror', onGpuError);
  const deck = await new Promise<Deck<OrthographicView>>((resolve) => {
    const d: Deck<OrthographicView> = new Deck<OrthographicView>({
      device, canvas, width: SIZE, height: SIZE,
      views: new OrthographicView({ id: 'o', flipY: true }),
      initialViewState: { target: [0, 0, 0], zoom: 0 },
      onError: note,
      onLoad: () => resolve(d),
      layers: [],
    });
  });
  deck.setProps({
    layers: [new ScatterplotLayer({
      id: 'probe',
      data: { length: DOTS.length, attributes },
      radiusUnits: 'pixels', getRadius: 5, antialiasing: false,
      ...('getFillColor' in attributes ? {} : { getFillColor: RED }),
    } as ConstructorParameters<typeof ScatterplotLayer>[0])],
  });
  const probe = document.createElement('canvas');
  probe.width = probe.height = SIZE;
  const ctx = probe.getContext('2d', { willReadFrequently: true })!;
  const at = (x: number, y: number) => [...ctx.getImageData(SIZE / 2 + x, SIZE / 2 + y, 1, 1).data];
  let out: Omit<Drawn, 'error'> = { dots: [], center: [] };
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    try { deck.redraw('probe'); } catch (e) { note(e); }
    // Same task as the draw: a WebGPU canvas is empty once its frame has been presented.
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.drawImage(canvas, 0, 0, SIZE, SIZE);
    out = { dots: DOTS.map(([x, y]) => at(x, y)), center: at(0, 0) };
  }
  await gpu.queue.onSubmittedWorkDone();
  await new Promise((r) => setTimeout(r, 0));
  deck.finalize();
  gpu.removeEventListener('uncapturederror', onGpuError);
  return { ...out, error: error.split('\n')[0] };
}

/** `[x, y, 0]` per dot, then `pad` zero words. */
const positions = (pad: number) => computed(DOTS.length * (3 + pad), DOTS
  .map(([x, y], i) => `out[${i * (3 + pad)}] = ${x}.0; out[${i * (3 + pad) + 1}] = ${y}.0;`).join(' '));
const floats = (width: number) => computed(DOTS.length * width, DOTS
  .map((_, i) => `out[${i * width}] = 1.0;${width > 3 ? ` out[${i * width + 3}] = 1.0;` : ''}`).join(' '));
const rgba8 = () => computed(DOTS.length, DOTS
  .map((_, i) => `out[${i}] = bitcast<f32>(0xff0000ffu);`).join(' '));

const hiloPosition = () => ({ buffer: positions(3), size: 3 });

describe('compute-written buffers in deck on WebGPU', () => {
  it('draws the layouts the pane uses: hilo position, RGBA8 color', async () => {
    const attributes = { getPosition: hiloPosition(), getFillColor: { buffer: rgba8(), size: 4, type: 'unorm8' } };
    expect(await draw(attributes)).toEqual(CORRECT);
  });

  // Each error is what deck 9.4 and 10.0.0 both give. When one of these fails because deck now
  // draws the layout, drop the matching workaround in `webgpu-pane.ts` and update FINDINGS §5a.
  const rejected: [name: string, error: RegExp, attributes: () => Record<string, unknown>][] = [
    ['float32x3 position', /requires a larger buffer .* with stride 24/,
      () => ({ getPosition: { buffer: positions(0), size: 3, type: 'float32' } })],
    ['float32x4 color', /Float32x4\) must be <= the vertex buffer stride \(4\)/,
      () => ({ getPosition: hiloPosition(), getFillColor: { buffer: floats(4), size: 4, type: 'float32' } })],
    ['float32x3 color', /arrayStride \(3\) is not a multiple of 4/,
      () => ({ getPosition: hiloPosition(), getFillColor: { buffer: floats(3), size: 3, type: 'float32' } })],
    ['8-bit color, 3 components at stride 4', /unorm8x3/,
      () => ({ getPosition: hiloPosition(), getFillColor: { buffer: rgba8(), size: 3, stride: 4, type: 'unorm8' } })],
  ];
  for (const [name, error, attributes] of rejected) {
    it(`still rejects: ${name}`, async () => {
      const r = await draw(attributes());
      expect(r.error).toMatch(error);
      expect(r.dots).not.toContainEqual(RED);
    });
  }
});
