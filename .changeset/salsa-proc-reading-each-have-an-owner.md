---
"@fnndsc/salsa": patch
---

The reading of `/proc` is split by what it owns, and the tree reads exactly as before.

How: the `/proc` provider keeps the VFS verbs; the bookkeeping, the CUBE row models, one feed's topology, the catch-up queue, the feed index, the roster, the topology sweep, the pipeline backfill and locating a job each have a module under `vfs/providers/proc/`, layered so none imports another in a circle. The LONK watch of a retrieve is a class of its own, a pipeline invocation is prepared in named steps, and the admin token a plugin registration is made with is fetched in one place.
