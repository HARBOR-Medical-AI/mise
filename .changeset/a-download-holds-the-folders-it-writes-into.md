---
"@fnndsc/fond": minor
---

A download on Linux holds each folder it writes into: a folder swapped or moved mid-download cannot move a byte outside.

fond's writer opens the destination and each folder below it as O_PATH descriptors (never through a link) and creates, pins, renames and cleans up the temporary file only relative to the held folder, through /proc/self/fd. A held folder moved out of the destination is refused before the commit and reported as unconfirmed after it, and the temporary file's inode is pinned until its publication is proved, so a reused inode cannot pass for it. Where /proc is not a real procfs, and on macOS, the pathname writer is used as before.
