---
"@fnndsc/brasa": minor
---

Internal: brasa drops the `builtin_<command>` exports only its tests called; nothing anyone runs changes.

Each of those functions ran its command's declaration over words already split. The shell never called them; it dispatches through the declarations. Tests now run a declaration the way the shell does (`declaredCommand_run(lsCommand, args)`). Six stay because brasa's own code calls them: `builtin_cd`, `builtin_pull`, `builtin_edit`, `builtin_cubepath`, `builtin_pipeline` and `builtin_parametersofplugin`. Also gone: `ENVELOPE_HANDLERS` (`COMMAND_HANDLERS` remains), `hostTasks_refusal` and `shellArguments_envRefsExpand`.
