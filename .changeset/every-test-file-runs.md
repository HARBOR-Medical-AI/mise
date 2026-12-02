---
"@fnndsc/argus": patch
"@fnndsc/brasa": patch
"@fnndsc/calypso": patch
"@fnndsc/salsa": patch
---

Internal: every test file a package holds is one its jest runs, and a suite with no tests fails.

brasa's suite no longer passes when it finds no tests (`--passWithNoTests` is gone). salsa's four files under `test/`, which no jest root reached, are retired: two no longer compiled against the code (`files_move` left `files/index`, and cumin's mock lacks `identityChange_listen`), and every case of the two that still passed is held by a suite under `tests/` (`feedsIntents`, `salsaMisc`, `storeImport`). calypso's browser test is retired: it was skipped in CI, and the variable that would have forced it was set nowhere; a real browser attaching to a real daemon is what the nightly ARGUS smoke does every night. argus's smoke says by name each scenario it was asked for and `SMOKE_SKIP` left out, so the nightly's ledger records the skip. Each package's coverage thresholds are now read from `scripts/ratchet-baseline.json`, where a change may raise them and never lower them.
