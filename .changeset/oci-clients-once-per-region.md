---
"@fnndsc/stratus": patch
---

A stratus daemon no longer grinds to a halt after hours of use, leaving its home blank. The build, Resource Manager and vault calls are made once per region instead of per command, so their SDK clients' circuit-breaker timers no longer pile up until they hold the daemon's one thread.
