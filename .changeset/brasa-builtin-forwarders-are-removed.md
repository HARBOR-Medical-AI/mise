---
"@fnndsc/brasa": minor
---

Internal: brasa drops the `builtin_<command>` exports only its tests called; nothing anyone runs changes.

Each of those functions ran its command's declaration over words already split. The shell never called them; it dispatches through the declarations. Tests now run a declaration the way the shell does (`declaredCommand_run(lsCommand, args)`). The `builtin_*` functions that remain are called by brasa's own code (for example `builtin_cd`, `builtin_pull` and `builtin_pipeline`) or are the seams tests inject through (for example `builtin_weather` and `builtin_ping`). `builtin_calc` is gone too: its tests call `calc_run`. Also gone: `ENVELOPE_HANDLERS` (`COMMAND_HANDLERS` remains), `hostTasks_refusal`, `shellArguments_envRefsExpand`, and the no-envelope shims `command_dispatch` and `command_handle` (call `command_dispatchEnvelope` and `line_execute`).
