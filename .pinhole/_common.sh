#!/usr/bin/env bash
# Shared git safety helpers for .pinhole scripts.

readonly WORKSPACE="${ZP_PINHOLE_WORKSPACE:?ZP_PINHOLE_WORKSPACE must be set}"

git_ws() {
    git -C "$WORKSPACE" "$@"
}

require_git_repo() {
    if ! command -v git >/dev/null 2>&1; then
        echo "ERROR: git not found in PATH" >&2
        exit 1
    fi
    if ! git_ws rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        echo "ERROR: '${WORKSPACE}' is not a git worktree" >&2
        exit 1
    fi
}

is_rebase_in_progress() {
    local git_dir
    git_dir="$(git_ws rev-parse --git-dir)"
    if [[ "$git_dir" != /* ]]; then
        git_dir="${WORKSPACE}/${git_dir}"
    fi
    [[ -d "${git_dir}/rebase-merge" || -d "${git_dir}/rebase-apply" ]]
}

require_non_main_branch() {
    local branch
    branch="$(git_ws symbolic-ref --quiet --short HEAD || true)"
    if [[ -z "$branch" ]]; then
        echo "ERROR: HEAD is detached; checkout a branch first" >&2
        exit 1
    fi
    if [[ "$branch" == "main" ]]; then
        echo "ERROR: refusing to mutate 'main' (clean upstream mirror)" >&2
        exit 1
    fi
    printf '%s\n' "$branch"
}

validate_rel_paths() {
    local ws_real rel seg cur resolved
    ws_real="$(realpath -e "$WORKSPACE")"
    for rel in "$@"; do
        if [[ -z "$rel" || "$rel" == /* ]]; then
            echo "ERROR: path '${rel}' must be relative" >&2
            exit 1
        fi
        if [[ "$rel" =~ (^|/)\.\.(/|$) || "$rel" =~ (^|/)\.git(/|$) ]]; then
            echo "ERROR: disallowed path '${rel}'" >&2
            exit 1
        fi
        cur="$ws_real"
        IFS='/' read -r -a parts <<< "$rel"
        for seg in "${parts[@]}"; do
            [[ -z "$seg" || "$seg" == "." ]] && continue
            cur="${cur}/${seg}"
            if [[ -L "$cur" ]]; then
                echo "ERROR: refusing to traverse symlink '${rel}'" >&2
                exit 1
            fi
        done
        resolved="$(realpath -m -- "${ws_real}/${rel}")"
        if [[ "$resolved" != "${ws_real}/"* ]]; then
            echo "ERROR: path '${rel}' escapes workspace" >&2
            exit 1
        fi
    done
}

print_rebase_conflicts() {
    local conflicts
    conflicts="$(git_ws diff --name-only --diff-filter=U || true)"
    if [[ -n "$conflicts" ]]; then
        echo "--- Conflicted files ---"
        printf '%s\n' "$conflicts"
    fi
    echo "Resolve conflicts, then call git_rebase_step(action=continue, stage=[...])."
}
