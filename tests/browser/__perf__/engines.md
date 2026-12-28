| rows | sel | engine | drawn | build ms | update ms | frame ms | filter ms | note |
|---:|---:|---|---:|---:|---:|---:|---:|---|
| 100,000 | 0.9 | sql | 89,980 | 27.5 | 13.0 | 0.78 | — | filter in sql, route=requery |
| 100,000 | 0.9 | gpu-mask | 100,000 | 5.10 | 1.00 | 0.29 | — | filter in gpu, route=uniform, mask |
| 100,000 | 0.9 | cost | 100,000 | 4.88 | 0.72 | 0.25 | — | filter in gpu, route=uniform, mask |
| 100,000 | 0.9 | cost+luma | 100,000 | 5.67 | 0.77 | 0.25 | — | filter in gpu, route=uniform, mask |
| 100,000 | 0.9 | luma | 89,980 | 14.9 | 1.28 | 0.27 | 0.83 | 1 batch |
| 100,000 | 0.9 | luma-batched | — | 10.5 | — | — | 0.63 | 49 batches |
| 100,000 | 0.9 | js | 89,980 | 5.75 | 2.92 | 0.40 | 1.38 |  |
| 100,000 | 0.5 | sql | 50,254 | 6.50 | 7.78 | 0.24 | — | filter in sql, route=requery |
| 100,000 | 0.5 | gpu-mask | 100,000 | 4.07 | 1.26 | 0.51 | — | filter in gpu, route=uniform, mask |
| 100,000 | 0.5 | cost | 100,000 | 4.25 | 1.11 | 0.42 | — | filter in gpu, route=uniform, mask |
| 100,000 | 0.5 | cost+luma | 50,254 | 5.30 | 1.00 | 0.18 | — | filter in gpu, route=compact, compacted |
| 100,000 | 0.5 | luma | 50,254 | 5.13 | 0.97 | 0.17 | 0.67 | 1 batch |
| 100,000 | 0.5 | luma-batched | — | 5.85 | — | — | 0.58 | 49 batches |
| 100,000 | 0.5 | js | 50,254 | 3.64 | 2.60 | 0.18 | 1.58 |  |
| 100,000 | 0.05 | sql | 5,027 | 5.19 | 4.31 | 0.08 | — | filter in sql, route=requery |
| 100,000 | 0.05 | gpu-mask | 100,000 | 4.19 | 0.92 | 0.37 | — | filter in gpu, route=uniform, mask |
| 100,000 | 0.05 | cost | 100,000 | 3.80 | 0.86 | 0.29 | — | filter in gpu, route=uniform, mask |
| 100,000 | 0.05 | cost+luma | 5,027 | 5.45 | 0.88 | 0.08 | — | filter in gpu, route=compact, compacted |
| 100,000 | 0.05 | luma | 5,027 | 4.37 | 0.78 | 0.09 | 0.60 | 1 batch |
| 100,000 | 0.05 | luma-batched | — | 6.05 | — | — | 0.55 | 49 batches |
| 100,000 | 0.05 | js | 5,027 | 2.11 | 0.83 | 0.08 | 0.28 |  |
| 1,000,000 | 0.9 | sql | 899,979 | 65.3 | 66.1 | 1.97 | — | filter in sql, route=requery |
| 1,000,000 | 0.9 | gpu-mask | 1,000,000 | 25.7 | 2.78 | 1.42 | — | filter in gpu, route=uniform, mask |
| 1,000,000 | 0.9 | cost | 1,000,000 | 26.8 | 2.66 | 1.43 | — | filter in gpu, route=uniform, mask |
| 1,000,000 | 0.9 | cost+luma | 899,979 | 27.2 | 3.01 | 1.46 | — | filter in gpu, route=compact, compacted |
| 1,000,000 | 0.9 | luma | 899,979 | 19.6 | 2.80 | 1.45 | 0.95 | 1 batch |
| 1,000,000 | 0.9 | luma-batched | — | 28.2 | — | — | 1.04 | 489 batches |
| 1,000,000 | 0.9 | js | 899,979 | 22.6 | 17.1 | 1.70 | 7.87 |  |
| 1,000,000 | 0.5 | sql | 500,527 | 267.2 | 60.6 | 1.03 | — | filter in sql, route=requery |
| 1,000,000 | 0.5 | gpu-mask | 1,000,000 | 28.1 | 2.74 | 1.51 | — | filter in gpu, route=uniform, mask |
| 1,000,000 | 0.5 | cost | 1,000,000 | 26.1 | 2.51 | 1.76 | — | filter in gpu, route=uniform, mask |
| 1,000,000 | 0.5 | cost+luma | 500,527 | 32.7 | 2.39 | 0.88 | — | filter in gpu, route=compact, compacted |
| 1,000,000 | 0.5 | luma | 500,527 | 25.4 | 2.31 | 0.94 | 1.28 | 1 batch |
| 1,000,000 | 0.5 | luma-batched | — | 28.8 | — | — | 0.98 | 489 batches |
| 1,000,000 | 0.5 | js | 500,527 | 19.4 | 17.2 | 1.00 | 12.1 |  |
| 1,000,000 | 0.05 | sql | 50,026 | 25.1 | 24.8 | 0.14 | — | filter in sql, route=requery |
| 1,000,000 | 0.05 | gpu-mask | 1,000,000 | 28.3 | 3.05 | 1.60 | — | filter in gpu, route=uniform, mask |
| 1,000,000 | 0.05 | cost | 50,026 | 15.6 | 16.2 | 0.11 | — | filter in sql, route=requery |
| 1,000,000 | 0.05 | cost+luma | 50,026 | 25.3 | 1.14 | 0.11 | — | filter in gpu, route=compact, compacted |
| 1,000,000 | 0.05 | luma | 50,026 | 17.0 | 1.01 | 0.12 | 0.93 | 1 batch |
| 1,000,000 | 0.05 | luma-batched | — | 23.5 | — | — | 0.82 | 489 batches |
| 1,000,000 | 0.05 | js | 50,026 | 7.78 | 3.85 | 0.34 | 2.59 |  |
| 4,000,000 | 0.9 | sql | 3,600,904 | 227.3 | 231.2 | 5.54 | — | filter in sql, route=requery |
| 4,000,000 | 0.9 | gpu-mask | 4,000,000 | 99.7 | 8.50 | 5.67 | — | filter in gpu, route=uniform, mask |
| 4,000,000 | 0.9 | cost | 4,000,000 | 107.6 | 8.18 | 5.95 | — | filter in gpu, route=uniform, mask |
| 4,000,000 | 0.9 | cost+luma | 3,600,904 | 108.1 | 9.57 | 6.88 | — | filter in gpu, route=compact, compacted |
| 4,000,000 | 0.9 | luma | 3,600,904 | 53.4 | 11.6 | 11.4 | 2.36 | 1 batch |
| 4,000,000 | 0.9 | luma-batched | — | 110.3 | — | — | 3.84 | 1954 batches |
| 4,000,000 | 0.9 | js | 3,600,904 | 86.9 | 48.4 | 7.37 | 30.4 |  |
| 4,000,000 | 0.5 | sql | 2,002,004 | 166.3 | 181.1 | 3.04 | — | filter in sql, route=requery |
| 4,000,000 | 0.5 | gpu-mask | 4,000,000 | 88.7 | 7.29 | 5.71 | — | filter in gpu, route=uniform, mask |
| 4,000,000 | 0.5 | cost | 4,000,000 | 94.1 | 7.62 | 6.14 | — | filter in gpu, route=uniform, mask |
| 4,000,000 | 0.5 | cost+luma | 2,002,004 | 106.4 | 6.35 | 3.78 | — | filter in gpu, route=compact, compacted |
| 4,000,000 | 0.5 | luma | 2,002,004 | 34.2 | 6.47 | 4.12 | 2.32 | 1 batch |
| 4,000,000 | 0.5 | luma-batched | — | 74.5 | — | — | 3.40 | 1954 batches |
| 4,000,000 | 0.5 | js | 2,002,004 | 94.1 | 59.6 | 3.37 | 47.9 |  |
| 4,000,000 | 0.05 | sql | 200,312 | 64.7 | 66.3 | 0.67 | — | filter in sql, route=requery |
| 4,000,000 | 0.05 | gpu-mask | 4,000,000 | 89.3 | 7.02 | 5.62 | — | filter in gpu, route=uniform, mask |
| 4,000,000 | 0.05 | cost | 200,312 | 59.3 | 56.7 | 0.34 | — | filter in sql, route=requery |
| 4,000,000 | 0.05 | cost+luma | 200,312 | 88.7 | 3.03 | 0.51 | — | filter in gpu, route=compact, compacted |
| 4,000,000 | 0.05 | luma | 200,312 | 30.1 | 3.35 | 0.60 | 2.57 | 1 batch |
| 4,000,000 | 0.05 | luma-batched | — | 68.2 | — | — | 3.54 | 1954 batches |
| 4,000,000 | 0.05 | js | 200,312 | 38.4 | 13.5 | 0.55 | 10.3 |  |
