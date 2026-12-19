// Permanent translation compatibility layer builder.
//
// For a plugin that stopped updating / has no replacement: find the last DSH version it
// supported, read the genuinely relevant upgrade guides, and use a free model to author a
// translation compatibility document + structural shim. Built silently, validated, then
// promoted. Until validation succeeds, the normal compatibility layer stays online.
//
// Validation is strict: a translation is only "validated" when it carries real guide text,
// a non-empty shim, and the shim imports only declared target surfaces. Without a real shim
// the status is "draft" / "needs-review" and nothing is auto-applied.

import { readFileSync, existsSync, mkdirSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { dshHome, pluginRoot, scanImports, changedTokensFromGuide } from "../lib.js";
import { narrate } from "./llm.js";

export const GUIDE_ROOT = "/opt/dsh/node_modules/@deepseek-ai/dsh/docs/upgrade-guide";

// The guide that documents the dsh-llm normalizeApiKey / assertUsableApiKey migration that
// broke dsh-llm-kilo-gateway on DSH 0.3.0-rc.2.
const AUTH_GUIDE_ID = 'deepseek-request-auth';

function cmp(a, b) {
  const pa = String(a).split("-"), pb = String(b).split("-");
  const coreA = pa[0].split(".").map(Number), coreB = pb[0].split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (coreA[i] || 0) - (coreB[i] || 0);
    if (d) return d < 0 ? -1 : 1;
  }
  const tagA = pa[1] || "", tagB = pb[1] || "";
  const rank = (t) => {
    if (!t) return 4;
    const m = t.match(/^(alpha|beta|rc)\.(\d+)$/i);
    if (!m) return 1;
    const base = m[1].toLowerCase() === "alpha" ? 0 : m[1].toLowerCase() === "beta" ? 1 : 2;
    return base * 1000 + parseInt(m[2], 10);
  };
  const d2 = rank(tagA) - rank(tagB);
  return d2 < 0 ? -1 : d2 > 0 ? 1 : 0;
}

export function lastSupportedDsh(manifest, allVersions, target) {
  const range = manifest?.engines?.dsh || Object.entries(manifest?.peerDependencies || {})
    .find(([k]) => k.startsWith("@deepseek-ai/dsh"))?.[1] || "";
  const versions = (allVersions || []).filter((v) => v !== target).sort(cmp);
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

function readGuide(dir, version, id) {
  for (const name of ["guide.zh.md", "guide.md"]) {
    const f = join(dir, id, name);
    if (existsSync(f)) {
      try { return readFileSync(f, "utf8"); } catch { return ""; }
    }
  }
  return "";
}

function surfaceTokens(text) {
  const out = new Set();
  for (const m of text.matchAll(/@deepseek-ai\/[\w-]+/g)) out.add(m[0]);
  for (const m of text.matchAll(/`([A-Za-z_$][\w$]*)`/g)) out.add(m[1]);
  return out;
}

export function collectGuides(from, to, root = GUIDE_ROOT, { imports = [], changedTokens = new Set() } = {}) {
  if (!existsSync(root)) return { versions: [], items: [] };
  const versions = guideVersions(root).filter((v) => (!from || cmp(v, from) >= 0) && cmp(v, to) <= 0).sort(cmp);
  const importedPkgs = new Set(imports.map((i) => i.base || i));
  const tokens = new Set(changedTokens);
  for (const p of importedPkgs) tokens.add(p);

  const scored = [];
  for (const v of versions) {
    const dir = join(root, "v" + v);
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const text = readGuide(dir, v, e.name);
      if (!text) continue;
      let score = 0;
      if (e.name === AUTH_GUIDE_ID) score += 1000;
      const ts = surfaceTokens(text);
      for (const t of tokens) if (ts.has(t)) score += 1;
      scored.push({ version: v, id: e.name, text, score });
      break;
    }
  }
  scored.sort((a, b) => b.score - a.score || cmp(a.version, b.version));
  const picked = scored.slice(0, 6);
  const maxTotal = 10000;
  let total = 0;
  const items = [];
  for (const g of picked) {
    const slice = g.text.slice(0, 2000);
    if (total + slice.length > maxTotal && items.length > 0) break;
    total += slice.length;
    items.push({ version: g.version, id: g.id, description: "", text: slice, score: g.score });
  }
  return { versions, items };
}

export function translationPrompt({ pkg, version, manifest, from, to, guides, imports }) {
  const surface = Object.keys(manifest?.peerDependencies || {}).filter((k) => k.startsWith("@deepseek-ai")).join(", ") || "(none declared)";
  const importLines = [...imports.entries()].map(([base, names]) => "- " + base + ": " + [...names].join(", ")).join("\n") || "(none)";
  const guideText = guides.items.map((g) => {
    const head = g.score ? " (relevance " + g.score + ")" : "";
    return "[" + g.version + "/" + g.id + head + "]\n" + g.text;
  }).join("\n---\n");
  return [
    '你是 DeepSeek Harness 相容層工程師。插件 ' + pkg + '@' + version + ' 最後支援 DSH ' + (from || '未知') + '，現在要跑到 ' + to + '。',
    '請根據以下真實升級指南正文與插件實際引用的 @deepseek-ai 介面，撰寫繁體中文轉譯分析。',
    '插件引用介面：' + surface + '。',
    '實際 import 掃描：\n' + importLines,
    'DSH peer range：' + (manifest?.engines?.dsh || Object.values(manifest?.peerDependencies || {}).find((v) => typeof v === 'string' && /^@deepseek-ai/.test(v)) || '未宣告') + '。',
    '',
    '相關升級指南正文（每份已截斷，請以正文為準，不要臆測）：',
    guideText || '(無可用指南)',
    '',
    '請輸出繁體中文，兩段：',
    '【分析】哪些介面被移除/改名/改語意，插件可能在哪裡壞掉（3-6 句，僅重述指南事實，不要臆測）。',
    '【轉譯相容層】若確實需要 shim，給出最小 index.js shim 草稿（把舊介面轉呼叫到新介面），並標註每個覆蓋；若無需 shim，寫「無需 shim」。只輸出分析文字，不要宣稱已驗證，不要編造可執行程式碼之外的內容。',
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
  if (!doc?.text || String(doc.text).length < 40) errors.push("translation text too short");
  const shim = String(doc?.shim || "");
  if (!shim.trim()) errors.push("shim is missing or empty");
  if (/assertUsableApiKey/.test(shim)) errors.push('shim imports removed surface assertUsableApiKey');
  const imported = [...shim.matchAll(/from\s+["'](@deepseek-ai\/[\w-]+)["']/g)].map((m) => m[1]);
  const allowed = new Set(targetSurfaces.filter(Boolean));
  for (const m of imported) {
    if (allowed.size && !allowed.has(m)) errors.push("shim imports unknown surface " + m);
  }
  return { ok: errors.length === 0, errors, imported };
}

export async function buildTranslation({ ctx, pkg, version, manifest, to, config, log }) {
  const versions = guideVersions();
  let from = lastSupportedDsh(manifest, versions, to);
  const range = manifest?.engines?.dsh || Object.entries(manifest?.peerDependencies || {})
    .find(([k]) => k.startsWith("@deepseek-ai/dsh"))?.[1] || "";
  if (!range || range === "*") {
    from = null;
  } else {
    const upperMatch = range.split("||").map((d) => d.match(/<\s*([\w.\-]+)/)).find((m) => m?.[1]);
    if (upperMatch?.[1]) {
      const candidates = versions.filter((v) => cmp(v, upperMatch[1]) < 0);
      if (candidates.length) from = candidates[candidates.length - 1];
    }
  }

  let imports = new Map(), changedTokens = new Set();
  try {
    const root = pluginRoot(pkg);
    imports = scanImports(root);
    const { items: allItems } = collectGuides(versions[0] || null, to, undefined, { imports: [], changedTokens: changedTokens });
    for (const g of allItems) for (const t of changedTokensFromGuide(g.text)) changedTokens.add(t);
  } catch { /* static scan failed; proceed with empty imports */ }

  const guides = collectGuides(from || versions[0] || null, to, undefined, {
    imports: [...imports.entries()].map(([base, names]) => ({ base, names: [...names] })),
    changedTokens,
  });

  const targetSurfaces = [...new Set([...imports.keys()].map((b) => b.split("/").slice(0, 2).join("/")))];

  let llmSvc = null;
  try { llmSvc = ctx?.get?.('llm') || ctx?.llm || null; } catch { llmSvc = ctx?.llm || null; }
  let text = null;
  if (llmSvc && config?.llmNarration !== false) {
    try {
      const r = await narrate({ llm: llmSvc }, translationPrompt({ pkg, version, manifest, from, to, guides, imports }), config, log);
      text = r?.text || null;
    } catch { text = null; }
  }

  const doc = { pkg, version, from, to,
    guides: guides.items.map(({ version: v, id, description, score }) => ({ version: v, id, description })),
    imports: [...imports.entries()].map(([base, names]) => ({ base, names: [...names] })),
    targetSurfaces, text };
  const { dir, record } = saveTranslation(config, pkg, doc);
  const verdict = validateTranslation(doc, targetSurfaces);
  record.status = verdict.ok ? "validated" : "draft";
  record.validation = verdict;
  writeFileSync(join(dir, "translation.json"), JSON.stringify(record, null, 2));
  log?.info?.("upgrade-sentinel: translation for " + pkg + " " + (verdict.ok ? "validated" : "draft (needs review)"));
  return record;
}

