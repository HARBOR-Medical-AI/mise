---
"@fnndsc/fond": minor
"@fnndsc/brasa": minor
"@fnndsc/stratus": minor
"@fnndsc/cumin": patch
"@fnndsc/salsa": patch
"@fnndsc/chell": patch
"@fnndsc/porter": patch
---

Every record a session keeps is written by one writer, durably, and a kept VM's spec now lives in its state.json.

`@fnndsc/fond` exports `recordFile_write` and `recordFile_writeAsync`: a fresh short temporary beside the record (`O_EXCL|O_NOFOLLOW`, never one already standing, removed on a failure only because this writer made it), the mode set exactly with `fchmod` unless the caller leaves it to the umask, the file synced, renamed over, and the folder synced; a folder sync that fails reports the commit as unconfirmed instead of throwing. The job runner's records, stratus's kept folders, chell's door tokens, cumin's checkpoints, salsa's pipeline packages, a berth's state and porter's identity files all use it, and `ownFile_write` is its checks over it. Each run of a job now writes its own log (`<source>/logs/<run>.log`, named by the record's new `log`): a restart saves its record first and removes the previous run's log by that exact name only once the save is confirmed on disk, so a failed restart changes nothing and nothing is ever swept; a record written before keeps reading `<id>.log`. A stratus cluster, network or VM keeps its spec inside `state.json` beside its state, so a declaration is one write and every writer of a record carries the spec forward; `cluster new` on a kept cluster, a VM found in the tenancy and a VM adopted from the vault each declare in one write (`ClusterStore.spec_declare`, `SpecStore.declare` with `at` and `record_change`). At daemon start each kept folder's legacy `spec.yaml` is folded into its `state.json` once, by the folder's own name; a folder whose document names another, does not read, or holds a different spec is reported on the daemon's error stream and left as it was, and a legacy file is removed only when the document read back holds its exact bytes. A daemon older than this change reads a settled folder as having no spec.
