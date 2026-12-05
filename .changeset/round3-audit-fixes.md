---
"@fnndsc/chell": patch
"@fnndsc/cumin": patch
"@fnndsc/brasa": patch
"@fnndsc/porter": patch
"@fnndsc/stratus": patch
"@fnndsc/chili": patch
---

Close Round 3 audit findings across script resolution, alias invalidation, grant writes, seed status, and CLI exits.

- **`@fnndsc/chell`**: `script_execute` canonicalizes the verified local script path with `realpathSync` so symlinked parent components followed by `..` prove and play the exact physical script file opened on disk.
- **`@fnndsc/cumin` & `@fnndsc/brasa`**: `ListCache` exposes `stamp_isStale` publicly, records optional `resolvedPath` targets on cached alias listings, and evicts matching alias entries when `cache_invalidate` or `cache_invalidateTree` invalidates the underlying store folder.
- **`@fnndsc/porter`**: `GrantStore.file_write` writes `door-grants.json` through `recordFile_writeAsync` so `0o600` permissions hold under restrictive umasks (`0o777`), and `HitLimit.hit_wait` shares the full-table admission check (`full_wait`) with `hit_take`.
- **`@fnndsc/stratus`**: `seedJob_wait` and `seedResult_summarize` coerce Kubernetes job `succeeded`/`failed` counts through `jobCount_read` so malformed string-valued zero counts cannot report a failed seed job as succeeded.
- **`@fnndsc/chili`**: `run`, `FileGroupHandler.files_share`, and `FileController.files_share` set a nonzero `process.exitCode` on unknown or refused commands while `run_capture` preserves the host process exit code.
