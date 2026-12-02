---
"@fnndsc/brasa": patch
---

Under `--anon`, an answer names only a server CUBE lists, and reads counts, UIDs and answered times strictly.

A server selector that names no listed server shows as a fixed label on the answer, its rows and its CSV. A file count is read only from a value that is digits and nothing else. A UID is shown only in canonical form (two or more components, no leading zeros, at most 64 characters), and two that are withheld stay two rows. An answered time must have a real calendar date and at most six digits of fraction. In a JSON question, every key ending in `UID` and every UID tag must be a string.
