---
"@fnndsc/cumin": minor
"@fnndsc/salsa": patch
"@fnndsc/argus": patch
---

A shared feed whose folder CUBE refuses says Permission denied and who can fix it, never an empty pane. When a path under someone's `feeds/feed_<id>` lists as absent, the native mount asks CUBE for the feed and then for the folder the feed names; a 403 there is reported as `Permission denied: feed_<id> "<name>" is shared with you by <owner>, but CUBE refuses its folder (filebrowser <id>); <owner> can share it again`, in place of "No such file or directory" (CUBE's path search hides a refused folder as if nothing were there). cumin adds `HolderClient.feedFolder_refusal` and `feedShareRefusal_say`. ARGUS draws a place that would not list in the pane's field, ACCESS DENIED for a permission refusal and COULD NOT LIST otherwise, with the session's words whole and the row marked: inside a node's overlay the refusal used to land on a state line the overlay does not have, so opening a node's `data` link there did nothing visible.
