#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=_common.sh
source "${SCRIPT_DIR}/_common.sh"

main() {
    if [[ $# -gt 0 ]]; then
        echo "ERROR: unexpected argument '$1'" >&2
        exit 1
    fi
    require_git_repo

    git_ws fetch --prune --tags upstream

    echo "--- Latest stable tags ---"
    git_ws tag -l 'v[0-9]*.[0-9]*.[0-9]*' --sort=-v:refname \
        | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' \
        | head -n 5 || true

    echo "--- Current HEAD ---"
    git_ws log -1 --oneline --decorate
}

main "$@"
