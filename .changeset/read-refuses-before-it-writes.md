---
"@fnndsc/menu": minor
"@fnndsc/brasa": patch
"@fnndsc/stratus": patch
"@fnndsc/argus": patch
---

A first cluster build in READ is refused before it asks or writes anything; the password door is the same on every screen.

`cluster build` in a READ session now refuses before its first question: nothing is accepted, no lock is kept in the tenancy and no account is asked for (a build already running is still followed). The page's own password control for raising a session, in its own words, now stands on the script screen, the TD controller and the console as it did on the VM controller; a hidden question from the session never takes its form, and a `stratus oci manage` relayed from a shell elsewhere is refused with a note instead of asking here. `chris deploy … --plan` and `play … --status` no longer count as acting, and lines are read by the engine's own word splitting, quotes and all (`STRATUS_READ_FORMS`, `stratusActingVerb_find`). The host-settings-only `vm build` question carries its own purpose (`stratus.vm.build.host`, nothing bills), and `rm -i` asks as a removal (`fs.rm`), so a screen draws it as destroying. `stratusPrompt_get` is now `promptEffect_get`.

Second review: in READ a `cluster build` on a build already running only watches it (no account asked or kept, no billing recorded, nothing started or resumed). A desktop loaded or a view replayed by a relayed line stays relayed, and a relayed `stratus oci manage` refusal reaches the shell as a failure. With the terminal console and no takeover, the door stands on a sheet over the stage, the console drawer opened. `play … --dry-run` stands in READ like `--status`.

Third review: the question sheet over the stage has one owner, so a question it displaces is settled as cancelled, never left waiting; and a relayed line's status comes from its run (a refused MANAGE stops a desktop's replay there and fails the load), never from matching its words.
