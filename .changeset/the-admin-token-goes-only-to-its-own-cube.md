---
"@fnndsc/cumin": patch
"@fnndsc/porter": patch
---

Administrator and login tokens go only to the CUBE you connected to, never to where it redirects.

Administrative requests (local accounts, plugin registration) went to whatever administrative address CUBE's root advertised and followed any redirect, so a hostile CUBE, or anything able to redirect, could collect the administrator's token. They now go to the advertised address only when it shares the API root's origin, refuse it otherwise before anything is sent, follow no redirect, and treat a redirect as a refusal. `plugin_registerWithAdmin` now posts through the same administrative upload. Reading a file shared with you (through CUBE's file browser) now sends your token only to CUBE's own origin: a file address CUBE names elsewhere is refused before anything is sent, and neither the listing nor the download follows a redirect. Porter's read of who a token is (berth sessions) likewise follows no redirect (#1562).
