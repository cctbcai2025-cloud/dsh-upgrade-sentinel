#!/usr/bin/env node
// Standalone watchdog runner: `node watchdog-cli.mjs [--version X] [--force]`.
// Used by the weekly schedule task and by manual "I see an update" triggers. The analysis
// is read-only; mutations are applied by the guardian on the next engine start.
process.env.DSH_HOME ??= "/root/.dsh";
process.env.DSH_PROFILE_DIR ??= "/root/.dsh/profiles/web";
const { runWatchdog } = await import("./watchdog.js");
const { savePlan } = await import("./lib.js");

const args = process.argv.slice(2);
const force = args.includes("--force");
const vi = args.indexOf("--version");
const manualTarget = vi >= 0 ? args[vi + 1] : null;
const config = { registry: undefined, stateDir: undefined };

let report;
// target override runs the full classification for a manually discovered version even when the registry has no newer dist-tag yet.
report = await runWatchdog(config, { force, target: manualTarget });
if (manualTarget) report.notes.push(`manual target ${manualTarget}`);

console.log(JSON.stringify({ target: report.target ?? null, warnings: report.warnings, notes: report.notes, classes: report.classes }, null, 1));
