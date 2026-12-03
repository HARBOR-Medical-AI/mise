---
"@fnndsc/menu": minor
"@fnndsc/argus": patch
---

ARGUS reads listings, a feed's access and tags, runs and games by their shape, keeping the good rows of a mixed answer.

Eleven places took an answer's model as whatever they expected it to be. Each now reads it through a schema in `@fnndsc/menu` (`fsListings_read`, `elements_read` and the shapes beside them), element by element where a list is read: a malformed block, entry or row is left out and named, the rest kept, and an answer of the wrong shape reads as none instead of failing later.
