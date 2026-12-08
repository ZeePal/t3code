#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=_common.sh
source "${SCRIPT_DIR}/_common.sh"

ACTION=""
STAGE=()
STAGE_ALL=false

parse_args() {
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --action)
                [[ $# -ge 2 ]] || { echo "ERROR: --action requires a value" >&2; exit 1; }
                ACTION="$2"
                shift 2
                ;;
            --action=*)
                ACTION="${1#--action=}"
                shift
                ;;
            --stage)
                [[ $# -ge 2 ]] || { echo "ERROR: --stage requires a value" >&2; exit 1; }
                STAGE+=("$2")
                shift 2
                ;;
            --stage=*)
                STAGE+=("${1#--stage=}")
                shift
                ;;
            --stage-all|--stage-all=true)
                STAGE_ALL=true
                shift
                ;;
            --stage-all=false)
                STAGE_ALL=false
                shift
                ;;
            *)
                echo "ERROR: unknown argument '$1'" >&2
                exit 1
                ;;
        esac
    done
}

main() {
    parse_args "$@"
    require_git_repo

    if ! is_rebase_in_progress; then
        echo "ERROR: no rebase in progress" >&2
        exit 1
    fi

    if [[ "$ACTION" != "continue" && ( ${#STAGE[@]} -gt 0 || "$STAGE_ALL" == true ) ]]; then
        echo "ERROR: --stage and --stage-all are only valid with --action continue" >&2
        exit 1
    fi

    if [[ "$STAGE_ALL" == true && ${#STAGE[@]} -gt 0 ]]; then
        echo "ERROR: specify either --stage or --stage-all, not both" >&2
        exit 1
    fi

    case "$ACTION" in
        continue)
            if [[ "$STAGE_ALL" == true ]]; then
                git_ws add -u
            elif [[ ${#STAGE[@]} -gt 0 ]]; then
                validate_rel_paths "${STAGE[@]}"
                git_ws add -A -- "${STAGE[@]}"
            fi
            if GIT_EDITOR=true git_ws rebase --continue; then
                echo "Rebase complete."
                git_ws log --oneline -n 10
                return 0
            fi
            if is_rebase_in_progress; then
                print_rebase_conflicts
            fi
            exit 1
            ;;
        skip)
            if GIT_EDITOR=true git_ws rebase --skip; then
                echo "Rebase complete."
                git_ws log --oneline -n 10
                return 0
            fi
            if is_rebase_in_progress; then
                print_rebase_conflicts
            fi
            exit 1
            ;;
        abort)
            git_ws rebase --abort
            echo "Rebase aborted."
            git_ws log -1 --oneline --decorate
            ;;
        *)
            echo "ERROR: invalid action '${ACTION}' (expected continue, skip, or abort)" >&2
            exit 1
            ;;
    esac
}

main "$@"
