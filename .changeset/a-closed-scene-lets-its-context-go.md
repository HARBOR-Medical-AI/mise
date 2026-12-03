---
"@fnndsc/orrery": patch
"@fnndsc/argus": patch
---

A closed image viewer, SLAB scene or /bin diagram gives its graphics contexts back at once.

A closed image viewer loses the seven WebGL contexts Cornerstone's pool holds for it; a SLAB scene deletes each vtk object it made, its render window and its interactor (which kept listening on the document), then loses its context; an orrery scene's renderer is disposed, then its context lost, then its canvas removed. Until now each closed scene held its contexts until garbage was collected, and Chromium keeps sixteen. The layout's dividers no longer leave two window listeners behind at every render, and a listing's field lets go of its observers and listeners when the next render replaces it. The smoke suite has a `scene-disposal` lane: on the run's own synthesized series and feed it opens and closes the image viewer, its SLAB scene and a /bin diagram, checking each context is lost before any collection; it shows the primary DAG and the universe again on the same context; then it checks the heap and the page's listeners. `SMOKE_ONLY` and `SMOKE_SKIP` take scenario names or their starts, never a pattern, and a scenario `SMOKE_ONLY` names that never ran is a red.
