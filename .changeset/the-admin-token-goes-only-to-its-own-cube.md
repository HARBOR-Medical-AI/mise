---
"@fnndsc/cumin": patch
"@fnndsc/porter": patch
"@fnndsc/salsa": patch
---

Administrator and login tokens go only to the CUBE you connected to, never to where it redirects.

Administrative requests (local accounts, plugin registration) went to whatever administrative address CUBE's root advertised and followed any redirect, so a hostile CUBE, or anything able to redirect, could collect the administrator's token. They now go to the advertised address only when it shares the API root's origin, refuse it otherwise before anything is sent, follow no redirect, and treat a redirect as a refusal. `plugin_registerWithAdmin` now posts through the same administrative upload. Reading a file shared with you (through CUBE's file browser) now sends your token only to CUBE's own origin: a file address CUBE names elsewhere is refused before anything is sent, and neither the listing nor the download follows a redirect. Porter's read of who a token is (berth sessions) likewise follows no redirect (#1562).

Every request cumin sends with a CUBE token or password now goes through one guarded request: logins (user and administrator), discovery of the administrative address, administrative requests, uploads, and the bytes of your own, PACS and pipeline files. Each is held to the origin of the API root the client was made with (no address with a username or password in it), follows no redirect, and releases the body of anything it refuses. A file whose download address is blank is refused rather than read from the API root, and a file's size is still reported when its download address is refused. A download no longer has a whole-transfer deadline: CUBE has 30 seconds to begin answering and the transfer fails only when it falls silent, which now also ends the request. When your own copy of a file is refused (403) and the file browser's is refused too, the 403's reason is the one you see. `authToken_get` is exported; `FileBytesSource.getFileBlob` now resolves to an `ArrayBuffer` and `getFileStream` to `{ data, headers }`. Salsa's administrator login uses `authToken_get` and follows no redirect.
