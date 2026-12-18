# dsh-upgrade-sentinel

Hot-restore guardian for DeepSeek Harness. Keeps a profile's plugin set alive across DSH upgrades instead of letting version gates silently skip plugins.

## What it does

- **Weekly watchdog** — reads the official DSH release channel (npm dist-tags + versions) and the available per-stage upgrade guides, then classifies every installed profile plugin for the newest target version. The analysis is read-only and is written to `$DSH_HOME/dsh-upgrade-sentinel/plan.json`.
- **Startup guardian** — about 10 seconds after every engine start, applies the plan:
  - `ok` — no action.
  - `update-available` — installs the newer compatible release; restores the old one if the install fails.
  - `compat-layer` — grants an exact-version exemption so the plugin keeps running in the compatibility layer until an update lands.
  - `incompatible` — stops the bundle when a static import scan finds removed/renamed DSH surfaces it imports.
  - `conflict` — two bundles claiming the same row id are parked in the compatibility layer and recorded for analysis.
  - `import-failed` — entry inactive at the last start; the guardian retries newer releases on the next boot.
- **Stale warnings** — plugins left in the compatibility layer for `warnAfterDays` (default 14) are reported in the state file and log.

## Install

Add this repository as a local/plugin bundle in DSH (Plugins → Add plugin → this directory), or install with `plugin_manager({ action: "install_bundle", target: "<this repo URL>" })`.

## Manual / scheduled run

```sh
node watchdog-cli.mjs [--force] [--version X.Y.Z]
```

The repo also ships a weekly scheduled task that runs this command every Sunday 09:00 (Asia/Taipei).

## Config (row `config`)

| key | default | meaning |
|---|---|---|
| `registry` | npmmirror | npm registry used for release checks |
| `stateDir` | `$DSH_HOME/dsh-upgrade-sentinel` | where `state.json` / `plan.json` live |
| `autoUpdate` | true | try newer releases before exempting |
| `autoExempt` | true | grant exact-version exemptions |
| `maxExemptionsPerRun` | 50 | safety budget per run |
| `warnAfterDays` | 14 | warn when a compat-layer plugin has no update |
| `checkIntervalDays` | 7 | watchdog cadence while the engine is alive |

## Safety

Version exemptions are a risk acceptance, not a fix: a forced version can crash if the runtime API changed. Every decision, with its reason, is auditable in `plan.json` and `state.json`.

## License

MIT
