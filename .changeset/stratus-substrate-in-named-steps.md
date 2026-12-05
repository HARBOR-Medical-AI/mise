---
"@fnndsc/stratus": patch
---

Nothing changes in what stratus asks or says: its cluster, VM, cloud, ChRIS, kube and VFS modules name their steps.

The cluster readout, discovery, build, spec, expect and verify helpers (`cluster/`), the VM resize judge, host, spec, truth, takeover and keep helpers (`vm/`), the fake and OCI cloud drivers and builders (`cloud/`), the ChRIS plan, live and deploy runners (`chris/`), the kube seed and kubeconfig readers (`kube/`), and the tenancy VFS node resolvers (`vfs/`) each name their steps in helpers of their own. Every cloud call, order of operations and output line is unchanged.
