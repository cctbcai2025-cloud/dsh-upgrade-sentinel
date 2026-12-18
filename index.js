// dsh-upgrade-sentinel entry: applies the plan on every engine start (hot start), and runs the
// docs/registry watchdog weekly while the engine is alive.
import { runGuardian } from "./guardian.js";
import { runWatchdog } from "./watchdog.js";
import { readState } from "./lib.js";
import { createSentinelUpdater } from "./updater.js";

import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const name = "dsh-upgrade-sentinel";
const PKG_DIR = dirname(fileURLToPath(import.meta.url));
const inject = ["pluginManager"];

async function guardianRun(ctx, config, log) {
  const pm = ctx.get("pluginManager");
  try { await runGuardian({ ctx, pm, config, log }); } catch (err) { log?.error?.("upgrade-sentinel: guardian run failed", err); }
}


// Authenticated owner-only route under Connection's Fetch registry.
function createSentinelRoute(updater) {
  return {
    path: '/api/upgrade-sentinel', methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.method === 'GET') {
        const action = new URL(request.url).searchParams.get('action') || 'status';
        if (!['status', 'check'].includes(action)) return Response.json({ error: 'Unknown action.' }, { status: 400 });
        return Response.json(action === 'check' ? await updater.check() : updater.status(), { headers: { 'Cache-Control': 'no-store' } });
      }
      const trusted = request.headers.get('x-upgrade-sentinel') === '1'
        && request.headers.get('sec-fetch-site') !== 'cross-site';
      if (!trusted) return Response.json({ code: 'UI_REQUEST_REJECTED', error: 'Update request verification failed.' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
      void updater.update().catch(() => {});
      return Response.json(updater.status(), { headers: { 'Cache-Control': 'no-store' } });
    },
  };
}
export function apply(ctx, config) {
  const log = ctx.logger ?? { warn() {}, info() {}, error() {} };
  const updater = createSentinelUpdater(PKG_DIR, config, log);
  const disposers = [];
  try { const conn = ctx.get('connection'); if (conn?.fetch?.register) disposers.push(conn.fetch.register(createSentinelRoute(updater))); } catch { /* no connection service on this host */ }
  const pm = ctx.get("pluginManager");
  const delayMs = Math.max(0, Number(config?.startupDelayMs ?? 10000));
  const timer = setTimeout(() => {
    void guardianRun(ctx, config, log);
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

  // Background self-update: check GitHub on startup and every checkIntervalDays.
  const autoMs = Math.max(6, Number(config?.checkIntervalDays ?? 7)) * 86400e3;
  const selfTimer = setTimeout(() => {
    void (async () => {
      try { const r = await updater.check(); if (r.updateAvailable && config?.autoSelfUpdate !== false) await updater.update(); } catch { /* never throw in timer */ }
    })();
  }, 30000);
  const selfInterval = setInterval(() => {
    void (async () => {
      try { const r = await updater.check(); if (r.updateAvailable && config?.autoSelfUpdate !== false) await updater.update(); } catch { /* never throw */ }
    })();
  }, autoMs);

  return () => { clearTimeout(timer); clearInterval(checker); clearTimeout(selfTimer); clearInterval(selfInterval); disposers.forEach((d) => d?.()); };
}

export { inject, name };