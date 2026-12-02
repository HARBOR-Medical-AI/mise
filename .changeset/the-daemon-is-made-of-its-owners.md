---
"@fnndsc/calypso": patch
---

The daemon's code is split by what owns what, with no change to what it does. Its running lines, their turns, the waits on a person and STOP are `daemon/commandLane.ts`; its plain HTTP routes (`/vfs`, `/instance`, `/backend`, `/joblets`, the web root), the download ledger and the upload hold are `daemon/httpRoutes.ts`; the `!` programs on its own ptys are `daemon/hostPtyRelay.ts`; the requests open on surfaces and the replies that settle them are `daemon/surfaceReplies.ts`; an attached surface's record is `daemon/surface.ts`; and the launch banner is built as lines by `daemon/launchBanner.ts`, printed as before. `EditOutcome` is exported from `daemon/surfaceReplies.ts`, `lineExit_derive` and the stop timings from `daemon/commandLane.ts`, `VFS_POST_LIMIT` from `daemon/httpRoutes.ts`; the package's own exports are unchanged.
