---
"@fnndsc/salsa": patch
---

Internal: feed data, copies, links, retrieves, DICOM slices, plugin checks and /proc answer as before, in named steps.

A feed's data facts, a proof's rows, a copy's target, a new folder, a link's resolution, a retrieve's progress and confirmation, a DICOM slice's gray levels and a series' summary, a plugin's image and upload rules, its sync plan and its adding, a pipeline parameter's value, the PACS folders and files, and /proc's paths, subtree, files, sweep and roster visits each have their steps named on their own. The calls made, their order and every answer and refusal are unchanged; the retrieve's task records live in a module of their own and are still reached through the watch.
