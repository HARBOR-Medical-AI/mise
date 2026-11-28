---
"@fnndsc/fond": minor
"@fnndsc/salsa": minor
"@fnndsc/chili": minor
"@fnndsc/brasa": minor
"@fnndsc/chell": minor
---

A download writes only inside its destination, owner-only; a ChRIS name that would land elsewhere is refused. fond holds the places (`operatorFolder_place`, `operatorFile_place`, `placed_child`, a frozen `PlacedPath` token only fond can make, chained to the operator's root, held by identity and real path) and the one writer (`placedFile_write`: an owner-only temporary file made beside the place without following links, proved inside the root, renamed over the name; `placedFolder_make`). salsa now owns the local download (`download_one`, `download_many`, `deliveryRows_list`) and holds each listing row to the folder it was listed in (`files_listRecursiveChecked`); chili's download functions are thin wrappers over it, and brasa's `download` and berth's anchor call it without chili. Files are written 0600 (a berth anchor's 0400); a writable file in a read-only folder can no longer be replaced. On macOS a folder with an inheritable ACL allow entry refuses the download. `wireName_place` takes an ordinary colon as part of a name on POSIX and checks Windows names (devices, streams, trailing dots) on Windows. A new lint, `lint:host-writes`, lists every host write by call site.
