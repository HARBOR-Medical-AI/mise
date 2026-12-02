#!/usr/bin/env bash
# `make verify-npm` against a stand-in npm: every version as published
# passes; one that differs, one whose lookup fails and one the registry
# answers with nothing each fail it.
#
# The stand-in is first on PATH and answers `npm view <name> version` from a
# registry file this script writes; nothing reaches the real registry and
# nothing is published. The published workspaces are the tree's own.
#
# Every folder it makes is new, under ${TMPDIR:-/tmp}, and is left there: this
# script deletes nothing.
#
# Run: bash scripts/verify-npm.test.sh   (exits 1 when any case fails)
set -uo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
WORK=$(mktemp -d "${TMPDIR:-/tmp}/verify-npm-test.XXXXXX")
BIN="$WORK/bin"
mkdir -p "$BIN"
failed_cases=0
cases=0

# The stand-in npm: `npm view <name> version` prints the version the registry
# file holds for <name>, a line "<name> <version>"; a name it does not hold is
# a failed lookup (npm's E404), and one held as "-" is answered with nothing.
cat > "$BIN/npm" <<'EOF'
#!/usr/bin/env bash
[ "$1" = view ] && [ "$3" = version ] || { echo "stand-in npm: not asked a view of a version: $*" >&2; exit 2; }
line=$(grep -F -- "$2 " "$REGISTRY" | head -n 1)
[ -n "$line" ] || { echo "npm error 404 Not Found - $2" >&2; exit 1; }
served=${line#* }
[ "$served" = - ] || echo "$served"
EOF
chmod +x "$BIN/npm"

listed=$(node "$ROOT/scripts/published-workspaces.mjs") || { echo "verify-npm.test: the published workspaces could not be listed"; exit 1; }
first=$(printf '%s\n' "$listed" | head -n 1 | awk '{ print $2 }')
first_version=$(printf '%s\n' "$listed" | head -n 1 | awk '{ print $3 }')

# Writes a registry file in which every package is as published, then changes
# the first package's line as asked: "same", "other", "absent" or "empty".
registry_write() {
  local file="$WORK/registry.$1"
  printf '%s\n' "$listed" | while read -r dir name version; do
    if [ "$name" != "$first" ] || [ "$1" = same ]; then echo "$name $version"
    elif [ "$1" = other ]; then echo "$name 0.0.0-not-it"
    elif [ "$1" = empty ]; then echo "$name -"
    fi
  done > "$file"
  echo "$file"
}

# Runs the target against a registry and holds its exit status to the one expected, and the first package's
# line to what it must say: its name, the local version, the version npm served (or "?") and the verdict.
case_run() {
  local label=$1 kind=$2 want=$3 served=$4 verdict=$5 said status line
  cases=$((cases + 1))
  said=$(REGISTRY=$(registry_write "$kind") PATH="$BIN:$PATH" make -s -C "$ROOT" verify-npm 2>&1)
  status=$?
  line=$(printf '%s\n' "$said" | grep -F -- "$first " | head -n 1 | tr -s ' ')
  if { { [ "$want" = pass ] && [ "$status" -eq 0 ]; } || { [ "$want" = fail ] && [ "$status" -ne 0 ]; }; } \
    && [ "$line" = "$first local $first_version npm $served $verdict" ]; then
    echo "  ok    $label"
  else
    echo "  FAIL  $label (exit $status)"
    printf '%s\n' "$said" | sed 's/^/        /'
    failed_cases=$((failed_cases + 1))
  fi
}

case_run 'every package as published passes' same pass "$first_version" ok
case_run "a version that differs ($first) fails" other fail 0.0.0-not-it MISMATCH
case_run "a failed lookup ($first) fails" absent fail '?' 'LOOKUP FAILED'
case_run "a lookup answered with nothing ($first) fails" empty fail '?' 'LOOKUP FAILED'

echo "verify-npm.test: $((cases - failed_cases))/$cases cases passed"
[ "$failed_cases" -eq 0 ]
