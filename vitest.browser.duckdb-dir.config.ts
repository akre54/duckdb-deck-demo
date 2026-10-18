// The browser suite against another DuckDB-Wasm install, for comparing versions:
//   npm i --prefix /tmp/duckdb-next @duckdb/duckdb-wasm@next
//   DUCKDB_WASM_DIR=/tmp/duckdb-next npx vitest run --config vitest.browser.duckdb-dir.config.ts <file>
import { mergeConfig } from 'vitest/config';
import base from './vitest.browser.config.ts';

const dir = process.env.DUCKDB_WASM_DIR!;
export default mergeConfig(base, {
  resolve: { alias: [{ find: /^@duckdb\/duckdb-wasm/, replacement: `${dir}/node_modules/@duckdb/duckdb-wasm` }] },
  server: { fs: { allow: ['.', dir] } },
});
