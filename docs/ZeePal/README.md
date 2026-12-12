# ZeePal Fork

Custom fork of `pingdotgg/t3code` maintained on the `custom/stable` default branch.

## Customizations

- [MCP Listener, Policy & Dynamic Instructions](./mcp-listener-and-policy.md) — Dedicated bindable `/mcp` HTTP listener, default-deny `mcp-policy.json`, lineage/path hardening, and policy-filtered agent instructions.
- [Desktop & Web Customizations](./desktop-and-web.md) — Notify-only upstream update checker with 7-day snooze, terminal copy-on-selection & scroll-on-input (`settings.json`), terminal zoom toggle, and terminal/composer focus shortcuts.

## Branching & Upgrade Process

- `main`: clean mirror of `upstream/main` (never commit or force-push here).
- `custom/stable`: fork default branch, rebased onto upstream release tags (`vX.Y.Z`).

### Rebase onto a new upstream release

```sh
git fetch upstream --tags
git rebase --onto v0.1.15 v0.1.14 custom/stable
git push --force-with-lease origin custom/stable
```

### Sandboxed self-update via `pinhole-mcp`

Host-side git helpers live in [`.pinhole/`](../../.pinhole/manifest.yaml) (`git_fetch_upstream`, `git_rebase`, `git_rebase_step`) so sandboxed agents with read-only `.git` can fetch upstream tags, rebase `custom/stable` onto a stable release tag, and step through conflict resolution (`continue`/`skip`/`abort`). Promote changes from the host:

```sh
pinhole-mcp promote
```

## Build & Install

Local workstation provisioning (`~/git/ZeePal/workstation-kubuntu`) shallow-clones `custom/stable` and builds/installs locally:

```sh
git clone --depth 1 --branch custom/stable https://github.com/ZeePal/t3code.git
```
