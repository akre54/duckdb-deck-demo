/**
 * The decisive experiment for the original question: can deck.gl render attributes that a
 * compute kernel wrote, without a GPU readback and without forking deck?
 *
 * The answer from the type definitions alone is yes, and it is available on the *installed*
 * version rather than some future one:
 *
 *   @deck.gl/core 10  BinaryAttribute = { value?: TypedArray; buffer?: Buffer }
 *                      Deck props: device?: Device
 *   @luma.gl/core 10  Device.createComputePipeline(), Device.beginComputePass()
 *   @luma.gl/core/webgpu  webgpuAdapter.attach(), WebGPUDevice      (a deck 10 dependency)
 *
 * "The API exists" and "I ran it" are different claims, though, and the whole point of this
 * prototype is to make the second kind. So this module actually does it: it attaches luma to
 * our WebGPU device, allocates luma Buffers, runs the planner's generated WGSL through
 * luma's compute pipeline, and hands the resulting buffers to a ScatterplotLayer.
 *
 * Whatever happens is reported through `status()` rather than thrown away. deck draws later,
 * outside the call that ran the kernel, so a compute success with a render failure is a
 * genuinely useful result and is recorded as such.
 */

import { Deck, OrbitView } from '@deck.gl/core';
import { ScatterplotLayer } from '@deck.gl/layers';
import { Buffer as LumaBuffer, type Device, type ComputePipeline } from '@luma.gl/core';
import { webgpuAdapter } from '@luma.gl/core/webgpu';

import {
  WORKGROUP, materialize, buildRampLut, rowBytes, splitHiLo, withDerived, type PhysicalPlan, type ColumnUpload,
} from '@noodles.gl/planner';
import type { OrbitCamera } from '../webgpu/camera.js';

export interface DeckWebgpuStatus {
  /** Whether a luma WebGPU device was obtained. */
  device: 'pending' | 'ok' | 'failed';
  /** Whether the planner's WGSL compiled and dispatched through luma. */
  compute: 'pending' | 'ok' | 'skipped' | 'failed';
  /** Whether deck rendered a layer bound to those buffers. */
  render: 'pending' | 'ok' | 'failed';
  /** Buffers handed to deck without a readback. */
  sharedBuffers: string[];
  computeMs: number;
  detail: string;
}

export class DeckWebgpuPane {
  private device?: Device;
  private deck?: Deck<OrbitView>;
  private pipeline?: ComputePipeline;
  private pipelineKey = '';
  private buffers = new Map<string, LumaBuffer>();

  readonly status: DeckWebgpuStatus = {
    device: 'pending',
    compute: 'pending',
    render: 'pending',
    sharedBuffers: [],
    computeMs: 0,
    detail: '',
  };

  /** First uncaptured error from deck's drawing, which happens after `update` returns. */
  private firstRenderError?: string;

  /** `gpuDevice` is the application's device, the one the plan's limits came from. */
  constructor(private readonly canvas: HTMLCanvasElement, private readonly gpuDevice: GPUDevice) {}

  /**
   * Attach luma to the application's `GPUDevice` and create a Deck on it. Idempotent.
   *
   * One device for everything: deck's limits and features are the ones the planner read, and a
   * buffer our runtime owns could be bound here without a copy. Before luma 10 `attach()` threw,
   * so this pane had to create a second device and match its limits by hand (FINDINGS §5a).
   *
   * luma keeps one wrapper per device, and only the first attach creates the canvas context
   * deck draws to. If something else attached first (`lumaCompactor`, say), the wrapper has no
   * canvas and deck would fail later with an assertion, so that is checked here.
   */
  async init(): Promise<void> {
    if (this.device) return;
    try {
      const attached = await webgpuAdapter.attach(this.gpuDevice, {
        featureLevel: 'core',
        createCanvasContext: { canvas: this.canvas },
      });
      if (attached.canvasContext?.canvas !== this.canvas) {
        throw new Error('luma was already attached to this GPUDevice without this canvas; create the deck pane first');
      }
      this.device = attached;
      // deck draws on later frames, outside any error scope this module could open, so a
      // render failure has to be caught here or it will be silently reported as success.
      this.gpuDevice.addEventListener('uncapturederror', (e) => {
        const msg = (e as GPUUncapturedErrorEvent).error.message;
        if (!this.firstRenderError) this.firstRenderError = msg;
      });
      this.status.device = 'ok';
      this.status.detail = `luma ${this.device.type} device`
        + ` (${this.gpuDevice.limits.maxStorageBuffersPerShaderStage} storage buffers/stage)`;
    } catch (err) {
      this.status.device = 'failed';
      this.status.detail = `luma WebGPU device unavailable: ${message(err)}`;
      return;
    }

    try {
      this.deck = new Deck<OrbitView>({
        // Share the device rather than letting deck create its own: the buffers the
        // kernel writes have to belong to the same device deck renders with.
        device: this.device,
        canvas: this.canvas,
        views: new OrbitView({ id: 'orbit', orbitAxis: 'Y', fovy: 50, near: 0.01, far: 100 }),
        initialViewState: { target: [0, 0, 0], zoom: 8, rotationX: 30, rotationOrbit: 0 },
        controller: false,
        layers: [],
      });
    } catch (err) {
      this.status.render = 'failed';
      this.status.detail = `deck construction failed: ${message(err)}`;
    }
  }

  /**
   * Upload the source columns, run the plan's kernel on the luma device, and bind the
   * resulting buffers to a layer. No `readPixels`, no `readBuffer`, no CPU round trip.
   */
  async update(
    plan: PhysicalPlan,
    sources: Map<string, ColumnUpload>,
    params: Record<string, number>,
    rows: number,
  ): Promise<void> {
    await this.init();
    const device = this.device;
    if (!device || rows === 0) return;

    if (plan.render.mode !== 'points') {
      this.status.compute = 'skipped';
      this.status.detail = 'heatmap mode has no deck.gl layer equivalent here';
      this.deck?.setProps({ layers: [] });
      return;
    }

    try {
      // --- source columns -> luma buffers ----------------------------------
      for (const decl of plan.attributes) {
        if (decl.provenance !== 'arrow') continue;
        const upload = sources.get(decl.name);
        if (!upload) continue;
        const data = decl.format === 'hilo'
          ? upload.hiLo ?? splitHiLo(materialize(upload), decl.width, rows)
          : materialize(upload);
        this.ensureBuffer(device, decl.name, rows * rowBytes(decl), data);
      }

      // --- destinations for what the kernel writes --------------------------
      const kernel = plan.kernels[0];
      if (!kernel) {
        this.status.compute = 'skipped';
        this.status.detail = 'plan has no GPU stage; nothing to run through luma compute';
      } else {
        for (const name of kernel.writes) {
          const decl = plan.attributes.find((a) => a.name === name);
          if (!decl) continue;
          this.ensureBuffer(device, name, rows * rowBytes(decl));
        }

        // Verify, do not assume. luma reports WebGPU validation failures by logging them,
        // so a try/catch around the dispatch stays silent while the pipeline is invalid and
        // nothing is computed. An error scope on the underlying device gives a real answer.
        this.gpuDevice.pushErrorScope('validation');
        const started = performance.now();
        this.dispatch(device, plan, kernel, params, rows);
        await device.submit?.();
        await this.gpuDevice.queue.onSubmittedWorkDone();
        this.status.computeMs = performance.now() - started;
        const computeError = await this.gpuDevice.popErrorScope();
        if (computeError) {
          this.status.compute = 'failed';
          this.status.detail = `compute validation failed: ${computeError.message}`;
          this.deck?.setProps({ layers: [] });
          return;
        }
        this.status.compute = 'ok';
      }

      // --- bind the app-owned buffers to a deck layer ------------------------
      const posName = plan.channels.position;
      const colName = plan.channels.color;
      const sizeName = plan.channels.size;
      const width = (n: string) => plan.attributes.find((a) => a.name === n)?.width ?? 1;
      const posDecl = plan.attributes.find((a) => a.name === posName);

      const position = this.buffers.get(posName);
      if (!position) throw new Error(`no buffer for position attribute '${posName}'`);
      const size = this.buffers.get(sizeName);

      // Colour binds only when the kernel packed it as RGBA8. deck.gl's WebGPU path (10.0.0)
      // derives a `unorm8x3` vertex format for a 3-component f32 colour, and `unorm8x3` is not
      // a valid GPUVertexFormat (WebGPU defines unorm8x2 and unorm8x4), so binding that makes
      // render pipeline creation throw. A packed u32 per row is exactly `unorm8x4`, the
      // layout deck's own `instanceFillColors` uses, so that one binds as-is.
      const colDecl = plan.attributes.find((a) => a.name === colName);
      const color = colDecl?.format === 'rgba8' ? this.buffers.get(colName) : undefined;
      this.status.sharedBuffers = [posName, color ? colName : '', size ? sizeName : ''].filter(Boolean);
      const colorUnbound = !color && this.buffers.has(colName);

      const layer = new ScatterplotLayer({
        id: 'deck-webgpu',
        data: {
          length: rows,
          attributes: {
            // The load-bearing lines: buffers this application allocated and a compute
            // shader filled, handed to deck with no readback.
            //
            // ScatterplotLayer declares `getPosition` as float64, which deck's WebGPU path
            // reads as `[hi.xyz, lo.xyz]` per row, a 24-byte stride. A `hilo` position is
            // that layout byte for byte (planner `packing.ts`; the deck-webgpu target asks
            // for it), so it binds with the layer's own type. An f32 position needs `type:
            // 'float32'`, and deck 10.0.0 still derives the 24-byte stride and rejects it as
            // half the size (FINDINGS §5a point 1).
            getPosition: posDecl?.format === 'hilo'
              ? { buffer: position, size: width(posName) }
              : { buffer: position, size: width(posName), type: 'float32' },
            ...(size ? { getRadius: { buffer: size, size: 1, type: 'float32' } } : {}),
            ...(color ? { getFillColor: { buffer: color, size: 4, type: 'unorm8' } } : {}),
          },
        },
        coordinateSystem: 'cartesian',
        radiusUnits: 'pixels',
        radiusMinPixels: 0.5,
        radiusMaxPixels: 64,
        getFillColor: color ? undefined : [140, 200, 242],
        getRadius: size ? undefined : 2,
        pickable: false,
      });

      this.firstRenderError = undefined;
      this.deck?.setProps({ layers: [layer] });
      this.deck?.redraw('verify');
      // Two presented frames: deck builds its pipeline on the first and draws on the
      // second, and the interesting failures happen at draw time.
      await nextFrames(2);
      await this.gpuDevice.queue.onSubmittedWorkDone();

      this.status.render = this.firstRenderError ? 'failed' : 'ok';
      this.status.detail = this.firstRenderError
        ? `compute succeeded and the buffers bound, but deck's WebGPU draw failed: ${this.firstRenderError}`
        : `kernel ran on luma's device; ${this.status.sharedBuffers.length} app-owned buffer(s) bound to a ScatterplotLayer with no readback${colorUnbound ? `. ${colName} was computed on the GPU but left unbound: it is not packed RGBA8, and deck derives an invalid unorm8x3 vertex format for 3-component colours.` : ''}`;
    } catch (err) {
      // Which half failed matters, so do not collapse them into one flag.
      if (this.status.compute === 'pending') this.status.compute = 'failed';
      else this.status.render = 'failed';
      this.status.detail = message(err);
      console.warn('[deck-webgpu]', err);
    }
  }

  syncCamera(camera: OrbitCamera, heightPx: number): void {
    const s = camera.state;
    const worldHeight = 2 * Math.max(s.distance, 1e-4) * Math.tan(s.fovY / 2);
    this.deck?.setProps({
      viewState: {
        target: [...s.target],
        zoom: Math.log2(Math.max(heightPx, 1) / worldHeight),
        rotationX: (s.pitch * 180) / Math.PI,
        rotationOrbit: (-s.yaw * 180) / Math.PI,
      },
    });
  }

  tick(): void {
    this.deck?.redraw('comparison-continuous');
  }

  destroy(): void {
    this.deck?.finalize();
    for (const b of this.buffers.values()) b.destroy();
    this.buffers.clear();
    this.pipeline?.destroy();
    this.device?.destroy();
    this.device = undefined;
  }

  // -------------------------------------------------------------------------

  private ensureBuffer(
    device: Device,
    name: string,
    byteLength: number,
    data?: Float32Array,
  ): LumaBuffer {
    const existing = this.buffers.get(name);
    if (existing && existing.byteLength >= byteLength) {
      if (data) existing.write(data.subarray(0, byteLength / 4));
      return existing;
    }
    existing?.destroy();
    const buffer = device.createBuffer({
      id: `shared:${name}`,
      byteLength,
      // Both, deliberately: the compute pass writes it and the render pipeline reads it as
      // a vertex attribute. That dual usage is what makes the handoff possible.
      usage: LumaBuffer.STORAGE | LumaBuffer.VERTEX | LumaBuffer.COPY_DST,
    });
    if (data) buffer.write(data.subarray(0, byteLength / 4));
    this.buffers.set(name, buffer);
    return buffer;
  }

  private dispatch(
    device: Device,
    plan: PhysicalPlan,
    kernel: NonNullable<PhysicalPlan['kernels'][number]>,
    params: Record<string, number>,
    rows: number,
  ): void {
    if (this.pipelineKey !== kernel.code) {
      this.pipeline?.destroy();
      const shader = device.createShader({ id: kernel.id, stage: 'compute', source: kernel.code });
      this.pipeline = device.createComputePipeline({ id: kernel.id, shader, entryPoint: 'main' });
      this.pipelineKey = kernel.code;
    }
    const pipeline = this.pipeline!;

    // Uniforms, matching the layout `buildKernel` generated.
    const bound = withDerived(plan, params);
    const paramData = new Float32Array(Math.max(4, kernel.params.length));
    kernel.params.forEach((p, i) => { paramData[i] = bound[p] ?? 0; });
    const paramBuffer = this.ensureUniform(device, 'params', paramData);
    const rowInfoBuffer = this.ensureUniform(device, 'rowInfo', new Uint32Array([rows, 0, 0, 0]));

    const bindings: Record<string, LumaBuffer> = {
      params: paramBuffer,
      rowInfo: rowInfoBuffer,
    };
    if (kernel.usesRamp && plan.ramp) {
      bindings.ramp_lut = this.ensureUniform(device, 'ramp_lut', buildRampLut(plan.ramp), true);
    }
    for (const name of [...kernel.reads, ...kernel.writes]) {
      const buffer = this.buffers.get(name);
      if (!buffer) throw new Error(`kernel binding '${name}' has no buffer`);
      bindings[`b_${name.replace(/[^A-Za-z0-9_]/g, '_')}`] = buffer;
    }
    pipeline.setBindings(bindings);

    const pass = device.beginComputePass({ id: 'deck-webgpu-kernel' });
    pass.setPipeline(pipeline);
    pass.dispatch(Math.ceil(rows / WORKGROUP));
    pass.end();
  }

  private ensureUniform(
    device: Device,
    name: string,
    data: Float32Array | Uint32Array,
    storage = false,
  ): LumaBuffer {
    const key = `__uniform_${name}`;
    const byteLength = Math.max(16, data.byteLength);
    let buffer = this.buffers.get(key);
    if (!buffer || buffer.byteLength < byteLength) {
      buffer?.destroy();
      buffer = device.createBuffer({
        id: key,
        byteLength,
        usage: (storage ? LumaBuffer.STORAGE : LumaBuffer.UNIFORM) | LumaBuffer.COPY_DST,
      });
      this.buffers.set(key, buffer);
    }
    buffer.write(data);
    return buffer;
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function nextFrames(n: number): Promise<void> {
  return new Promise((resolve) => {
    let left = n;
    const step = () => (--left <= 0 ? resolve() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
}
