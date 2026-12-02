---
"@fnndsc/brasa": minor
"@fnndsc/chell": minor
---

The shell reaches the ChRIS kernel only through brasa, which now holds the startup warm-up and the password login.

brasa exports `startupWarmup_run` (with `StartupWarmupFlags`, `StartupWarmupCache`, `StartupWarmupReporter`, `DeferredWarmup`, `WarmupStatus`), `queryCheckpoint_prime` and `queryCheckpoint_flush`, which moved from chell unchanged in what they restore, fill and report; `startupWarmup_run` takes the host's status-column width last, so a running step's label lines up with its finished row. A reporter says each row with `row_log` (the boot readout's own `log`, renamed). It also exports `sessionWithPassword_connect`, which takes a login CUBE answered with no token for a failure and changes nothing then, `sessionContext_get` and the `SingleContext` type. chell no longer exports `startupWarmup_run`, `queryCheckpoint_prime` or `queryCheckpoint_flush`, and its boot readout says a row with `row_log` (no longer `log`). It keeps the daemon's boot around the warm-up (what gates the daemon, what settles after it listens, the login it ends at), takes `CommandEnvelope` from `@fnndsc/menu` and `Result` from `@fnndsc/fond`, and holds `@fnndsc/cumin` and `@fnndsc/salsa` only as development dependencies for its tests and exemplars; `lint:seam` refuses an import of either in its sources.
