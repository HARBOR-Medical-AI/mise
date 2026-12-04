---
"@fnndsc/stratus": minor
"@fnndsc/menu": minor
"@fnndsc/argus": patch
---

stratus no longer reads harbor-oci checkouts: `cluster adopt --from`, `stratus --cluster` and `vm keep` are gone.

- `cluster adopt <name>` keeps a cluster the tenancy holds by its `mise-cluster` tag, as before; `--from <checkout>` and `--stack-compartment` are removed, and a cluster folder from a checkout is no longer listed.
- `stratus --cluster <name>=<checkout>` is refused as an unknown option.
- `vm keep <name>` is removed: a VM build and a ChRIS deploy keep a VM's secrets in the tenancy as they go. A VM whose key the tenancy lacks reads `keyless` until a `vm build` or `chris deploy` from the host that holds the key keeps it there.
- `@fnndsc/menu`: a cluster summary's `origin` is `built`, `adopted` or `found` (`checkout` is gone; an older daemon's `checkout` reads as no origin, the cluster kept), and `vm keep` is no longer one of `STRATUS_ACTING_VERBS`.
- ARGUS draws no CHECKOUT badge and no "read from a checkout" note.
- ARGUS no longer looks for a token handed over a reload: nothing has kept one since a refused attach retries on the same page.
