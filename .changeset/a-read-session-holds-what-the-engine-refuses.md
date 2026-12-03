---
"@fnndsc/menu": minor
"@fnndsc/stratus": patch
"@fnndsc/argus": patch
---

A READ session holds exactly what the engine refuses: `vm keep` and `chris plugin sync` no longer stand as if they ran.

Which stratus lines act outside this host was said twice: by a pattern in ARGUS and by a check inside each verb, and the two had drifted. Both now read one list in `@fnndsc/menu`, `STRATUS_ACTING_VERBS`, with `stratusLine_acts`. Each stratus verb that refuses in READ asks `tierRefusal_get` by its name in that list, so a verb missing from it does not compile; the refusal reads as before.
