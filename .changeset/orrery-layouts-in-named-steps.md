---
"@fnndsc/orrery": patch
---

The hierarchy, accretion and constellation layouts run as named steps, and every node lands exactly where it did.

How: each layout is split into the steps it already described (molecules alone, then bodies, then spheres; a coral that particles walk to and stick on; the stars, then the stages), and the tubes of a molecule collect their edges and depths in helpers. Accretion and constellations are now pinned to recorded layouts, as the hierarchy was.
