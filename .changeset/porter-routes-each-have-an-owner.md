---
"@fnndsc/porter": patch
---

The door's routes each live with their owner, and the door answers exactly as before.

How: `app.ts` builds the door and registers its routes; each route group is a module of its own under `src/routes/`: the shared door state (`context.ts`, with the renewals waiting to be dropped), the request readers, the pages, `/berths`, the door tokens, the login, the session's restart, switch and logout, the boot stream, and the session mount with its wire. The login is a sequence of named steps (bearer, password, device code, the rounds, the commit) in the order it always ran.
