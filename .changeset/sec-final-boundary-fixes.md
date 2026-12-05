---
"@fnndsc/porter": patch
"@fnndsc/fond": patch
"@fnndsc/salsa": patch
"@fnndsc/brasa": patch
"@fnndsc/chell": patch
---

Close final security boundary findings across porter, fond, salsa, brasa, and chell.

- **`@fnndsc/porter`**: `ProcessHost.boot_run` attaches an `'error'` listener to the spawned child and escalates timed-out boots from `SIGTERM` to `SIGKILL` after the stop wait; `GET /auth/device/:code` enforces the per-client `deviceHits` rate limit alongside `POST /auth/device`.
- **`@fnndsc/fond`**: `privateTemp_write` sets mode `0o600` explicitly after creation so restrictive process umasks cannot leave the temporary file un-writable, and `ownFile_read`/`ownFile_write` refuse owner-executable (`0o700`) regular record files.
- **`@fnndsc/salsa`**: `files_listRecursiveChecked` records folders whose file or directory group fails or returns an incomplete walk in `refused`, and `files_path_isDirectory` checks parent directories with `files_listWhole` instead of treating failed or truncated listings as non-directories.
- **`@fnndsc/brasa` & `@fnndsc/chell`**: `folderListing_keep` checks invalidations on the resolved store path as well as the logical alias path before caching a listing, `script_execute` proves its local script path (`hostFile_prove` / `hostFiles_take`) so `chell -f` reads the local script even when disconnected, and `upload` includes both `targetPath` and `actualTargetPath` in its envelope model receipt.
