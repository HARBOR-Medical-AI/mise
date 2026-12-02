---
"@fnndsc/chell": patch
---

Boot, the warm-up, the remote client and the prompt run as named steps, and everything prints exactly as before.

How: the boot warm-up is one function per step it walks (checkpoints, plugins, groups, feeds and queries, jobs and topology); `chell` starts by mode (remote, daemon, one-shot, interactive), the remote client attaches, runs a line or greets in steps of its own, and the remote engine admits a daemon's message before it dispatches it. The command line is read in steps, the man page's texts apart from its options, and the p10k prompt and the boot panels each draw from one implementation.
