// dsh-upgrade-sentinel guardian (startup): applies the watchdog plan to the running profile.
// Classes: ok / update-available / compat-layer (exemption) / incompatible (stop use) /
// conflict (compat layer + analysis record). Without a usable plan, falls back to the
// legacy repair loop (try newer releases, else exempt).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { dshHome, registryCandidates } from "./lib.js";
import { ensureFreeModel } from "./lib/autoinstall.js";
import { decideAction, markPending, recordCheck, isPending } from "./lib/compat.js";
import { buildTranslation } from "./lib/permanent-compat.js";

const INSTALL_OK = new Set(["applied", "restart-required", "overridden"]);
const ok = (r) => r && INSTALL_OK.has(r.application);

export async function runGuardian({ ctx, pm, config, log }) {
  const stateDir = config?.stateDir || join(dshHome(), "dsh-upgrade-sentinel");
  const statePath = join(stateDir, "state.json");
  const report = { at: new Date().toISOString(), runtime: null, actions: [], warnings: [], notes: [] };

  let listed = [];
  try {
    const r = await pm.listBundles();
    listed = Array.isArray(r) ? r : (r?.entries ?? r?.items ?? []);
  } catch (e) { report.notes.push(`bundle list unavailable: ${e?.message || e}`); }
  const profile = listed.filter((b) => b?.availability === "profile" && b.enabled !== false && b.name);
  const runtimeOf = () => {
    for (const b of profile) { const rt = b.error?.incompatible?.[0]?.runtimeVersion; if (rt) return rt; }
    return null;
  };
  let runtime = runtimeOf();
  if (!runtime) {
    try { const { runtimeVersion } = await import("./watchdog.js"); runtime = runtimeVersion(); } catch { /* unknown */ }
  }
  report.runtime = runtime;

  const plan = await (await import("./lib.js")).readPlan(config);
  const planForUs = plan && plan.target && (!runtime || plan.target === runtime || plan.target === "any");

  if (planForUs && plan.plugins && Object.keys(plan.plugins).length > 0) {
    let exemptLeft = config?.maxExemptionsPerRun ?? 50;
    for (const [name, entry] of Object.entries(plan.plugins)) {
      const b = profile.find((x) => x.name === name);
      if (!b) { report.notes.push(`${name}: no longer in profile; plan entry skipped`); continue; }
      const installed = b.version ?? entry.installedVersion;
      if (entry.plan === "none") {
        continue;
      } else if (entry.plan.startsWith("update:")) {
        const v = entry.plan.slice(7);
        let r = "skipped";
        if (config?.autoUpdate !== false) r = await tryUpdate(pm, name, installed, v, report);
        if (r === "updated") { report.actions.push({ op: "updated", pkg: name, from: installed, to: v }); continue; }
        if (config?.autoExempt !== false && exemptLeft-- > 0 && await grantExempt(pm, name, installed, runtime, report)) { report.actions.push({ op: "exempted", pkg: name, version: installed, reason: `update ${v} failed` }); continue; }
        report.notes.push(`${name}: update and exemption both failed; left blocked`);
      } else if (entry.plan === "exempt") {
        if (config?.autoExempt !== false && exemptLeft-- > 0) { const r = await grantExempt(pm, name, installed, runtime, report); report.actions.push({ op: "exempted", pkg: name, version: installed, reason: entry.class }); }
        else report.notes.push(`${name}: exemption budget exhausted`);
      } else if (entry.plan === "disable") {
        try { const r = await pm.setBundleEnabled(name, false); if (ok(r)) { report.actions.push({ op: "disabled", pkg: name, version: installed, reason: entry.reasons?.join("; ") || "incompatible" }); } else report.notes.push(`${name}: disable reported ${r?.application}`); } catch (e) { report.notes.push(`disable ${name}: ${e?.message || e}`); }
      } else if (entry.plan === "conflict-analyze") {
        if (exemptLeft-- > 0) await grantExempt(pm, name, installed, runtime, report);
        report.actions.push({ op: "conflict-to-compat-layer", pkg: name, version: installed, reason: entry.reasons?.join("; ") });
        // Compatibility-first: mark pending, verify next start; build translation silently after repeated failures.
        markPending(report, name, { version: installed, mode: 'conflict' });
        recordCheck(report, name, 'fail');
        const dec = decideAction({ blocked: true, exempted: true, pending: true, verdictHistory: Array.from({ length: report.compatPending?.[name]?.checks || 0 }, () => 'fail') });
        if (dec.action === 'translate') {
          void buildTranslation({ ctx, pkg: name, version: installed, manifest: (await import('./lib.js')).readPluginManifest(name), to: runtime || '0.3.0-rc.2', config, log }).catch((e) => report.notes.push('translate ' + name + ': ' + (e?.message || e)));
          report.actions.push({ op: 'translation-build-queued', pkg: name, reason: dec.reason });
        }
      }
    }
    for (const w of plan.warnings || []) report.warnings.push(w);
  } else {
    // No usable plan for this runtime: legacy repair (blocked -> update or exempt; import-failed -> update).
    await legacyRepair(pm, profile, runtime, config, report);
  }

  for (const w of report.warnings) log?.error?.(`upgrade-sentinel warning: ${w}`);

  // Free-model integration: ensure the preferred free model is present, then narrate with it.
  let freeModel = null;
  try { freeModel = await ensureFreeModel(pm, config, log); report.freeModel = freeModel; } catch (e) { report.notes.push(`free-model check: ${e?.message || e}`); }
  let llmSvc = null;
  try { llmSvc = ctx?.get?.('llm') || ctx?.llm || null; } catch { /* no llm service */ }
  if (llmSvc && config?.llmNarration !== false) {
    try {
      const { narrate, narrationPrompt } = await import("./lib/llm.js");
      const result = await narrate({ llm: llmSvc }, narrationPrompt(report), config, log);
      if (result) { report.narration = result.text; report.narrationBy = `${result.provider}/${result.model ?? 'default'}`; log?.info?.(`upgrade-sentinel: narrated by ${report.narrationBy}`); }
    } catch (e) { report.notes.push(`narration skipped: ${e?.message || e}`); }
  }

  const state = {
    at: report.at, runtime, statePath,
    plugins: Object.fromEntries(profile.map((b) => [b.name, b.version])),
    actions: report.actions, warnings: report.warnings, notes: report.notes,
    narration: report.narration || null, narrationBy: report.narrationBy || null, freeModel: freeModel || null,
    compatPending: report.compatPending || null,
    lastWatchdogAt: plan?.generatedAt || null,
  };
  try { mkdirSync(stateDir, { recursive: true }); writeFileSync(statePath, JSON.stringify(state, null, 2)); } catch (e) { report.notes.push(`state write failed: ${e?.message || e}`); }
  log?.info?.(`upgrade-sentinel: runtime ${runtime}; ${report.actions.length} action(s) [${report.actions.map((a) => a.op).join(", ") || "none"}]; ${report.warnings.length} warning(s)`);
  return report;
}

export async function applyPlan({ pm, config, log, runWatchdogFirst = false }) {
  const report = { at: new Date().toISOString(), actions: [], warnings: [], notes: [] };

  if (runWatchdogFirst) {
    try {
      const { runWatchdog } = await import("./watchdog.js");
      await runWatchdog(config);
    } catch (e) { report.notes.push(`watchdog pre-check: ${e?.message || e}`); }
  }

  const plan = readPlan(config);
  if (!plan || !plan.plugins || Object.keys(plan.plugins).length === 0) {
    report.notes.push("no usable plan; run watchdog first");
    return report;
  }

  // Determine runtime version from bundle errors or watchdog.
  let runtime = null;
  try {
    const listed = await pm.listBundles();
    const profile = Array.isArray(listed) ? listed : (listed?.entries ?? listed?.items ?? []);
    for (const b of profile) {
      const rt = b.error?.incompatible?.[0]?.runtimeVersion;
      if (rt) { runtime = rt; break; }
    }
  } catch {}
  if (!runtime) {
    try { const { runtimeVersion } = await import("./watchdog.js"); runtime = runtimeVersion(); } catch { /* unknown */ }
  }

  let exemptLeft = config?.maxExemptionsPerRun ?? 50;
  const listed = await pm.listBundles();
  const profile = Array.isArray(listed) ? listed : (listed?.entries ?? listed?.items ?? []);

  for (const [name, entry] of Object.entries(plan.plugins)) {
    const b = profile.find((x) => x.name === name);
    if (!b) continue;
    const installed = b.version ?? entry.installedVersion;
    if (entry.plan === "none" || entry.class === "ok") continue;

    if (entry.plan.startsWith("update:")) {
      const v = entry.plan.slice(7);
      let r = "skipped";
      if (config?.autoUpdate !== false) r = await tryUpdate(pm, name, installed, v, report);
      if (r === "updated") { report.actions.push({ op: "updated", pkg: name, from: installed, to: v }); continue; }
      if (config?.autoExempt !== false && exemptLeft-- > 0 && await grantExempt(pm, name, installed, runtime, report)) {
        report.actions.push({ op: "exempted", pkg: name, version: installed, reason: "update failed" });
        continue;
      }
    } else if (entry.plan === "exempt" || entry.class === "compat-layer" || entry.class === "conflict") {
      if (config?.autoExempt !== false && exemptLeft-- > 0) {
        const rt = b.error?.incompatible?.[0]?.runtimeVersion || runtime;
        if (await grantExempt(pm, name, installed, rt, report)) {
          report.actions.push({ op: "exempted", pkg: name, version: installed, reason: entry.class });
        }
      }
    } else if (entry.plan === "disable" || entry.class === "incompatible") {
      try { const r = await pm.setBundleEnabled(name, false); if (ok(r)) report.actions.push({ op: "disabled", pkg: name, version: installed }); }
      catch (e) { report.notes.push(`disable ${name}: ${e?.message || e}`); }
    }
  }
  return report;
}

async function tryUpdate(pm, pkg, installed, v, report) {
  try { await pm.removeBundle(pkg); } catch (e) { report.notes.push(`remove ${pkg}: ${e?.message || e}`); return "remove-failed"; }
  try {
    const r = await pm.installBundle(`${pkg}@${v}`, { saveExact: true });
    if (ok(r)) return "updated";
    report.notes.push(`install ${pkg}@${v}: ${r?.application ?? "failed"}${r?.error ? ` (${r.error.code || ""})` : ""}`);
  } catch (e) { report.notes.push(`install ${pkg}@${v}: ${e?.message || e}`); }
  try { await pm.installBundle(`${pkg}@${installed}`, { saveExact: true }); } catch { /* stays gone */ }
  return "failed";
}

async function grantExempt(pm, pkg, installed, runtime, report) {
  if (!installed || !runtime) { report.notes.push(`${pkg}: cannot exempt (version or runtime unknown)`); return false; }
  try {
    const r = await pm.setVersionExemption(`${pkg}@${installed}`, runtime, true, true);
    return ok(r) || r?.application === "applied";
  } catch (e) { report.notes.push(`exempt ${pkg}@${installed}: ${e?.message || e}`); return false; }
}

async function legacyRepair(pm, profile, runtime, config, report) {
  let exemptLeft = config?.maxExemptionsPerRun ?? 50;
  for (const b of profile) {
    if (b.error?.code !== "incompatible-version") continue;
    const pkg = b.name, installed = b.version;
    const { versions } = await registryCandidates(pkg, config?.registry, installed).catch(() => ({ versions: [] }));
    for (const v of versions || []) {
      if ((await tryUpdate(pm, pkg, installed, v, report)) === "updated") { report.actions.push({ op: "updated", pkg, from: installed, to: v }); break; }
    }
    if (!report.actions.some((a) => a.pkg === pkg)) {
      if (exemptLeft-- > 0 && await grantExempt(pm, pkg, installed, runtime, report)) report.actions.push({ op: "exempted", pkg, version: installed, reason: "legacy fallback" });
    }
  }
  try {
    const rows = await pm.listPlugins();
    const list = Array.isArray(rows) ? rows : (rows?.entries ?? []);
    for (const row of list) {
      if (!String(row.entryId || "").startsWith("include:")) continue;
      if (row.enabled === false || row.fiberPhase === "active") continue;
      const b = profile.find((x) => x.rows?.some((r) => r.entryId === row.entryId));
      if (!b || b.error?.code === "incompatible-version") continue;
      const { versions } = await registryCandidates(b.name, config?.registry, b.version).catch(() => ({ versions: [] }));
      let done = false;
      for (const v of versions || []) {
        if ((await tryUpdate(pm, b.name, b.version, v, report)) === "updated") { report.actions.push({ op: "replaced-import-failed", pkg: b.name, from: b.version, to: v }); done = true; break; }
      }
      if (!done) { report.actions.push({ op: "awaiting-author", pkg: b.name, version: b.version, reason: "entry inactive (import failure); no newer release" }); }
    }
  } catch (e) { report.notes.push(`row scan failed: ${e?.message || e}`); }
}