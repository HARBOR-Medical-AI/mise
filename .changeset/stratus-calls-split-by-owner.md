---
"@fnndsc/stratus": patch
---

Nothing changes in what stratus asks of the cloud or says: its longest functions are split by what each part owns.

The OCI calls are grouped by service, each factory making its clients in the order it did; the SDK's clients one per service and region live in `cloud/oci/clients.ts`. The keep's vault, key and secret steps are functions over one record of its clients. A ChRIS deploy is its sequence of phases, each awaited where it ran; the compose file is CUBE's services and the door's. `vm` keeps its verbs: bringing the cache in line with the tenancy moves to `vm/truth.ts`, pricing to `commands/vmCost.ts`, and `vm build`'s question, plans and applies are helpers of their own. The cluster store and the networks' and VMs' stores share one kept-folders base. Tests pin every OCI request, the deploy's lines in order and the compose file's text.
