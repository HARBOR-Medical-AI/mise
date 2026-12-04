---
"@fnndsc/argus": patch
---

Argus sanitizes rendered documents with DOMPurify 3.5.1. It fixes two high-severity advisories (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j) in 3.4.18 and earlier; the sanitizer options argus passes are unchanged.
