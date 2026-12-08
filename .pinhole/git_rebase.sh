#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=_common.sh
source "${SCRIPT_DIR}/_common.sh"

ONTO=""
OLD_BASE=""

parse_args() {
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --onto)
                [[ $# -ge 2 ]] || { echo "ERROR: --onto requires a value" >&2; exit 1; }
                ONTO="$2"
                shift 2
                ;;
            --onto=*)
                ONTO="${1#--onto=}"
                shift
                ;;
            --old-base)
                [[ $# -ge 2 ]] || { echo "ERROR: --old-base requires a value" >&2; exit 1; }
                OLD_BASE="$2"
                shift 2
                ;;
            --old-base=*)
                OLD_BASE="${1#--old-base=}"
                shift
                ;;
            *)
                echo "ERROR: unknown argument '$1'" >&2
                exit 1
                ;;
        esac
    done
}

verify_commit_ref() {
    local label="$1"
    local ref="$2"
    if [[ ! "$ref" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
        echo "ERROR: ${label} ref '${ref}' must be a stable tag (vX.Y.Z)" >&2
        exit 1
    fi
    if ! git_ws rev-parse --verify --quiet "${ref}^{commit}" >/dev/null; then
        echo "ERROR: ${label} ref '${ref}' not found (run git_fetch_upstream first)" >&2
        exit 1
    fi
}

main() {
    parse_args "$@"
    require_git_repo

    if [[ -z "$ONTO" ]]; then
        echo "ERROR: --onto is required" >&2
        exit 1
    fi

    if is_rebase_in_progress; then
        echo "ERROR: rebase already in progress; use git_rebase_step" >&2
        exit 1
    fi

    local branch
    branch="$(require_non_main_branch)"

    if [[ -n "$(git_ws status --porcelain)" ]]; then
        echo "ERROR: working tree is dirty; commit or clean changes before rebasing" >&2
        exit 1
    fi

    verify_commit_ref "onto" "$ONTO"

    local rebase_args=(rebase)
    if [[ -n "$OLD_BASE" ]]; then
        verify_commit_ref "old_base" "$OLD_BASE"
        rebase_args+=(--onto "$ONTO" "$OLD_BASE")
    else
        rebase_args+=("$ONTO")
    fi

    if GIT_EDITOR=true git_ws "${rebase_args[@]}"; then
        echo "Rebase complete on '${branch}'."
        git_ws log --oneline -n 10
        return 0
    fi

    if is_rebase_in_progress; then
        print_rebase_conflicts
    fi
    exit 1
}

main "$@"
