---
"@fnndsc/stratus": patch
"@fnndsc/porter": patch
"@fnndsc/salsa": minor
---

Passwords and tokens go only to the CUBE they were meant for, never to an address it points elsewhere. When stratus reads a ChRIS's accounts page by page with the admin's credentials, each next page is resolved against the page it was named on (a link with only a query keeps that page's path) and asked of the configured CUBE address with only the resulting path and query; a next page that would land on another host, or that names a page already read, is refused and the accounts are reported as not read; a blank next link ends the walk; and a redirect is not followed. Porter's login posts the password to CUBE's `auth-token/` without following a redirect (a 307 or 308 would have sent the password on): a redirect is reported as CUBE not answering. A login waits at most 15 seconds for CUBE, as the admin check does, and a login whose answer stalls or is unreadable after CUBE accepted it is reported as CUBE unavailable rather than as an internal error. Salsa's unused `pipeline_getContent`, which sent the token to any address it was given, is removed; read a pipeline's source with `pipeline_sourceGet`.
