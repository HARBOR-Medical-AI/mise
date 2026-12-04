---
"@fnndsc/stratus": patch
---

Nothing changes in what stratus asks or says: its command, script and backend functions are split into named steps.

The command Context in `backend.ts`, the policy keys and source folder checks in `scripts/library.ts`, the line-status readers in `commands/lineStatus.ts`, and the command handlers in `commands/build.ts`, `commands/chris.ts`, `commands/cluster.ts`, `commands/net.ts`, `commands/teardown.ts`, `commands/verify.ts`, `commands/vm.ts` and `commands/vmCost.ts` each name their steps in helpers of their own. Every cloud call, prompt, order of operations and output line is unchanged.
