---
"@fnndsc/brasa": patch
---

A PACS query over several patients with stand-ins on (`--anon`) shows each one's stand-in, never their record number.

A cohort's patient rows are built from what was asked, and only the PACS answer was stood in for: the audit table, the model's `patients[].patientId`, the CSV's MRN column and the reason a question went unasked all carried the MRN as typed. They now carry the same stand-in the studies do, one per patient for the whole answer, so a patient's studies also sit on that patient's row again in the CSV and the `--table` view. One patient asked with `--anon` no longer shows the record number on the spinner or in a failed query's reason, and a line that does not parse is not echoed back under `--anon`.
