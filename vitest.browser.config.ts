import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

/**
 * Browser suite: real WebGPU and real DuckDB-Wasm in Chromium.
 *
 * This exists because the Node suite can only check the SQL and WGSL backends *structurally*
 * — it can prove they compile, not that they compute the right numbers. Only the JS backend is
 * executable in Node. Running in a browser makes all three executable, which is what turns
 * "three backends agree" from a claim into a measurement.
 *
 * Chromium needs `--enable-unsafe-swiftshader` so WebGPU works on a machine with no usable GPU
 * (CI, containers). On a real GPU it will use it. DuckDB-Wasm needs the cross-origin isolation
 * headers for its threaded bundle; we select mvp/eh at runtime so they are belt-and-braces.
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

export default defineConfig({
  resolve: { alias: plannerAliases },
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  optimizeDeps: {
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
  test: {
    include: ['tests/browser/**/*.browser.test.ts'],
    // Real GPU work and a wasm database are both slow to start.
    testTimeout: 120_000,
    hookTimeout: 120_000,
    browser: {
      enabled: true,
      name: 'chromium',
      provider: 'playwright',
      headless: true,
      providerOptions: {
        launch: {
          /**
           * `channel: 'chromium'` selects the full Chrome-for-Testing build in new-headless
           * mode. Playwright's default headless binary is `chrome-headless-shell`, which ships
           * without WebGPU — `navigator.gpu` exists but `requestAdapter()` returns null, so
           * every GPU test skips while looking like it ran.
           */
          channel: 'chromium',
          args: [
            // Software rasterization, so the suite works on a machine or CI box with no
            // usable GPU. A real GPU is used when one is available.
            '--enable-unsafe-swiftshader',
            // Chromium on Linux ships WebGPU behind a flag and only over Vulkan. The CI
            // runners have no GPU, so Vulkan is SwiftShader's. Not applied elsewhere: macOS
            // has WebGPU on Metal by default.
            ...(process.platform === 'linux'
              ? [
                  '--enable-unsafe-webgpu',
                  '--enable-features=Vulkan',
                  '--use-vulkan=swiftshader',
                  '--use-webgpu-adapter=swiftshader',
                  // Without this, compute-only tests pass and the first frame presented to a
                  // canvas loses the device ("Device was destroyed"), failing every test
                  // after it with "A valid external Instance reference no longer exists".
                  // The compositor's GL has to be SwiftShader too for the canvas to share
                  // images with Dawn. `--use-angle=vulkan` and `--disable-vulkan-surface`
                  // were tried and do not help.
                  '--use-angle=swiftshader',
                ]
              : []),
          ],
        },
      },
    },
  },
});
