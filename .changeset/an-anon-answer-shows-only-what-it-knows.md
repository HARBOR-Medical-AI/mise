---
"@fnndsc/brasa": patch
---

Under `--anon`, a query shows only what it recognises: anything else in its question or answer is withheld.

The question an answer names shows only the keys a query knows (record numbers, names and accessions as stand-ins, modalities that are DICOM codes, dates and date ranges to the month); any other term, a birth date or a key nobody thought of among them, is withheld whole, and the PACS is still asked exactly what was typed. A date that is not a date and a modality that is not a DICOM code are withheld on every row, in the table, the CSV and the pane. A table that could not be written, or was written with a note, says so in fixed words beside the destination it was sent to. A refusal of a line that gives `--anon=true` quotes none of it. In a JSON question a record number, name or accession must still be a string, and a number for any other key (`{"SeriesNumber": 7}`) is asked as before.
