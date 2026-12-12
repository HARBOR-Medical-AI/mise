---
"@fnndsc/stratus": minor
"@fnndsc/menu": minor
---

ChRIS goes on a built OpenShift cluster with its own name: chris deploy <name> --on <cluster> --profile minimal. The run deploys the chart, seeds it and runs the smoke journey as one task, and a failure resumes at the phase that failed. A first deploy asks; a replay that changes nothing asks nothing. The ChRIS's record and secrets, the chart's admin password among them, are kept under its name on the host and in the tenancy's vault (mise-chris-<name>). cluster build now ends at verify, and a cluster reads SERVING once a ChRIS on it passes its smoke journey. In menu, a cluster's summary lists the ChRIS on it (name, address, condition, phases), a ChRIS plan can name its target, and chris deploy takes --on as a value option.
