---
"@fnndsc/salsa": minor
---

Internal: stand-ins for a PACS answer are made on the answer as built rather than on the raw payload; `answer_standIn` is gone and `identifyingField_find` names the identifying field a key spells, however it is spelled. A birth date is withheld whole, and a date that is not one is withheld rather than passed on; `birthDate_convertToYear` is gone. A date must be a real calendar date to be shown (`date_isReal`).
