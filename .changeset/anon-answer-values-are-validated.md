---
"@fnndsc/brasa": patch
---

Under `--anon`, a date, a UID, a file count or an answered time is shown only when it is one.

A date and each end of a date range must be a real calendar date; a study or series UID must be digits and dots, at most 64 of them; a file count must be a whole, nonnegative number; a replay's answered time must read as a timestamp. Anything else is withheld, and the paths a pane acts on stay as they are. In a JSON question a record number, a name, an accession or a UID (by keyword or by DICOM tag, `00100020`) must be a string; any other number, a date among them, is asked as its decimal as before.
