# ZeePal Fork

Custom fork of `pingdotgg/t3code` maintained on the `custom/stable` default branch.

## Customizations

- [MCP Listener & Policy](./mcp-listener-and-policy.md) — Dedicated bindable `/mcp` HTTP listener, default-deny `mcp-policy.json`, and lineage/path hardening.
- [Desktop & Web Customizations](./desktop-and-web.md) — Terminal copy-on-selection and terminal/composer focus shortcuts.

## Branching & Upgrade Process

- `main`: clean mirror of `upstream/main` (never commit or force-push here).
- `custom/stable`: fork default branch, rebased onto upstream release tags (`vX.Y.Z`).

### Rebase onto a new upstream release

```sh
git fetch upstream --tags
git rebase --onto v0.1.14 v0.1.13 custom/stable
git push --force-with-lease origin custom/stable
```

## Build & Install

Local workstation provisioning (`~/git/ZeePal/workstation-kubuntu`) shallow-clones `custom/stable` and builds/installs locally:

```sh
git clone --depth 1 --branch custom/stable https://github.com/ZeePal/t3code.git
```
