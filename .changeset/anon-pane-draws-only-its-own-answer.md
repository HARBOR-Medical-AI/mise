---
"@fnndsc/argus": patch
---

With ANON ON, the PACS pane asks only with `--anon` in force and draws only the answer to its own question.

`--anon` is put into the line as an option even when it was edited out, and a line it cannot be put into with certainty is refused rather than run. An answer from elsewhere while ANON is on is not drawn: the pane says the answer is hidden. A query that fails, or is stopped, leaves nothing for a replay or an export to stand behind, and an answer under a query id the pane once asked does not inherit its line. A line the pane cannot read whole (an option the query does not know, a `;`, `&&` or `|`) is echoed as one fixed line, and `--fresh` is taken out of a replay only where it is the switch.
