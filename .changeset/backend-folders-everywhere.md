---
"@fnndsc/brasa": patch
"@fnndsc/argus": patch
---

A stratus folder is a folder to every tool: its handle reads DIR, not FIL, and Tab completes it with a slash. du, expect and the file verbs walk into it too. Each asks the backend's look instead of comparing a type to dir by hand.
