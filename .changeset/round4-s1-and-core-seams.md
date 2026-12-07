---
"@fnndsc/argus": patch
"@fnndsc/stratus": patch
"@fnndsc/chili": patch
"@fnndsc/cumin": patch
"@fnndsc/brasa": patch
"@fnndsc/calypso": patch
"@fnndsc/porter": patch
---

Close the Round 4 S1 findings, line-layer status propagation across redirects and pipes, and daemon/porter socket and exec liveness guards.

How: ARGUS honours `?ws=` only when `__ARGUS_DEV__` is active, keeps dormant group snapshots in `sessionStorage` without canvas thumbnails, and clears `sessionStorage` and `argus.*` `localStorage` keys on `LOG OUT`. `stratus` cluster teardown sweeps unattributed `openshift-tags.*` block volumes only when the compartment is the cluster's own (`clusters/<name>`). `chili` resolves only the parent path (`entry: true`) in `files_rm` and `files_mv` so links are removed or moved as links rather than their targets, refuses `<group> delete <searchable>` when `<searchable>` parses to zero `key:value` filters, and applies `.exitOverride()` to nested Commander programs. `brasa` propagates command failure status through `>` / `>>` redirects and `|` pipelines, refuses unresolved references before truncating a redirect target, and checks `surface_get()` in `capability_require`. `cumin`'s `pacsRetrieve_delete` falls back to `apiRoot_read(client)` when `auth.cubeUrl` is absent. `calypso` attaches error listeners to client WebSockets and host pipe `stdin` streams, and `porter` catches detached recovery/settle promises and bounds `docker exec` by a 10 s timeout and 1 MiB output limit.
