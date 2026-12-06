# Desktop & Web Customizations

## Notify-Only Upstream Update Checker

Locally built fork packages omit `app-update.yml` (no publish feed), which normally disables Electron's auto-updater.

- In packaged fork builds without an update feed (when updates are not disabled by policy or `T3CODE_DISABLE_AUTO_UPDATE`), `DesktopUpdates` runs in `notifyOnly` mode.
- Polls `https://api.github.com/repos/pingdotgg/t3code/releases/latest` on startup and every 4 hours, comparing semver against the base `major.minor.patch` of stable-track fork versions (e.g. `0.1.14-zeepal` matches `0.1.14`).
- Never downloads or installs upstream binaries; clicking opens the GitHub release page so the fork can be rebased and rebuilt.
- Includes a **Remind in 7 days** snooze (persisted as `updateSnoozedUntil` in desktop settings) with **Unsnooze** available in Settings → About.

## Terminal Copy-on-Selection & Focus Shortcuts

- **Copy on selection**: Ghostty terminal setting to copy selected text to clipboard automatically.
- **Focus shortcuts**: Added `terminal.focus` and `composer.focus` keybinding commands with Settings labels.
