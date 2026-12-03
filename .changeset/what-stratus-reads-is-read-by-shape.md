---
"@fnndsc/stratus": patch
---

A malformed plan, keep, verify, manifest list or Red Hat answer is refused by name, never cast and failing later.

Every document stratus did not write itself (a plan kept on this host, a keep in the tenancy's vault, the last verify, the platform manifests, ChRIS's secrets, a Terraform state, Red Hat's and GoDaddy's answers, what a program on a VM printed) is now read through a schema in the module that owns it, naming only the fields read and keeping the rest. One that does not read is refused naming the document and the field, never quoting it; a list of hosts, manifests or records is read row by row, a malformed row left out; and the nulls Red Hat answers for a new cluster (no status words, no progress yet) read as absent. A `state.json` kept here that is no JSON object naming what it keeps is refused by its file, never quoted. stratus now depends on zod.
