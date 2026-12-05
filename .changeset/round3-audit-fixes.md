---
"@fnndsc/chell": patch
"@fnndsc/cumin": patch
"@fnndsc/brasa": patch
"@fnndsc/porter": patch
"@fnndsc/stratus": patch
"@fnndsc/chili": patch
---

Close Round 3 audit findings across script resolution, alias invalidation, grant writes, seed status, and CLI exits.

- **`@fnndsc/chell`**: `script_execute` canonicalizes the verified local script path with `realpathSync.native` so symlinked parent components followed by `..` prove and play the exact physical script file opened on disk.
- **`@fnndsc/cumin` & `@fnndsc/brasa`**: `ListCache` exposes `stamp_isStale` and `resolvedPath_get` publicly, persists and restores optional `resolvedPath` targets across listing checkpoints, and evicts or dirties matching alias entries when `cache_invalidate`, `cache_invalidateTree`, `cache_markDirty`, or feed-roster invalidation touches the underlying store folder or feed.
- **`@fnndsc/porter`**: `GrantStore.file_write` writes `door-grants.json` through `recordFile_writeAsync` so `0o600` permissions hold under restrictive umasks (`0o777`), and `HitLimit.hit_wait` shares the full-table admission check (`full_wait`) with `hit_take`.
- **`@fnndsc/stratus`**: `seedJob_wait` and `seedResult_summarize` validate Kubernetes job `succeeded`/`failed` counts as nonnegative `int32` integers and honor terminal `Failed=True` job conditions before issuing a provisioning receipt.
- **`@fnndsc/chili`**: `run`, `FileGroupHandler.files_share`, and `FileController.files_share` record a nonzero `process.exitCode` via `chiliExitCode_note` only on standalone CLI invocations outside `chili_capture`, so embedded `run_capture` callers never have their `process.exitCode` overwritten.
