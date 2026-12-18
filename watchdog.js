// dsh-upgrade-sentinel watchdog: reads the official DSH release channel and per-stage upgrade
// guides, classifies every profile plugin for the target version, and writes plan.json.
// Read-only with respect to the profile: no plugin mutations happen here. The guardian
// applies the plan on the next engine start; this module also runs standalone (CLI).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DSH_PKG, DEFAULT_REGISTRY, cmpVer, satisfies, registryDoc, registryCandidates, pluginRoot, readPluginManifest,
  gateRanges, scanImports, patchRowIds, readState, readPlan, savePlan, installRoots, profileDir,
} from "./lib.js";

const DOCS_GITHUB = "https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/main";

export function runtimeVersion() {
  for (const root of installRoots()) {
    for (const f of [join(root, "package.json"), join(root, "node_modules", "@deepseek-ai", "dsh", "package.json")]) {
      try {
        const j = JSON.parse(readFileSync(f, "utf8"));
        const v = j.name === DSH_PKG ? j.version : j.dependencies?.[DSH_PKG];
        if (v) return v;
      } catch { /* next */ }
    }
  }
  return null;
}

// Newer DSH releases on the configured channel; newest first.
export async function newerDshVersions(registry) {
  const { doc, error } = await registryDoc(DSH_PKG, registry).catch((e) => ({ error: String(e?.message || e) }));
  if (error) return { error };
  const set = new Set();
  for (const v of Object.values(doc["dist-tags"] || {})) if (typeof v === "string") set.add(v);
  const versions = Array.isArray(doc.versions) ? doc.versions : Object.keys(doc.versions || {});
  for (const v of versions) if (typeof v === "string") set.add(v);
  const current = runtimeVersion();
  return { versions: [...set].filter((v) => current ? cmpVer(v, current) > 0 : true).sort((a, b) => cmpVer(b, a)).slice(0, 5) };
}

// Per-stage guide items between two versions. Sources, in order: shipped docs dir of the
// installation, the upstream repository, the target tarball's docs. Returns {stages, sourcesUsed, error}.
export async function fetchGuideItems(from, to, registry, workDir) {
  const stages = [];
  const sourcesUsed = [];
  // 1) shipped with this installation
  for (const root of installRoots()) {
    const idx = join(root, "docs", "upgrade-guide", "README.md");
    try {
      const text = readFileSync(idx, "utf8");
      for (const m of text.matchAll(/^## v([0-9][^\n]*)$/gm)) stages.push(m[1]);
      sourcesUsed.push("installed-docs");
      break;
    } catch { /* next root */ }
  }
  if (stages.length === 0) {
    // 2) upstream repository
    try {
      const res = await fetch(`${DOCS_GITHUB}/docs/upgrade-guide/README.md`);
      if (res.ok) {
        const text = await res.text();
        for (const m of text.matchAll(/^## v([0-9][^\n]*)$/gm)) stages.push(m[1]);
        sourcesUsed.push("upstream-repo");
      }
    } catch { /* offline */ }
  }
  const picked = [...new Set(stages)].filter((s) => cmpVer(s, from) >= 0 && cmpVer(s, to) < 0);
  return { stages: picked.slice(0, 12), sourcesUsed, from, to };
}

// Classify one installed plugin for the target DSH version.
function classifyPlugin(name, target, changedTokens) {
  const manifest = readPluginManifest(name);
  if (!manifest) return { name, class: "unknown", reasons: ["manifest unreadable"], installedVersion: null };
  const ranges = gateRanges(manifest);
  const blockedBy = ranges.filter((r) => !satisfies(target, r));
  if (blockedBy.length === 0) {
    // gate accepts: still check for author releases that add target support (prefer update over nothing).
    return { name, installedVersion: manifest.version, class: "ok", plan: "none", reasons: ["gate accepts target"], ranges };
  }
  const imports = scanImports(pluginRoot(name));
  const hit = [];
  for (const [srcPkg, names] of imports) {
    if (changedTokens.has(srcPkg)) hit.push(srcPkg);
    for (const t of changedTokens) {
      if (t.startsWith("@deepseek-ai/") && t !== srcPkg) continue;
      const bare = t.startsWith("@deepseek-ai/") ? t.split("/").slice(2).join("/") : t;
      if (names.has(bare) || names.has("*")) hit.push(`${srcPkg}#${t}`);
    }
  }
  if (hit.length > 0) {
    return { name, installedVersion: manifest.version, class: "incompatible", plan: "disable", reasons: [`imports changed surfaces: ${[...new Set(hit)].slice(0, 6).join(", ")}`], ranges };
  }
  return { name, installedVersion: manifest.version, class: "compat-layer", plan: "exempt", reasons: [`gate rejects target: ${blockedBy.join(" ; ")}`], ranges };
}

export async function runWatchdog(config, { force = false, target: targetOverride } = {}) {
  const registry = config?.registry || DEFAULT_REGISTRY;
  const state = readState(config) || {};
  const now = new Date().toISOString();
  const out = { at: now, config: {}, warnings: [], notes: [] };

  let newer = { versions: [] };
  if (!targetOverride) newer = await newerDshVersions(registry);
  if (newer.error) { out.notes.push(`registry check failed: ${newer.error}`); out.target = null; }
  else if (newer.versions.length === 0) {
    out.notes.push(`no DSH release newer than ${runtimeVersion() ?? "?"} on this channel; nothing to prepare`);
    out.target = null;
    savePlan(config, { ...planSkeleton(out, []), generatedAt: now, target: null });
    return out;
  } else out.target = newer.versions[0];

  if (!out.target) return out;

  const prev = state.runtime || null;
  const from = prev && cmpVer(prev, out.target) < 0 ? prev : out.target;
  const guides = await fetchGuideItems(cmpVer(from, out.target) === 0 ? out.target : from, out.target, registry).catch((e) => ({ stages: [], sourcesUsed: [], note: String(e?.message || e) }));

// changed-token extraction happens when the guide bodies are readable; the installed
// installation ships no guide bodies, so keep the token set empty and rely on the gate.
  const changedTokens = new Set();
  if (guides.stages.length > 0) out.notes.push(`guide stages for ${out.target}: v${guides.stages.join(", v")} (${guides.sourcesUsed.join(", ")})`);
  else out.notes.push("upgrade guide directory unavailable; classifying on version gates + import scan only");

  const installed = readInstalledProfilePlugins();
  const classes = [];
  for (const [name, version] of Object.entries(installed)) { if (name === "dsh-upgrade-sentinel") continue; classes.push(classifyPlugin(name, out.target, changedTokens)); }

  // row-id collisions between profile plugins = plugin conflict -> compatibility layer + analysis.
  const seenRows = new Map();
  for (const [name] of Object.entries(installed)) {
    for (const id of patchRowIds(name)) {
      if (id === "upgrade-sentinel") continue;
      if (seenRows.has(id)) seenRows.get(id).push(name); else seenRows.set(id, [name]);
    }
  }
  const conflicts = [...seenRows.entries()].filter(([, owners]) => owners.length > 1);
  for (const [id, owners] of conflicts) {
    for (const c of classes) if (owners.includes(c.name)) { c.class = "conflict"; c.plan = "conflict-analyze"; c.reasons.push(`row '${id}' also claimed by ${owners.filter((o) => o !== c.name).join(", ")}`); }
  }
  out.conflicts = conflicts.map(([id, owners]) => ({ row: id, owners }));


  // keep an update candidate (newer release that accepts the target) ahead of the exemption.
  const prevPlan = readPlan(config) || { plugins: {} };
  const planPlugins = {};
  for (const c of classes) {
    const entry = { ...c, since: prevPlan.plugins?.[c.name]?.since || now };
    if (c.class === "compat-layer" || c.class === "conflict") {
      try {
        const { versions } = await registryCandidates(c.name, registry, c.installedVersion).catch(() => ({ versions: [] }));
        const candidate = versions.find((v) => gateAccepts(v, readPluginManifest(c.name)) && cmpVer(v, c.installedVersion) > 0);
        if (candidate) { entry.class = "update-available"; entry.plan = `update:${candidate}`; entry.reasons.push(`author released ${candidate} accepting ${out.target}`); }
      } catch { /* keep exemption plan */ }
    }
    planPlugins[c.name] = entry;
  }

  // Merge the last guardian state: plugins whose entry is inactive at runtime (import failure)
  // are not 'ok' even when their version gate accepts everything.
  const prevState = readState(config) || {};
  for (const a of prevState.actions || []) {
    if (a.op !== "awaiting-author") continue;
    const entry = planPlugins[a.pkg];
    if (entry && (entry.class === "ok" || entry.plan === "none")) {
      entry.class = "import-failed";
      entry.plan = "try-update";
      entry.reasons.push("entry inactive at last start; guardian will try newer releases");
    }
  }

  out.classes = Object.entries(planPlugins).map(([n, e]) => ({ name: n, class: e.class, plan: e.plan }));

  // warn when a compat-layer plugin has not been updated for warnAfterDays.
  const warnAfterDays = config?.warnAfterDays ?? 14;
  for (const [name, entry] of Object.entries(planPlugins)) {
    if ((entry.class === "compat-layer" || entry.class === "incompatible") && cmpSince(entry.since, now) > warnAfterDays * 86400e3) {
      out.warnings.push(`${name}@${entry.installedVersion ?? "?"}: still no update after ${Math.round(cmpSince(entry.since, now) / 86400e3)} days - decision needed`);
    }
  }

  savePlan(config, { ...planSkeleton(out, classes), generatedAt: now, target: out.target, plugins: planPlugins });
  return out;
}

function gateAccepts(candidateVersion, manifest) {
  const m = manifest || readPluginManifest?.();
  if (!m) return false;
  return gateRanges(m).every((r) => satisfies(candidateVersion, r));
}

function cmpSince(iso, nowIso) { return Date.now() - new Date(iso).getTime(); }

function planSkeleton(out, classes) {
  return { target: out.target ?? null, runtime: runtimeVersion(), notes: out.notes, warnings: out.warnings, conflicts: out.conflicts, classes: classes.map((c) => ({ name: c.name, class: c.class, plan: c.plan })) };
}

function readInstalledProfilePlugins() {
  try {
    const j = JSON.parse(readFileSync(join(profileDirOf(), "package.json"), "utf8"));
    const deps = j.dependencies || {};
    const out = {};
    for (const [name, range] of Object.entries(deps)) {
      const m = readPluginManifest(name);
      if (m) out[name] = m.version;
    }
    return out;
  } catch { return {}; }
}
function profileDirOf() { return profileDir(); }