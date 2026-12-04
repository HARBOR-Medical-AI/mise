---
"@fnndsc/menu": minor
"@fnndsc/brasa": minor
"@fnndsc/stratus": minor
"@fnndsc/chell": patch
"@fnndsc/argus": patch
---

The mise shell's line grammar, word rule and shared vocabularies have one owner, `@fnndsc/menu`.

`@fnndsc/menu` exports the line grammar (`line_scan`, `quoteOpen_find`, `backslash_escapesNext`, `commandList_parse`, `line_commands`, `options_bind`, with `LinePiece`, `OpenQuote`, `LineOperator`, `ListCommand`, `ListCondition`, `OptionShape`, `BoundOptions`); brasa's engine, chell's history, ARGUS's run line and `stratusLine_acts` all read lines by it. `stratusLine_acts` now asks whether any command of a compound line (`;`, `&&`, `||`, `|`) acts, binds option values as the engine does (`--compute --plan` gives `--compute` the value `--plan`; `--` ends the options), and `STRATUS_VALUE_OPTIONS` names the value options of `chris deploy` and `play`. The options whose value is a secret are menu's (`SECRET_LONG_OPTIONS`, `PASSWORD_VERBS`, `secretOptions_list`); brasa marks those declarations `secret: true`, chell's history redacts by the list (now `auth -p` too) and the argv guard reads it. The DAG node statuses that are live and settled (`DAG_LIVE_STATUSES`, `DAG_SETTLED_STATUSES`, `dagStatus_isLive`, `dagStatus_isSettled`), the feed-path grammar (`feedId_parse`, `feedRef_parse`, `feedPath_isData`, `feedProc_path`, `feedData_path`) and stratus's field grammar (`VM_NAME`, `CLUSTER_NAME`, `USER_NAME`, `EMAIL`, `GROUP_NAME`, `HOST_NAME`, `SSH_USER_WORD`, `SSH_KEY_LINE`, `BERTH_CPUS`, `BERTH_MEMORY`, `sshUser_isAdmissible`) are menu's too.

Breaking: brasa no longer exports `semicolonParser` or its quoting module (use menu's `commandList_parse` and quoting), `word_quote`, `aclTarget_resolve`, `xattrTarget_resolve` or `feedId_parse` (use menu's `feedRef_parse`); a word brasa writes back (echo, `command`, grep's host line, a diagram's argument) is bare by menu's `word_write`, so `%1`, `@x` and `-rf` are now quoted and `a=b` is bare. stratus no longer exports `VM_NAME` or `CLUSTER_NAME`, and its `options_read` stops at `--`. A VM name ending in `-` (`web-`) is refused everywhere; ARGUS counts `waiting` and `registeringFiles` nodes as live, and opens a shared feed's node data under its owner's home. `USER_NAME` refuses a name beginning with `-` or `@` (a name is an operand of `chris user add`, so `--on` would read as an option); stratus and ARGUS say so. cumin's `path_extractFeedID` reads `feed_N` only under `feeds/`, in `/proc/jobs/` or bare, as menu's `feedId_parse` does, so a user folder named `feed_7` no longer counts as a feed for listing invalidation or `plugin` continue.

Upgrade chell and brasa together: a host line's grant string (`command …`, grep's host line) now quotes a word beginning with `-`, `%` or `@` and such a `-e` value, so a chell and a remote brasa on different releases name the same line differently. The mismatch fails closed: the grant is asked again or refused, never widened.
