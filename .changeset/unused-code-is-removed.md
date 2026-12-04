---
"@fnndsc/argus": patch
"@fnndsc/brasa": patch
"@fnndsc/chell": patch
"@fnndsc/cumin": patch
"@fnndsc/fond": minor
"@fnndsc/menu": patch
"@fnndsc/porter": patch
"@fnndsc/salsa": patch
"@fnndsc/stratus": patch
"bsd-trek": patch
---

Internal: code that nothing called is gone, and nothing anyone runs behaves differently.

fond no longer exports `placed_isOwn`, which no package used. The rest was never reachable from outside its own package: cumin's job monitor and activity class, chell's old `chell.ts` barrel, salsa's second PACS result decoder, brasa's wildcard shim and the wildcard expanders only its tests called, stratus's per-command `*_run` wrappers (its tests now declare the command and run it the way the shell does), and options and hooks no caller set. A porter launcher start checks a cohort with one function, and a followed start still refuses a bad one with 400 before its stream begins.
