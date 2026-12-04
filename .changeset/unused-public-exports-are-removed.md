---
"@fnndsc/calypso": minor
"@fnndsc/chili": minor
"@fnndsc/cumin": minor
"@fnndsc/fond": minor
"@fnndsc/menu": minor
"@fnndsc/salsa": minor
"@fnndsc/stratus": minor
"@fnndsc/brasa": minor
"@fnndsc/chell": patch
---

Internal: exports no package in the stack calls are removed; nothing anyone runs changes.

- calypso: `nonce_isValid` (the daemon's own instance check, `INSTANCE_QUERY` in `instance.ts`, stays), `consoleCage_isActive`, `token_writeFile`.
- chili: `colorConfig_get`, `files_downloadManyWithProgress`, `rate_format`, `chiliWriter_set`, `chiliWrite` and the writer's `write` member, `json_render`, and the plugin input-format detection (`PluginInputFormat`, `DetectedFormat`, `input_detectFormat`, `pluginNameAndVersion_extractFromImage`, `pluginName_extractFromImage`).
- cumin: `ChRISPACSRetrieveGroup`, `identityScope_passed`, `feedShares_list`, `chrisVersion_get`, the package's own `main()`, `queryIndex_note`, `pipeline_forget`, `pipelineMemo_count`.
- fond: `FinalPathCheck`. menu: `ListingItemKind` and `LISTING_ITEM_KINDS`. stratus: `STRATUS_SEGMENT_KEYS`.
- salsa: `computeResources_list`, `computeResources_listAll`, `job_feedID_get`, `identifyingField_find`, `STOOD_IN_FIELDS`, `criteria_standIn`, `pipelines_listAll`, `dictionary_formatAsCLI`, `plugin_searchPeersByImage`, `storeImport_isSupported`, `feedStatus_refresh`, `files_copy`, `files_copyRecursively` (`path_copy` and the PACS copy's `files_copyTree` remain), and `procTopology_reconcileFeeds` with the scoped reconciliation only it started.
- brasa: `builtinCommand_descriptionGet`, `pacs_tagValueExtract` (cumin's `tag_extractValue` is the one unwrapper), `path_resolvePure` and `PathContext`, `stackBanner_build` and `stackBanner_compose` (`stackBanner_rows` remains), `shellArguments_pathnameExpanded`.
- chell: the unused `bootsequence_printIntroPanels`.
