# Resource measurements (M3: measure before raising concurrency)

Host: this Mac (16 GB, 10 cores), the 16 GB machine available. `studio-lab` is a 4 GB VM and cannot host coding jobs.
Method: `var/measurements.csv`, sampled every 5 s for 15 minutes on 13 Nov 2026 while the service ran with `coding_concurrency = 1` and a real Studio task was active (clone at `main`, `pnpm install --prefer-offline`, then `pnpm typecheck` and `pnpm lint` through Turbo, plus Claude CLI sessions). Tree = the service process and all its descendants.

| Metric | Value |
|---|---|
| Service idle (API, supervisor, 4 workers) | ~60 MB RSS, ~0% CPU |
| Claude CLI session | ~190 MB RSS each |
| Process-tree peak, one coding job | **1.8 GB RSS**, ~600% CPU (parallel `tsc` processes at ~0.5 GB each) |
| Process-tree mean over the window | ~0.54 GB |
| Host load average during typecheck | 16–20 on 10 cores (CPU-saturated) |
| Free RAM during typecheck | ~0.3 GB free pages (macOS compresses; other apps were open) |

## Decision
Keep `coding_concurrency = 1`. A second job would double the peak to about 3.6 GB and contend for already-saturated CPU, slowing both jobs and the founder's machine. Revisit when either (a) coding moves to a dedicated host (OPS-INFRA-02), or (b) Turbo concurrency inside task clones is capped (`--concurrency=2`), which would also lower the single-job peak.
