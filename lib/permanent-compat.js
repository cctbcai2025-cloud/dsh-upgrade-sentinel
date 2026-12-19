// Permanent translation compatibility layer builder.
//
// For a plugin that stopped updating / has no replacement: find the last DSH version it
// supported, read every upgrade guide up to the running version, and use a free model to
// author a translation compatibility document + structural shim. Built silently, validated,
// then promoted. Until validation succeeds, the normal compatibility layer stays online.

import { readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { dshHome } from "../lib.js";
import { narrate } from "./llm.js";

export const GUIDE_ROOT = "/opt/dsh/node_modules/@deepseek-ai/dsh/docs/upgrade-guide";

// Semver-ish compare: core version first, then prerelease tag (alpha < beta < rc < release,
// rc.N ordered numerically). Two versions with identical core+tag compare equal.
function cmp(a, b) {
  const pa = String(a).split("-"), pb = String(b).split("-");
  const coreA = pa[0].split(".").map(Number), coreB = pb[0].split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (coreA[i] || 0) - (coreB[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  // Prerelease comparison: release (no tag) > rc > beta > alpha
  const tagA = pa[1] || "", tagB = pb[1] || "";
  const rank = (t) => {
    if (!t) return 4;                       // bare release = highest
    const m = t.match(/^(alpha|beta|rc)\.(\d+)$/i);
    if (!m) return 1;                        // unknown tag
    const base = m[1].toLowerCase() === "alpha" ? 0 : m[1].toLowerCase() === "beta" ? 1 : 2;
    return base * 1000 + parseInt(m[2], 10); // rc.2 > rc.1 > beta.9 > alpha.5
  };
  const d2 = rank(tagA) - rank(tagB);
  return d2 < 0 ? -1 : d2 > 0 ? 1 : 0;
}

export function lastSupportedDsh(manifest, allVersions, target) {
  const range = manifest?.engines?.dsh || Object.entries(manifest?.peerDependencies || {})
    .find(([k]) => k.startsWith("@deepseek-ai/dsh"))?.[1] || "";
  const versions = (allVersions || []).filter((v) => v !== target).sort(cmp);
  // If the range is "*" or empty, the plugin was last verified against the version just
  // before the target, so we use that as the baseline for guide collection.
  if (!range || range === "*") return versions.length ? versions[versions.length - 1] : null;
  const candidates = versions.filter((v) => accepted(range, v));
  return candidates.length ? candidates[candidates.length - 1] : versions[versions.length - 1] || null;
}

function accepted(range, version) {
  if (!range || range === "*") return true;
  return range.split("||").some((d) => {
    const s = d.trim();
    const lower = s.match(/>=?\s*([\w.\-]+)/);
    const upper = s.match(/<\s*([\w.\-]+)/);
    if (lower && cmp(version, lower[1]) < 0) return false;
    if (upper && cmp(version, upper[1]) >= 0) return false;
    if (!lower && !upper && cmp(version, s.replace(/^[=~^]/, "")) !== 0) return false;
    return true;
  });
}

export function guideVersions(root = GUIDE_ROOT) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^v/.test(e.name))
    .map((e) => e.name.slice(1));
}

export function collectGuides(from, to, root = GUIDE_ROOT) {
  const versions = guideVersions(root).filter((v) => (!from || cmp(v, from) >= 0) && cmp(v, to) <= 0).sort(cmp);
  const items = [];
  for (const v of versions) {
    const dir = join(root, "v" + v);
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      for (const name of ["guide.zh.md", "guide.md"]) {
        const f = join(dir, e.name, name);
        if (!existsSync(f)) continue;
        const text = readFileSync(f, "utf8");
        const desc = (text.match(/description:\s*"?([^"\n]+)/) || [])[1] || "";
        items.push({ version: v, id: e.name, description: desc.trim(), text: text.slice(0, 4000) });
        break;
      }
    }
  }
  return { versions, items };
}

export function translationPrompt({ pkg, version, manifest, from, to, guides }) {
  const surface = Object.keys(manifest?.peerDependencies || {}).filter((k) => k.startsWith("@deepseek-ai")).join(", ") || "(none declared)";
  const guideText = guides.items.map((g) => "[" + g.version + "/" + g.id + "] " + g.description).join("\n");
  return [
    "你是 DeepSeek Harness 相容層工程師。插件 " + pkg + "@" + version + " 最後支援 DSH " + (from || "未知") + "，現在要跑到 " + to + "。",
    "它引用的 DSH 介面：" + surface + "。",
  "DSH peer range：" + (manifest?.engines?.dsh || Object.values(manifest?.peerDependencies || {}).find((v) => typeof v === 'string' && /^@deepseek-ai/.test(v)) || '未宣告') + "。",
    "peer 範圍宣告：" + JSON.stringify(manifest?.peerDependencies || {}) + "。",
    "以下是從 " + (from || "最早") + " 到 " + to + " 的升級指南條目：",
    guideText || "(無)",
    "",
    "請用繁體中文輸出兩段：",
    "【分析】哪些介面被移除/改名/改語意，插件可能在哪裡壞掉（3-6 句）。",
    "【轉譯相容層】一份可直接套用的 cordis.patch.yml 相容層設定片段（用註解說明每個覆蓋），以及若需要，一個最小的 index.js shim 草稿，把舊介面轉呼叫到新介面。只輸出程式碼，不要宣稱已驗證。",
  ].join("\n");
}

export function saveTranslation(config, pkg, doc) {
  const dir = join(config?.stateDir || join(dshHome(), "dsh-upgrade-sentinel"), "translations", pkg);
  mkdirSync(dir, { recursive: true });
  const record = { at: new Date().toISOString(), pkg, status: "draft", ...doc };
  writeFileSync(join(dir, "translation.json"), JSON.stringify(record, null, 2));
  if (doc.text) writeFileSync(join(dir, "TRANSLATION.md"), doc.text);
  return { dir, record };
}

export function validateTranslation(doc, targetSurfaces = []) {
  const errors = [];
  if (!doc?.text || doc.text.length < 40) errors.push("translation text too short");
  const shim = doc?.shim || "";
  if (/assertUsableApiKey/.test(shim)) errors.push("shim imports removed surface assertUsableApiKey");
  const imported = [...shim.matchAll(/from\s+["'](@deepseek-ai\/[\w-]+)["']/g)].map((m) => m[1]);
  for (const m of imported) if (targetSurfaces.length && !targetSurfaces.includes(m)) errors.push("shim imports unknown surface " + m);
  return { ok: errors.length === 0, errors };
}

export async function buildTranslation({ ctx, pkg, version, manifest, to, config, log }) {
  const versions = guideVersions();
  let from = lastSupportedDsh(manifest, versions, to);
  const range = manifest?.engines?.dsh || Object.entries(manifest?.peerDependencies || {})
    .find(([k]) => k.startsWith("@deepseek-ai/dsh"))?.[1] || "";
  if (!range || range === "*") {
    // No specific DSH range declared: the plugin may have been built against any version.
    // Collect the full migration history (all guide items up to `to`) so the translation
    // covers every breaking change, not just the previous step.
    from = null;
  } else {
    // Specific range: find the guide version just before the range upper bound; the break
    // happened going from that version to the current target.
    const upperMatch = range.split("||").map((d) => d.match(/<\s*([\w.\-]+)/)).find((m) => m?.[1]);
    if (upperMatch?.[1]) {
      const candidates = versions.filter((v) => cmp(v, upperMatch[1]) < 0);
      if (candidates.length) from = candidates[candidates.length - 1];
    }
  }
  const guides = collectGuides(from || versions[0], to);
  let llmSvc = null;
  try { llmSvc = ctx?.get?.('llm') || ctx?.llm || null; } catch { llmSvc = ctx?.llm || null; }
  let text = null;
  if (llmSvc && config?.llmNarration !== false) {
    const r = await narrate({ llm: llmSvc }, translationPrompt({ pkg, version, manifest, from, to, guides }), config, log);
    text = r?.text || null;
  }
  const doc = { pkg, version, from, to,
    guides: guides.items.map(({ version: v, id, description }) => ({ version: v, id, description })), text };
  const { dir, record } = saveTranslation(config, pkg, doc);
  const verdict = validateTranslation(doc);
  record.status = verdict.ok ? "validated" : "draft";
  record.validation = verdict;
  writeFileSync(join(dir, "translation.json"), JSON.stringify(record, null, 2));
  log?.info?.("upgrade-sentinel: translation for " + pkg + " " + (verdict.ok ? "validated" : "draft (needs review)"));
  return record;
}
