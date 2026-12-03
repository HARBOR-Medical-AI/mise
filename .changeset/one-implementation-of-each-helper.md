---
"@fnndsc/menu": minor
"@fnndsc/fond": minor
"@fnndsc/brasa": minor
"@fnndsc/stratus": patch
"@fnndsc/calypso": patch
"@fnndsc/chell": patch
"@fnndsc/porter": patch
"@fnndsc/argus": patch
---

Escape codes are stripped one way everywhere, and the engine's records are written by one writer.

`@fnndsc/menu` exports `ansi_strip`, which strips every whole terminal escape (CSI and its one-byte form, OSC to BEL or ST, DCS, SOS, PM and APC to ST, charset and two-byte forms), and `AnsiStream`, which strips text that arrives in chunks and keeps a sequence split across two for the next; the engine's pipe boundary, job tails, `ls`, `lolcat`, the notes, stratus's plugin output, the daemon face, chell's row and prompt widths, porter's boot rows and ARGUS's readings use it, so an OSC link or a cursor code no longer leaks into a pipe or a pane's words. brasa no longer exports `ansi_strip` (take menu's). `@fnndsc/menu` also exports `bytes_format`, which the DICOM readout and the image bar share; brasa no longer exports its own. brasa's `file_writeAtomic` (`@fnndsc/brasa/core`) is the one writer of the job runner's records and stratus's kept folders: a temporary beside the name, made new under a name of its own and owner-only from its making, renamed over it. A job restarted after it ended keeps its log and record until its new record is saved, and a refused save starts nothing; a VM, network or cluster declared again keeps its spec and state a pair when either cannot be written. `@fnndsc/fond` exports `home_expand` (`~` and `~/…` made the home folder), which stratus uses; porter makes a credential path absolute over it, so a `~name` path is no longer read as the home folder. In ARGUS every pane finds its template's parts with one finder, and the roster, a feed's facts and the files pane share one compact size form.
