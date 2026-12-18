// dsh-upgrade-sentinel entry: applies the plan on every engine start (hot start), and runs the
// docs/registry watchdog weekly while the engine is alive.
import { runGuardian } from "./guardian.js";
import { runWatchdog } from "./watchdog.js";
import { readState } from "./lib.js";

const name = "dsh-upgrade-sentinel";
const inject = ["pluginManager", "llm?"];

async function guardianRun(ctx, config, log) {
  const pm = ctx.get("pluginManager");
  try { await runGuardian({ ctx, pm, config, log }); } catch (err) { log?.error?.("upgrade-sentinel: guardian run failed", err); }
}

export function apply(ctx, config) {
  const log = ctx.logger ?? { warn() {}, info() {}, error() {} };
  const pm = ctx.get("pluginManager");
  const delayMs = Math.max(0, Number(config?.startupDelayMs ?? 10000));
  const timer = setTimeout(() => {
    void guardianRun(pm, config, log);
  }, delayMs);

  const intervalHours = config?.checkIntervalDays ? Math.max(6, Math.round((config.checkIntervalDays * 24) / 24)) : 6;
  const checker = setInterval(() => {
    void (async () => {
      try {
        const state = readState(config);
        const last = state?.lastWatchdogAt || "1970-01-01T00:00:00Z";
        const dueMs = (config?.checkIntervalDays ?? 7) * 86400e3;
        if (Date.now() - new Date(last).getTime() < dueMs) return;
        const report = await runWatchdog(config).catch((e) => ({ notes: [`watchdog failed: ${e?.message || e}`] }));
        log.info?.(`upgrade-sentinel watchdog: target ${report.target ?? "none"}; warnings ${report.warnings?.length ?? 0}`);
      } catch { /* timer must never throw */ }
    })();
  }, intervalHours * 3600e3);

  return () => { clearTimeout(timer); clearInterval(checker); };
}

export { inject, name };