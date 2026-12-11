---
"@fnndsc/stratus": patch
---

A cluster whose record here missed its teardown now reads GONE in `cluster status`, not built. One host can keep more than one stratus record set (a porter door's stratus session and a daemon started by hand), and a teardown writes only the set it ran from, so the other went on reporting every build step done for a cluster the tenancy no longer holds (#1632). When the compartment is counted and nothing of the cluster is live while its record says its machines stand, the summary's condition is GONE with billing off, and a `gone` line says the record missed its teardown. The read writes nothing to the record.
