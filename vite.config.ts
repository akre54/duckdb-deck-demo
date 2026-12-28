import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

/**
 * Dev/build config for the demo app only. The library in `src/` is built with plain `tsc`
 * — nothing left in it uses a bundler-specific import, which is the point of moving the
 * DuckDB wasm `?url` wiring out to the demo.
 */

/**
 * The planner is a workspace package, but during development it resolves to source rather
 * than to `packages/planner/dist`. Without this every edit to the planner would need a build
 * before the demo or a test could see it. The published resolution is exercised by
 * `tests/boundaries.test.ts`, which reads the built output instead of the source.
 */
const plannerAliases = [
  { find: '@noodles.gl/planner/fixtures', replacement: resolve('packages/planner/src/fixtures.ts') },
  { find: '@noodles.gl/planner', replacement: resolve('packages/planner/src/index.ts') },
  // Same reason for the graph viewer package.
  { find: '@noodles.gl/graph-view/react', replacement: resolve('packages/graph-view/src/react/index.ts') },
  { find: '@noodles.gl/graph-view/layouts', replacement: resolve('packages/graph-view/src/layouts/index.ts') },
  { find: '@noodles.gl/graph-view', replacement: resolve('packages/graph-view/src/index.ts') },
];

/**
 * The demo is served from a sub-path on GitHub Pages (`/duckdb-deck-demo/`), so asset URLs —
 * including the DuckDB wasm and worker `?url` imports — need a base. Local dev and the default
 * build keep `/`; the Pages workflow sets `VITE_BASE`.
 */
const base = process.env.VITE_BASE ?? '/';

export default defineConfig({
  root: 'demo',
  base,
  // React only for the node editor and the graph viewer; the inspector stays framework-free.
  plugins: [react()],
  resolve: { alias: plannerAliases },
  server: {
    // duckdb-wasm's threaded bundle wants SharedArrayBuffer. We select the mvp/eh bundle
    // at runtime so these aren't strictly required, but setting them keeps that door open.
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  optimizeDeps: {
    // duckdb-wasm ships its own workers + wasm; pre-bundling mangles the worker URLs.
    // luma 10.0.7's gpu-dataframe modules import each other in a cycle that only evaluates when
    // `gpu-data-frame` is entered first. Pre-bundled next to deck, which enters it through
    // `graph/arrow`, a class extends one that is still undefined and the import throws.
    // Served as native modules the order is right.
    exclude: ['@duckdb/duckdb-wasm', '@luma.gl/graph'],
    // One copy of luma's core for everything: `graph` is served as native modules and imports
    // core by these paths. Found at runtime they would be bundled a second time, and luma's
    // `instanceof` checks fail across two copies ("PipelineFactory(webgpu-device)").
    include: ['@luma.gl/core', '@luma.gl/core/api', '@luma.gl/core/webgpu', '@luma.gl/core/_internal/texture-utils'],
  },
  worker: { format: 'es' },
  build: {
    outDir: '../dist-demo',
    emptyOutDir: true,
    // Three pages: the planner inspector, the node editor, and the GPU command graph viewer.
    rollupOptions: {
      input: {
        inspector: resolve('demo/index.html'),
        editor: resolve('demo/editor/index.html'),
        graph: resolve('demo/graph/index.html'),
      },
    },
  },
});
