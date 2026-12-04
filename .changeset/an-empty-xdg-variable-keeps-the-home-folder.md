---
"@fnndsc/fond": minor
"@fnndsc/menu": minor
"@fnndsc/calypso": minor
"@fnndsc/brasa": minor
"@fnndsc/chell": minor
"@fnndsc/stratus": minor
"@fnndsc/cumin": patch
"@fnndsc/salsa": patch
"@fnndsc/porter": minor
"@fnndsc/argus": patch
---

An empty or relative XDG folder variable no longer puts caches and state beside the working folder.

`@fnndsc/fond` exports `xdgDir_resolve(kind, env, home)`: the XDG variable for `config`, `state`, `cache` or `data` when it is set to an absolute path, else the folder under the home; cumin's caches and config, salsa's pipeline packages, stratus's records and scripts, brasa's runner and query records, chell's settings (on Linux; macOS and Windows keep their own folders), door file and history all use it. It also exports `home_expand` (`~` and `~/…` made the home folder), which stratus uses; porter makes a credential path absolute over it, so a `~name` path is no longer read as the home folder. Porter's state root and its berth layout are calypso's (`@fnndsc/calypso/berth` exports `porterStateRoot_resolve`, `porterSessionRuntime_path` and `berthFolder_pathIn`): an empty `PORTER_STATE_DIR` is unset and a trailing `/` is dropped, the same in porter and in calypso's berth scan; porter's `porterStateDir_resolve` is removed. The names one mise program hands another are `@fnndsc/menu`'s (`ATTACH_TOKEN_ENV`, `TERMINAL_ID_ENV`, `CONSOLE_ENV`, `HOST_CONTROL_ENV`, `DOOR_HOST_ENV`, `BERTH_ANCHORS_ENV`, `BERTH_OUTGOING_ENV`, `BERTH_IMAGE_ENV`); calypso and chell no longer export `ATTACH_TOKEN_ENV`, chell no longer exports `DOOR_HOST_ENV`, brasa no longer exports `URL_DOOR_ENV`, `BERTH_ANCHORS_ENV` or `BERTH_OUTGOING_ENV`. The stratus→porter deploy contract is menu's too (`PORTER_ENV_NAMES`, `BERTH_LAUNCHER_ENV_NAMES`, `PORTER_DEFAULT_PORT`, `BERTH_LAUNCHER_SECRET_FILE`, `BERTH_POLICY_FILE`), so a renamed variable does not compile on one side only; stratus no longer exports `PORTER_PORT` and porter's `PORTER_DEFAULT_PORT` is menu's. The daemon's settings a porter passes through to a session are calypso's list (`@fnndsc/calypso/settings`: `OPERATOR_SETTINGS_ENV`, with the elevation door's names), so a new setting is not stripped. `@fnndsc/menu` exports `bytes_format`, which the DICOM readout and the image bar share; brasa no longer exports its own. In ARGUS every pane finds its template's parts with one finder (`pane_find`), and the roster, a feed's facts and the files pane share one compact size form.

Nothing is migrated. A setup that ran with an empty `PORTER_STATE_DIR`, or an empty or relative `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `XDG_CACHE_HOME` or `XDG_DATA_HOME`, kept its caches, records and porter state beside the working folder; it now reads and writes under the home (`~/.local/state/porter`, `~/.local/state/…`, `~/.cache/…`, `~/.config/…`) and finds none of what was left behind. Move those folders, or set the variables explicitly to absolute paths. A relative `PORTER_STATE_DIR` is still taken as given.
