#!/usr/bin/env bash
# One nightly run, from a clone of its own: a new folder made for this run
# alone (mktemp, under ~/.cache/mise), origin cloned into it and checked out
# detached at origin/main, installed (`npm ci`) and built, and marked as the
# run's own (.git/mise-nightly-run, which scripts/smoke-nightly.sh asks for
# before it starts). The nightly runs there, and the folder is removed when
# the run ends, however it ends. No folder that was there before the run is
# checked out, cleaned or removed: an operator's checkout is never touched.
#
# A clone, install or build that fails is a ledger line and a failed run; the
# nightly's own status is the run's.
#
# Run by mise-smoke.service (installed beside it, see there). MISE_ORIGIN
# names the repository to clone (default: the public one) and
# MISE_NIGHTLY_PARENT the folder the run's own is made in; the tests set both.
set -uo pipefail
ORIGIN=${MISE_ORIGIN:-https://github.com/HARBOR-Medical-AI/mise.git}
PARENT=${MISE_NIGHTLY_PARENT:-${XDG_CACHE_HOME:-$HOME/.cache}/mise}
STATE=${SMOKE_STATE:-$HOME/.local/state/mise/smoke}
ledger="$STATE/ledger.txt"
day=$(date +%F)
umask 077
mkdir -p "$STATE" "$PARENT" || exit 1
RUN=$(mktemp -d "$PARENT/nightly.XXXXXX") || { echo "$day  not started: no folder of the run's own could be made under $PARENT" | tee -a "$ledger"; exit 1; }

# Removes the folder this run made, and nothing else: the one mktemp named, checked to be that before it goes.
run_remove() {
  case "$RUN" in "$PARENT"/nightly.??????) rm -rf -- "$RUN" ;; *) echo "$day  the run's clone was not removed: $RUN is not a folder the run made" | tee -a "$ledger" ;; esac
}
trap run_remove EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

CLONE="$RUN/mise"
log="$STATE/$day-$(date +%H%M)-clone.log"
# The clone, at origin/main, detached; the mark that it is this run's own; the install and the build.
clone_prepare() {
  git clone --quiet --no-checkout -- "$ORIGIN" "$CLONE" \
    && git -C "$CLONE" -c advice.detachedHead=false checkout --quiet --detach origin/main \
    && (cd "$CLONE" && pwd) > "$CLONE/.git/mise-nightly-run" \
    && (cd "$CLONE" && npm ci && npm run build)
}
clone_prepare > "$log" 2>&1 || { echo "$day  not started: a fresh clone of origin/main could not be made, installed or built (see $log)" | tee -a "$ledger"; exit 1; }
bash "$CLONE/scripts/smoke-nightly.sh"
