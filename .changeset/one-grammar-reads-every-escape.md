---
"@fnndsc/menu": minor
"@fnndsc/fond": minor
"@fnndsc/brasa": minor
"@fnndsc/chell": patch
"@fnndsc/calypso": patch
"@fnndsc/stratus": patch
"@fnndsc/chili": patch
"@fnndsc/porter": patch
"@fnndsc/argus": patch
---

One grammar reads terminal escapes everywhere: a code cut across two writes or an OSC link no longer leaks into words.

`@fnndsc/menu` holds the escape grammar, one ECMA-48 state machine: CSI and its one-byte C1 form, OSC to BEL or either ST, DCS, SOS, PM and APC to either ST, charset and two-byte escapes, CAN and SUB aborting, a long string control discarded with bounded memory, its kept payload counted in the UTF-8 bytes of whole characters. An SGR's `:` subparameters keep their structure, so `38:2::255:0:0` draws red and `4:0` ends an underline (`4:2`–`4:5` draw double, curly, dotted and dashed ones); a character cut between a surrogate pair's halves, or with a sequence between them, is handed over whole; chell's row counter counts what the terminal is actually handed; a byte stream keeps a leading U+FEFF as the string face does. It reads a whole text (`ansi_strip`, `ansi_width`, `ansi_present`, `ansi_tokenize`, and `ansi_renderHtml` rebuilt on it) or a stream (`AnsiTokenizer` for typed tokens, `AnsiPlainStream` for words, from strings or UTF-8 bytes), and a text reads the same however it was cut; `textChunkings_list` and `byteChunkings_list` give a stream reader's tests the cuts. It also states the terminal state mark (`TERMINAL_STATE_OSC`, `TerminalState`, `terminalState_render`, `terminalState_parse`, `terminalState_isRunning`) that chell writes and ARGUS reads. The engine's pipe and tee boundary, a joblet's log (each channel its own stream), `ls`, `lolcat`, the notes, stratus's plugin rows, the daemon face's and console cage's log (each stream read on its own onto the one screen line, the line not yet ended replayed at the final handover), chell's row counter (a cursor save and restore read where they stand, wraps as an autowrapping terminal makes them) and widths, porter's boot rows and a stopped berth's last words (read from the engine's frames in order, each stream decoded whole), chili's widths, and ARGUS's readings, script and TD screens, trek bridge and console stream all use it. brasa no longer exports `ansi_strip`, and ARGUS's `answerModel` no longer exports `ansi_strip` (take menu's). A listing look (`ListingLook`, `@fnndsc/fond`) now measures its own coloured names (`name_width`), so fond reads no escape itself. A colour set on one line of the ARGUS console now goes on into the next, as on a terminal. `npm run lint:seam` refuses an escape pattern outside menu's grammar, and an inline comment cannot excuse one.
