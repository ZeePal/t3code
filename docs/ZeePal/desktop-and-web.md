# Desktop & Web Customizations

## Notify-Only Upstream Update Checker

Locally built fork packages omit `app-update.yml` (no publish feed), which normally disables Electron's auto-updater.

- In packaged fork builds without an update feed (when updates are not disabled by policy or `T3CODE_DISABLE_AUTO_UPDATE`), `DesktopUpdates` runs in `notifyOnly` mode.
- Polls `https://api.github.com/repos/pingdotgg/t3code/releases/latest` on startup and every 4 hours, comparing semver against the base `major.minor.patch` of stable-track fork versions (e.g. `0.1.14-zeepal` matches `0.1.14`).
- Never downloads or installs upstream binaries; clicking opens the GitHub release page so the fork can be rebased and rebuilt.
- Includes a **Remind in 7 days** snooze (persisted as `updateSnoozedUntil` in desktop settings) with **Unsnooze** available in Settings → About.

## Terminal Customizations

- **Copy on selection (`terminalCopyOnSelection`)**: Ghostty terminal setting to copy selected text to clipboard automatically. Persisted in `settings.json` (`ServerSettings`), defaults to `false`.
- **Scroll to bottom on input (`terminalScrollOnInput`)**: Ghostty terminal setting to snap back to the bottom of scrollback when typing or pasting while scrolled up. Persisted in `settings.json` (`ServerSettings`), defaults to `false`.
- **Terminal zoom (`terminal.toggleZoom`)**: Toggles the bottom terminal drawer between an 80% zoomed height (capped to keep the composer and header visible) and its previous/default height. Bound by default to `mod+alt+z`, with a toolbar toggle button and customizable keybinding in Settings. Pressing `mod+alt+z` while the terminal drawer is closed opens and focuses the drawer in zoomed mode. Dragging the resize handle exits zoom and saves the dragged height.
- **Focus shortcuts**: Added `terminal.focus` and `composer.focus` keybinding commands with Settings labels.

## Dev Environment & Refresh

- **`dev:desktop` home layout**: Outside a linked worktree (and without `--home-dir`/`T3CODE_HOME`), `vp run dev:desktop` defaults `T3CODE_HOME` to `~/.t3/dev`, placing runtime state in `~/.t3/dev/userdata/` to mirror release `~/.t3/userdata/` subfolder layout.
- **`vp run refresh-dev-env`**: Runs `migrate-dev-db` against `~/.t3/dev` (or `--base-dir`) and copies `settings.json`, `client-settings.json`, `keybindings.json`, and `mcp-policy.json` from `~/.t3/userdata/` into `<base-dir>/userdata/` as isolated files (refuses to target `~/.t3`). When copying `mcp-policy.json`, bumps `listener.port` and `listener.advertiseUrl`'s port by `+1` (e.g. `4100` → `4101`), rewrites `allowedWorktreeRoots` under `~/.t3` to `~/.t3/dev/...`, and migrates legacy `restrictThreadAccessToLineage` to `restrictThreadAccessToGroup`.
