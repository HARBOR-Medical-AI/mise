---
"@fnndsc/brasa": patch
"@fnndsc/chell": patch
"@fnndsc/calypso": patch
"@fnndsc/argus": patch
"@fnndsc/cumin": minor
"@fnndsc/fond": minor
"@fnndsc/salsa": minor
"@fnndsc/chili": patch
---

A line ends with the status of the last command it ran, so `cd /nope || pwd` exits 0 and a script line like it goes on. The session's exit status is the one word on whether a line failed: each command of a list starts from a cleared status, a command that answered an error with no status set ends 1, a host command (`!…`) ends with its own code, and a list ends with the last command it ran. Everything that judged a line by "any error answered" now reads that status: `chell -c` (it exits with the code its own line ended with, heard as the line ends), `play` and scripts, a capture (`X=$(…)`, judged from a cleared status), a joblet, the daemon's `result` status, a remote `chell -c` and argus's screens; an answer's errors are read only from a daemon that sends no status. A line that is stopped (STOP, Ctrl-C) runs nothing after the command it stopped, `a || b` and `a; b` alike. With `-e`, a command that fails ends the list (not only one that throws) unless a `||` or `&&` after it guards it, as `sh -e` does.

A password login that fails no longer ends the process: cumin's `connection_connect` rejects with what failed, in words (CUBE refusing the credentials, an untrusted certificate, an unreachable host), and the caller says it. A wrong password given to `connect` inside a session no longer ends the session or the daemon hosting it; `chili connect` run on its own still exits 1. The `debug` option of `connection_connect`, which only chose between throwing and exiting, is gone.

`sudo` says a failure as what failed: a question that could not be asked as itself, a sign-in that failed as `could not sign in as <user>` with the reason (a refusal, a certificate, an unreachable CUBE), and a command that failed as the administrator as `sudo <command>: …`, never all of them as "authentication failed".

A search CUBE refuses is refused. cumin's `resources_getList` used to ask again without the search and redo it on that one page by substring, so chili's `--search` and `files delete <field>:<value>` could answer, or delete, every substring match on one page; they now say CUBE's refusal. Nothing of the query before stays readable while CUBE is asked, so a refusal never shows the last query's rows. cumin's `options_simplify` is gone.

Removed, since nothing called them and neither could do what it said: salsa's `plugin_assignToComputeResources` (it wrote no assignment and answered true), and fond's `errorStack_configure` with cumin's re-export of it (the stack is made once, as imported, so it changed nothing).
