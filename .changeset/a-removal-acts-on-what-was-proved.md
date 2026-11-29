---
"@fnndsc/cumin": minor
"@fnndsc/fond": minor
"@fnndsc/salsa": minor
"@fnndsc/chili": minor
"@fnndsc/brasa": minor
---

rm, rmdir and mv act only on what a whole listing proved holds the path, by its id, and say when CUBE did not finish.

What holds a path is proved on every row of the parent's three listings: a row not directly inside the parent, one with no name, or one with no usable id fails the proof, a link CUBE lists twice is one link, and a walk the server's own count calls short is never read as empty. The proof answers held, ambiguous or absent, or an error (ENOTDIR when a file is on the way). A folder is then removed and moved by its id, a link removed by its own address and a file by its id; nothing lists the parent again or looks an id up in the last page of a collection, so `rm -r` works in a folder of more than a hundred. A removal is done only when the thing removed answers gone, asked of it by id or address once per interval until the deadline; otherwise it ends as "accepted, not confirmed" (errno `EINPROGRESS`): exit non-zero, not counted as removed, cached listings forgotten all the same, and exactly one DELETE asked. `folderByPath_delete` follows the same rule. fond's dispatcher gains `holder_prove`, resolved as the operation it allows is resolved and an error (never an absence) for a path under a folder of mounts, and brasa's `rm`, `rmdir` and `mv` decide on it; a mount with its own verbs and no proof, such as `/proc/tags`, is asked directly as before. A move proves its source, destination and the place the entry takes once, chooses the final name in salsa's `files_move` alone, and moves the proved holder by id; chili's `mv` and `rm` (behind `edit` and `config write`) hand their paths to salsa and decide nothing themselves. cumin gains `folder_deleteById`, `folder_moveById`, `link_deleteByHref` and `holder_isGone`, and `resources_getWhole` keeps each row's address when asked.
