| rows | bins | sel | engine | build ms | update ms | max mean rel err | note |
|---:|---:|---:|---|---:|---:|---:|---|
| 100,000 | 16 | 0.5 | duckdb | 26.3 | 4.13 | 0.0e+0 |  |
| 100,000 | 16 | 0.5 | luma | 42.9 | 2.31 | 1.4e-7 | means repeat bit-for-bit |
| 100,000 | 16 | 0.5 | luma+readback | 42.9 | 2.05 | 1.4e-7 | means repeat bit-for-bit |
| 100,000 | 16 | 0.5 | luma count-only | 3.63 | 0.89 | — |  |
| 100,000 | 16 | 0.5 | luma (subgroups) | 17.6 | 1.68 | 1.4e-7 | means repeat bit-for-bit |
| 100,000 | 16 | 0.5 | luma+readback (subgroups) | 17.6 | 1.75 | 1.4e-7 | means repeat bit-for-bit |
| 100,000 | 16 | 0.5 | luma count-only (subgroups) | 3.35 | 0.84 | — |  |
| 100,000 | 16 | 0.5 | js | 1.14 | 0.94 | 0.0e+0 | f64 reference |
| 100,000 | 16 | 0.05 | duckdb | 3.55 | 2.29 | 0.0e+0 |  |
| 100,000 | 16 | 0.05 | luma | 4.49 | 1.63 | 1.3e-7 | means repeat bit-for-bit |
| 100,000 | 16 | 0.05 | luma+readback | 4.49 | 1.63 | 1.3e-7 | means repeat bit-for-bit |
| 100,000 | 16 | 0.05 | luma count-only | 3.50 | 0.90 | — |  |
| 100,000 | 16 | 0.05 | luma (subgroups) | 4.29 | 1.57 | 1.3e-7 | means repeat bit-for-bit |
| 100,000 | 16 | 0.05 | luma+readback (subgroups) | 4.29 | 1.59 | 1.3e-7 | means repeat bit-for-bit |
| 100,000 | 16 | 0.05 | luma count-only (subgroups) | 2.67 | 0.81 | — |  |
| 100,000 | 16 | 0.05 | js | 0.22 | 0.20 | 0.0e+0 | f64 reference |
| 100,000 | 1024 | 0.5 | duckdb | 5.87 | 3.50 | 0.0e+0 |  |
| 100,000 | 1024 | 0.5 | luma | 12.9 | 1.91 | 1.9e-7 | means repeat bit-for-bit |
| 100,000 | 1024 | 0.5 | luma+readback | 12.9 | 1.84 | 1.9e-7 | means repeat bit-for-bit |
| 100,000 | 1024 | 0.5 | luma count-only | 3.03 | 0.90 | — |  |
| 100,000 | 1024 | 0.5 | luma (subgroups) | 9.65 | 1.73 | 1.9e-7 | means repeat bit-for-bit |
| 100,000 | 1024 | 0.5 | luma+readback (subgroups) | 9.65 | 1.61 | 1.9e-7 | means repeat bit-for-bit |
| 100,000 | 1024 | 0.5 | luma count-only (subgroups) | 2.72 | 0.83 | — |  |
| 100,000 | 1024 | 0.5 | js | 1.14 | 0.97 | 0.0e+0 | f64 reference |
| 100,000 | 1024 | 0.05 | duckdb | 4.58 | 2.42 | 0.0e+0 |  |
| 100,000 | 1024 | 0.05 | luma | 4.54 | 1.68 | 1.6e-7 | means repeat bit-for-bit |
| 100,000 | 1024 | 0.05 | luma+readback | 4.54 | 1.80 | 1.6e-7 | means repeat bit-for-bit |
| 100,000 | 1024 | 0.05 | luma count-only | 2.20 | 0.59 | — |  |
| 100,000 | 1024 | 0.05 | luma (subgroups) | 3.24 | 0.99 | 1.6e-7 | means repeat bit-for-bit |
| 100,000 | 1024 | 0.05 | luma+readback (subgroups) | 3.24 | 1.07 | 1.6e-7 | means repeat bit-for-bit |
| 100,000 | 1024 | 0.05 | luma count-only (subgroups) | 2.16 | 0.69 | — |  |
| 100,000 | 1024 | 0.05 | js | 0.22 | 0.20 | 0.0e+0 | f64 reference |
| 1,000,000 | 16 | 0.5 | duckdb | 20.2 | 19.7 | 0.0e+0 |  |
| 1,000,000 | 16 | 0.5 | luma | 21.5 | 4.27 | 1.3e-7 | means repeat bit-for-bit |
| 1,000,000 | 16 | 0.5 | luma+readback | 21.5 | 3.88 | 1.3e-7 | means repeat bit-for-bit |
| 1,000,000 | 16 | 0.5 | luma count-only | 4.73 | 2.09 | — |  |
| 1,000,000 | 16 | 0.5 | luma (subgroups) | 20.0 | 2.16 | 1.3e-7 | means repeat bit-for-bit |
| 1,000,000 | 16 | 0.5 | luma+readback (subgroups) | 20.0 | 2.10 | 1.3e-7 | means repeat bit-for-bit |
| 1,000,000 | 16 | 0.5 | luma count-only (subgroups) | 3.93 | 1.30 | — |  |
| 1,000,000 | 16 | 0.5 | js | 11.5 | 11.4 | 0.0e+0 | f64 reference |
| 1,000,000 | 16 | 0.05 | duckdb | 9.01 | 8.32 | 0.0e+0 |  |
| 1,000,000 | 16 | 0.05 | luma | 7.10 | 4.05 | 1.1e-7 | means repeat bit-for-bit |
| 1,000,000 | 16 | 0.05 | luma+readback | 7.10 | 4.27 | 1.1e-7 | means repeat bit-for-bit |
| 1,000,000 | 16 | 0.05 | luma count-only | 4.37 | 1.51 | — |  |
| 1,000,000 | 16 | 0.05 | luma (subgroups) | 5.78 | 2.22 | 1.1e-7 | means repeat bit-for-bit |
| 1,000,000 | 16 | 0.05 | luma+readback (subgroups) | 5.78 | 2.32 | 1.1e-7 | means repeat bit-for-bit |
| 1,000,000 | 16 | 0.05 | luma count-only (subgroups) | 3.98 | 1.22 | — |  |
| 1,000,000 | 16 | 0.05 | js | 2.14 | 2.11 | 0.0e+0 | f64 reference |
| 1,000,000 | 1024 | 0.5 | duckdb | 24.9 | 18.9 | 0.0e+0 |  |
| 1,000,000 | 1024 | 0.5 | luma | 12.7 | 4.29 | 1.9e-7 | means repeat bit-for-bit |
| 1,000,000 | 1024 | 0.5 | luma+readback | 12.7 | 4.13 | 1.9e-7 | means repeat bit-for-bit |
| 1,000,000 | 1024 | 0.5 | luma count-only | 5.50 | 2.18 | — |  |
| 1,000,000 | 1024 | 0.5 | luma (subgroups) | 11.8 | 2.03 | 1.9e-7 | means repeat bit-for-bit |
| 1,000,000 | 1024 | 0.5 | luma+readback (subgroups) | 11.8 | 2.06 | 1.9e-7 | means repeat bit-for-bit |
| 1,000,000 | 1024 | 0.5 | luma count-only (subgroups) | 4.24 | 1.24 | — |  |
| 1,000,000 | 1024 | 0.5 | js | 11.4 | 11.4 | 0.0e+0 | f64 reference |
| 1,000,000 | 1024 | 0.05 | duckdb | 9.79 | 8.25 | 0.0e+0 |  |
| 1,000,000 | 1024 | 0.05 | luma | 7.47 | 2.24 | 1.7e-7 | means repeat bit-for-bit |
| 1,000,000 | 1024 | 0.05 | luma+readback | 7.47 | 1.94 | 1.7e-7 | means repeat bit-for-bit |
| 1,000,000 | 1024 | 0.05 | luma count-only | 4.06 | 1.26 | — |  |
| 1,000,000 | 1024 | 0.05 | luma (subgroups) | 5.46 | 2.13 | 1.7e-7 | means repeat bit-for-bit |
| 1,000,000 | 1024 | 0.05 | luma+readback (subgroups) | 5.46 | 2.24 | 1.7e-7 | means repeat bit-for-bit |
| 1,000,000 | 1024 | 0.05 | luma count-only (subgroups) | 3.85 | 1.31 | — |  |
| 1,000,000 | 1024 | 0.05 | js | 2.15 | 2.11 | 0.0e+0 | f64 reference |
| 4,000,000 | 16 | 0.5 | duckdb | 71.9 | 68.7 | 0.0e+0 |  |
| 4,000,000 | 16 | 0.5 | luma | 30.9 | 4.97 | 1.6e-7 | means repeat bit-for-bit |
| 4,000,000 | 16 | 0.5 | luma+readback | 30.9 | 4.58 | 1.6e-7 | means repeat bit-for-bit |
| 4,000,000 | 16 | 0.5 | luma count-only | 7.09 | 3.09 | — |  |
| 4,000,000 | 16 | 0.5 | luma (subgroups) | 25.4 | 4.99 | 1.6e-7 | means repeat bit-for-bit |
| 4,000,000 | 16 | 0.5 | luma+readback (subgroups) | 25.4 | 4.63 | 1.6e-7 | means repeat bit-for-bit |
| 4,000,000 | 16 | 0.5 | luma count-only (subgroups) | 6.80 | 2.99 | — |  |
| 4,000,000 | 16 | 0.5 | js | 45.8 | 45.9 | 0.0e+0 | f64 reference |
| 4,000,000 | 16 | 0.05 | duckdb | 29.4 | 28.1 | 0.0e+0 |  |
| 4,000,000 | 16 | 0.05 | luma | 16.8 | 4.86 | 1.8e-7 | means repeat bit-for-bit |
| 4,000,000 | 16 | 0.05 | luma+readback | 16.8 | 4.66 | 1.8e-7 | means repeat bit-for-bit |
| 4,000,000 | 16 | 0.05 | luma count-only | 6.90 | 2.54 | — |  |
| 4,000,000 | 16 | 0.05 | luma (subgroups) | 11.0 | 5.09 | 1.8e-7 | means repeat bit-for-bit |
| 4,000,000 | 16 | 0.05 | luma+readback (subgroups) | 11.0 | 4.54 | 1.8e-7 | means repeat bit-for-bit |
| 4,000,000 | 16 | 0.05 | luma count-only (subgroups) | 6.93 | 2.51 | — |  |
| 4,000,000 | 16 | 0.05 | js | 8.53 | 8.54 | 0.0e+0 | f64 reference |
| 4,000,000 | 1024 | 0.5 | duckdb | 73.4 | 71.7 | 0.0e+0 |  |
| 4,000,000 | 1024 | 0.5 | luma | 21.8 | 5.07 | 1.9e-7 | means repeat bit-for-bit |
| 4,000,000 | 1024 | 0.5 | luma+readback | 21.8 | 4.53 | 1.9e-7 | means repeat bit-for-bit |
| 4,000,000 | 1024 | 0.5 | luma count-only | 7.32 | 3.16 | — |  |
| 4,000,000 | 1024 | 0.5 | luma (subgroups) | 16.6 | 6.71 | 1.9e-7 | means repeat bit-for-bit |
| 4,000,000 | 1024 | 0.5 | luma+readback (subgroups) | 16.6 | 4.73 | 1.9e-7 | means repeat bit-for-bit |
| 4,000,000 | 1024 | 0.5 | luma count-only (subgroups) | 6.61 | 2.51 | — |  |
| 4,000,000 | 1024 | 0.5 | js | 45.7 | 45.6 | 0.0e+0 | f64 reference |
| 4,000,000 | 1024 | 0.05 | duckdb | 35.9 | 27.7 | 0.0e+0 |  |
| 4,000,000 | 1024 | 0.05 | luma | 16.3 | 4.79 | 1.7e-7 | means repeat bit-for-bit |
| 4,000,000 | 1024 | 0.05 | luma+readback | 16.3 | 4.47 | 1.7e-7 | means repeat bit-for-bit |
| 4,000,000 | 1024 | 0.05 | luma count-only | 6.63 | 2.38 | — |  |
| 4,000,000 | 1024 | 0.05 | luma (subgroups) | 9.83 | 4.40 | 1.7e-7 | means repeat bit-for-bit |
| 4,000,000 | 1024 | 0.05 | luma+readback (subgroups) | 9.83 | 4.24 | 1.7e-7 | means repeat bit-for-bit |
| 4,000,000 | 1024 | 0.05 | luma count-only (subgroups) | 6.56 | 2.27 | — |  |
| 4,000,000 | 1024 | 0.05 | js | 8.55 | 8.43 | 0.0e+0 | f64 reference |
