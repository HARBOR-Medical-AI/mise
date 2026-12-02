---
"@fnndsc/salsa": minor
---

A write whose content landed and was not seen to reach its name is now unconfirmed rather than failed.

Its outcome is `EINPROGRESS`, which a caller can tell from a write that never happened. `dicomKey_describe` names what the DICOM dictionary says of a key, by keyword or by tag.
