# Hot restore guardian

Two mechanisms:

1. **Weekly watchdog** (`watchdog.js`): reads the official DSH release channel (npm dist-tags + versions) and the per-stage upgrade guides (installed docs, upstream repo), classifies every installed profile plugin for the newest target version, and writes `$DSH_HOME/dsh-upgrade-sentinel/plan.json`. It is read-only; it never changes plugins.
2. **Startup guardian** (`guardian.js`): about 10 s after every engine start, applies the plan. It also runs a legacy repair if no plan matches the current runtime.

## Classes and actions

- `ok` — gate accepts the target; no action.
- `update-available` — author published a newer release accepting the target; it is installed (old version restored if the install fails).
- `compat-layer` — gate rejects the target with no changed-surface evidence; exact-version exemption keeps the plugin running in the compatibility layer until an update lands.
- `incompatible` — static import scan found imports of removed/renamed surfaces; the bundle is stopped (`setBundleEnabled(name, false)`).
- `conflict` — two bundles declare the same row id; both are placed in the compatibility layer and recorded for analysis.
- `import-failed` — entry was inactive at the last start; the guardian tries newer releases next boot.

When a compat-layer/incompatible plugin has no update for `warnAfterDays` (default 14), a warning is written to the plan and surfaced in the guardian log and state file.

Manual trigger: `node watchdog-cli.mjs [--force] [--version X.Y.Z]` from the plugin directory (or DSH's scheduled task).

Config keys: `registry`, `stateDir`, `autoUpdate`, `autoExempt`, `maxExemptionsPerRun`, `warnAfterDays`, `checkIntervalDays` (default 7).

Exemptions are a risk acceptance, not a fix: a forced version can crash when the runtime's API changed. Every decision, with its reason, is auditable in `plan.json` and `state.json`.
