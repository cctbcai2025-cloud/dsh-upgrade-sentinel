// dsh-upgrade-sentinel entry: applies the plan on every engine start (hot start), and runs the
// docs/registry watchdog weekly while the engine is alive.
import { runGuardian, applyPlan } from "./guardian.js";
import { runWatchdog } from "./watchdog.js";
import { readState, readPluginManifest, dshHome, listCompatLayer, listTranslations } from "./lib.js";
import { createSentinelUpdater, createCompanionUpdater } from "./updater.js";
import { existsSync, unlinkSync } from "node:fs";
import { decideAction, markPending, recordCheck, clearPending, buildBatchPlan, isPending } from "./lib/compat.js";
import { buildTranslation } from "./lib/permanent-compat.js";

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const name = "dsh-upgrade-sentinel";
const PKG_DIR = dirname(fileURLToPath(import.meta.url));
const inject = ["pluginManager"];

async function guardianRun(ctx, config, log) {
  const pm = ctx.get("pluginManager");
  try { await runGuardian({ ctx, pm, config, log }); } catch (err) { log?.error?.("upgrade-sentinel: guardian run failed", err); }
}


// Compatibility-layer-first: describe pending plugins and their decision.
function compatState(config) {
  const state = readState(config) || {};
  const pending = state.compatPending || {};
  const items = Object.entries(pending).map(([pkg, p]) => ({
    pkg, at: p.at, checks: p.checks || 0, lastVerdict: p.lastVerdict || null,
    decision: decideAction({ blocked: true, exempted: true, pending: true, verdictHistory: p.history || [] }),
  }));
  return {
    pending: items,
    count: items.length,
    // Plugins currently running under the compatibility layer (version exemption).
    compat: listCompatLayer(config),
    // Plugins with a generated permanent translation compatibility layer.
    translations: listTranslations(config),
  };
}
async function batchUpgrade(ctx, config, log) {
  const pm = ctx.get('pluginManager');
  const state = readState(config) || {};
  const plan = buildBatchPlan(state.plugins || {});
  log?.info?.('upgrade-sentinel: batch upgrade start, ' + plan.length + ' plugins (compat-first)');
  for (const item of plan) {
    try {
      if (item.compatFirst) {
        // Enter compatibility layer first, no forced restart; mark pending for next-start verification.
        const b = (await pm.listBundles()).find((x) => x.name === item.name);
        const runtime = b?.error?.incompatible?.[0]?.runtimeVersion || state.runtime;
        if (b && runtime && item.version) {
          await pm.setVersionExemption(item.name + '@' + item.version, runtime, true, true);
          markPending(state, item.name, { version: item.version, mode: 'compat-first' });
          log?.info?.('upgrade-sentinel: ' + item.name + ' -> compat layer (pending verify)');
        }
      }
    } catch (e) { log?.warn?.('upgrade-sentinel: batch ' + item.name + ': ' + (e?.message || e)); }
  }
  try { const { mkdirSync, writeFileSync } = await import('node:fs'); const { join } = await import('node:path'); const { dshHome } = await import('./lib.js');
    const dir = config?.stateDir || join(dshHome(), 'dsh-upgrade-sentinel'); mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'state.json'), JSON.stringify(state, null, 2));
  } catch {}
  log?.info?.('upgrade-sentinel: batch upgrade done');
  return plan;
}
// Authenticated owner-only route under Connection's Fetch registry.
function createSentinelRoute(updater, companion, ctx, config, log) {
  return {
    path: '/api/upgrade-sentinel', methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      if (request.method === 'GET') {
        const action = new URL(request.url).searchParams.get('action') || 'status';
        if (action === 'compat') return Response.json(compatState(config), { headers: { 'Cache-Control': 'no-store' } });
        if (!['status', 'check'].includes(action)) return Response.json({ error: 'Unknown action.' }, { status: 400 });
                if (action === 'check') return Response.json(await updater.check(), { headers: { 'Cache-Control': 'no-store' } });
        const status = updater.status();
        status.companion = companion ? companion.status() : null;
        Object.assign(status, compatState(config));
        return Response.json(status, { headers: { 'Cache-Control': 'no-store' } });
      }
      const trusted = request.headers.get('x-upgrade-sentinel') === '1'
        && request.headers.get('sec-fetch-site') !== 'cross-site';
      if (!trusted) return Response.json({ code: 'UI_REQUEST_REJECTED', error: 'Update request verification failed.' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
      const body = await request.json().catch(() => ({}));
      if (body.action === 'batch-upgrade') { void batchUpgrade(ctx, config, log); return Response.json({ started: true }, { headers: { 'Cache-Control': 'no-store' } }); }
      if (body.action === 'move-to-compat') {
        const profile = await (await pm.listBundles()).then((r) => Array.isArray(r) ? r : (r?.entries ?? r?.items ?? []));
        const moved = [];
        for (const b of profile) {
          if (b?.availability !== 'profile' || b.enabled === false) continue;
          const err = b.error || {};
          const isAbnormal = err?.code === 'incompatible-version' || err?.code === 'import-failed' || b.fiberPhase !== 'active' || b.error?.incompatible?.length > 0;
          if (!isAbnormal) continue;
          const installed = b.version;
          const runtime = err?.incompatible?.[0]?.runtimeVersion || null;
          if (!installed || !runtime) continue;
          try {
            const gr = await pm.setVersionExemption(`${b.name}@${installed}`, runtime, true, true);
            if (gr?.application === 'applied' || gr?.application === 'overridden') {
              moved.push({ pkg: b.name, version: installed, runtime });
              log?.info?.('upgrade-sentinel: move-to-compat ' + b.name + '@' + installed + ' -> ' + runtime);
            }
          } catch (e) { log?.warn?.('upgrade-sentinel: move-to-compat ' + b.name + ': ' + (e?.message || e)); }
        }
        return Response.json({ started: true, moved, count: moved.length }, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (body.action === 'auto-fix') {
        const report = await applyPlan({ pm, config, log, runWatchdogFirst: true });
        return Response.json({ started: true, ...report }, { headers: { 'Cache-Control': 'no-store' } });
      }
      if (body.action === 'translate') {
        const st = readState(config) || {};
        const runtime = st.runtime || '0.3.0-rc.2';
        const pkg = body.pkg || (st.compatPending && Object.keys(st.compatPending)[0]) || 'dsh-llm-kilo-gateway';
        const version = body.version || st.plugins?.[pkg] || '1.0.0';
        void buildTranslation({ ctx, pkg, version, manifest: readPluginManifest(pkg), to: runtime, config, log }).catch((e) => log?.warn?.('translate failed ' + e?.message));
        return Response.json({ started: true, pkg }, { headers: { 'Cache-Control': 'no-store' } });
      }
      for (const u of [updater, companion].filter(Boolean)) void u.update().catch(() => {});
      return Response.json(updater.status(), { headers: { 'Cache-Control': 'no-store' } });
    },
  };
}
export function apply(ctx, config) {
  const log = ctx.logger ?? { warn() {}, info() {}, error() {} };
  const updater = createSentinelUpdater(PKG_DIR, config, log);
  const companion = createCompanionUpdater(config, log); // dsh-go native companion; null when its checkout is absent
  const disposers = [];
  // Register lazily: apply() runs before Connection exists, and ctx.get('connection') is undefined there.
  try {
    ctx.inject(['connection'], (scope) => {
      const conn = scope.connection;
      if (conn?.fetch?.register) scope.effect(() => conn.fetch.register(createSentinelRoute(updater, companion, ctx, config, log)), 'upgrade-sentinel: /api/upgrade-sentinel');
    });
  } catch (e) { log?.warn?.('upgrade-sentinel: connection unavailable — ' + (e?.message || e)); }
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
  checker.unref?.();

  // Agent-facing tools for the new workflows.
  try {
    const tools = ctx.get('tools');
    const mk = (name, description, exec) => ctx.effect(() => tools.register({ name, description,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_a, v) => [{ type: 'text', text: JSON.stringify(v) }] },
      execute: async () => exec(),
    }));
    mk('sentinel_compat_status', 'List plugins in the compatibility layer and with a permanent translation layer, plus pending verification decisions.', () => compatState(config));
    mk('sentinel_batch_upgrade', 'Batch upgrade all profile plugins with compatibility-first ordering (exempt first, no forced restart).', () => batchUpgrade(ctx, config, log));
    mk('sentinel_auto_fix', 'Run auto-fix: update plugins with new releases, then move remaining abnormal plugins to compat layer.', () => applyPlan({ pm, config, log, runWatchdogFirst: true }));
  } catch { /* tools service unavailable on this host */ }
  // Watch dsh-go request markers (phone capsules -> host actions).
  try {
    const stDir = config?.stateDir || join(dshHome(), 'dsh-upgrade-sentinel');
    const poll = setInterval(() => {
      for (const [file, fn] of [['request-batch.json', () => batchUpgrade(ctx, config, log)],
        ['request-translate.json', async () => {
          const st = readState(config) || {}; const pkg = Object.keys(st.compatPending || {})[0] || 'dsh-llm-kilo-gateway';
          return buildTranslation({ ctx, pkg, version: st.plugins?.[pkg] || '1.0.0', manifest: readPluginManifest(pkg), to: st.runtime || '0.3.0-rc.2', config, log });
        }],
        ['request-auto-fix.json', async () => {
          const report = await applyPlan({ pm, config, log, runWatchdogFirst: true });
          log?.info?.('upgrade-sentinel: auto-fix from dsh-go, ' + report.actions.length + ' action(s)');
        }]]) {
        const fp = join(stDir, file);
        try { if (existsSync(fp)) { unlinkSync(fp); void fn().catch((e) => log?.warn?.('sentinel request ' + file + ': ' + e?.message)); } } catch {}
      }
    }, 4000);
    poll.unref?.();
  } catch {}
  // Background self-update: on startup and every checkIntervalDays, fast-forward the main
  // Cordis plugin AND the dsh-go companion from GitHub. One repo's failure never blocks the others.
  const selfUpdaters = [updater, companion].filter(Boolean);
  async function autoSelfUpdate() {
    if (config?.autoSelfUpdate === false) return;
    for (const u of selfUpdaters) {
      try { const r = await u.check(); if (r.updateAvailable) await u.update(); } catch { /* per-repo isolation */ }
    }
  }
  const autoMs = Math.max(6, Number(config?.checkIntervalDays ?? 7)) * 86400e3;
  const selfTimer = setTimeout(() => { void autoSelfUpdate(); }, 30000);
  const selfInterval = setInterval(() => { void autoSelfUpdate(); }, autoMs);

  return () => { clearTimeout(timer); clearInterval(checker); clearTimeout(selfTimer); clearInterval(selfInterval); disposers.forEach((d) => d?.()); };
}

export { inject, name };
