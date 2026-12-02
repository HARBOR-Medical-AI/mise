---
"@fnndsc/argus": patch
"@fnndsc/porter": patch
---

Internal: what the page and the porter say of the LCARS beeps matches what ships.

The four LCARS beeps (`public/sounds/*.mp3`) are kept in the repository and ship in argus by the operator's decision, with the right to redistribute them recorded; the page's comments and `sounds:import` no longer say they are gitignored or forbidden. porter's `PORTER_SOUNDS_DIR` is described as a deployment's own sounds kept outside the install.
