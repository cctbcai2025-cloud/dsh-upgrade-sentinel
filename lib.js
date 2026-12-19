// dsh-upgrade-sentinel shared helpers: mini-semver gate evaluation, registry access,
// state/plan persistence, and static import scanning of installed profile plugins.
import { mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_REGISTRY = "https://registry.npmmirror.com";
export const DSH_PKG = "@deepseek-ai/dsh";

export function dshHome() { return process.env.DSH_HOME || "/root/.dsh"; }
export function profileDir() { return process.env.DSH_PROFILE_DIR || "/root/.dsh/profiles/web"; }
export function installRoots() { return [...new Set([process.env.DSH_INSTALL_DIR, "/opt/dsh"].filter(Boolean))]; }
function stateDirOf(config) { return config?.stateDir || join(dshHome(), "dsh-upgrade-sentinel"); }

export function readState(config) {
  try { return JSON.parse(readFileSync(join(stateDirOf(config), "state.json"), "utf8")); } catch { return null; }
}
export function readPlan(config) {
  try { return JSON.parse(readFileSync(join(stateDirOf(config), "plan.json"), "utf8")); } catch { return null; }
}
export function savePlan(config, plan) {
  const dir = stateDirOf(config);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "plan.json"), JSON.stringify(plan, null, 2));
  return join(dir, "plan.json");
}

// ---------- minimal node-semver (prerelease-aware) for engines.dsh / peer ranges ----------
export function cmpVer(a, b) {
  const pa = parseV(a), pb = parseV(b);
  for (let i = 0; i < 3; i++) if (pa.num[i] !== pb.num[i]) return pa.num[i] - pb.num[i] < 0 ? -1 : 1;
  if (pa.pre && !pb.pre) return -1;
  if (!pa.pre && pb.pre) return 1;
  if (!pa.pre && !pb.pre) return 0;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i], y = pb.pre[i];
    if (x === undefined) return 1;
    if (y === undefined) return -1;
    const xn = Number(x), yn = Number(y);
    if (Number.isInteger(xn) && Number.isInteger(yn)) { if (xn !== yn) return xn - yn < 0 ? -1 : 1; continue; }
    if (String(x) === String(y)) continue;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}
function parseV(v) {
  const m = String(v).split("-");
  const head = m[0].split(".");
  return { num: [Number(head[0]) || 0, Number(head[1]) || 0, Number(head[2]) || 0], pre: m.length > 1 ? m.slice(1) : null };
}

function upperBoundary(base, bump) {
  const b = parseV(base);
  const hasPre = !!b.pre;
  let hi;
  if (bump === "major") hi = [b.num[0] + 1, 0, 0];
  else if (bump === "minor") hi = b.num[0] > 0 ? [b.num[0], b.num[1] + 1, 0] : [0, b.num[1] + 1, 0];
  else hi = [b.num[0], b.num[1], b.num[2] + 1];
  return `${hi[0]}.${hi[1]}.${hi[2]}${hasPre ? "-0" : ""}`;
}

function disjunctSatisfies(version, disjunct) {
  const v = parseV(version);
  const toks = disjunct.trim().split(/\s+/).filter(Boolean);
  const comps = [];
  for (const t of toks) {
    if (t.startsWith("^")) {
      const b = parseV(t.slice(1));
      const bump = b.num[0] > 0 ? "major" : b.num[1] > 0 ? "minor" : "patch";
      comps.push([">=", t.slice(1)], ["<", upperBoundary(t.slice(1), bump)]);
    } else if (t.startsWith("~")) {
      const b = parseV(t.slice(1));
      const bump = b.num[1] > 0 ? "minor" : "major";
      comps.push([">=", t.slice(1)], ["<", upperBoundary(t.slice(1), bump)]);
    } else if (t.startsWith(">=")) comps.push([">=", t.slice(2)]);
    else if (t.startsWith("<=")) comps.push(["<=", t.slice(2)]);
    else if (t.startsWith(">")) comps.push([">", t.slice(1)]);
    else if (t.startsWith("<")) comps.push(["<", t.slice(1)]);
    else if (t.startsWith("=")) comps.push(["=", t.slice(1)]);
    else comps.push(["=", t]);
  }
  // node-semver prerelease rule: a prerelease version only matches a disjunct that
  // carries a prerelease comparator on the same [major, minor, patch] tuple.
  if (v.pre) {
    const has = comps.some(([, b]) => { const p = parseV(b); return !!p.pre && p.num.every((n, i) => n === v.num[i]); });
    if (!has) return false;
  }
  for (const [op, bound] of comps) {
    const c = cmpVer(version, bound);
    if (op === ">=" && c < 0) return false;
    if (op === ">" && c <= 0) return false;
    if (op === "<=" && c > 0) return false;
    if (op === "<" && c >= 0) return false;
    if (op === "=" && c !== 0) return false;
  }
  return true;
}

export function satisfies(version, range) {
  if (!range || range === "*" || !range.trim()) return true;
  return range.split("||").some((d) => d.trim() && disjunctSatisfies(version, d));
}

// ---------- registry access ----------
export async function registryDoc(pkg, registry) {
  const base = (registry || DEFAULT_REGISTRY).replace(/\/$/, "");
  const res = await fetch(`${base}/${encodeURIComponent(pkg)}`, { headers: { Accept: "application/json" } });
  if (!res.ok) return { error: `registry ${res.status} for ${pkg}` };
  return { doc: await res.json() };
}
export function registryCandidates(pkg, registry, newerThan, limit = 8) {
  return (async () => {
    const { doc, error } = await registryDoc(pkg, registry);
    if (error) return { error };
    const set = new Set();
    for (const v of Object.values(doc["dist-tags"] || {})) if (typeof v === "string") set.add(v);
    const versions = Array.isArray(doc.versions) ? doc.versions : Object.keys(doc.versions || {});
    for (const v of versions) if (typeof v === "string") set.add(v);
    let sorted = [...set].sort((a, b) => cmpVer(b, a));
    if (newerThan) sorted = sorted.filter((v) => cmpVer(v, newerThan) > 0);
    return { versions: sorted.slice(0, limit), doc };
  })();
}

// ---------- static analysis of an installed profile plugin ----------
export function pluginRoot(name) {
  const base = join(profileDir(), "node_modules", name);
  try { return realpathSync(base); } catch { return base; }
}

export function readPluginManifest(name) {
  try { return JSON.parse(readFileSync(join(pluginRoot(name), "package.json"), "utf8")); } catch { return null; }
}

export function gateRanges(manifest) {
  const ranges = [];
  const engines = manifest?.engines?.dsh ?? manifest?.["engines.dsh"];
  if (typeof engines === "string" && engines.trim()) ranges.push(engines);
  if (!engines) {
    for (const [k, r] of Object.entries(manifest?.peerDependencies || {}))
      if (k.startsWith("@deepseek-ai/dsh") && typeof r === "string") ranges.push(r);
  }
  return ranges;
}

const SRC_RE = /(?:from\s+|import\s+|require\(|import\()\s*(['"])([^'"]+)\1/g;
const NAMES_RE = /\{\s*([^{}]{0,400})\s*\}\s*(?:as\s+\w+)?\s*(?:from\s*(['"]))?/g;

// Map: source package -> Set of imported names (or '*' when the whole module is used).
export function scanImports(root, maxFiles = 40, maxBytes = 256 * 1024) {
  const out = new Map();
  let files = [];
  try {
    const walk = (dir, depth) => {
      if (depth > 3 || files.length >= maxFiles) return;
      let entries = [];
      try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const p = join(dir, e.name);
        if (e.isDirectory()) { if (e.name === "node_modules" || e.name === "locale") continue; walk(p, depth + 1); }
        else if (/.(js|mjs|cjs)$/.test(e.name)) { files.push(p); if (files.length >= maxFiles) return; }
      }
    };
    walk(root, 0);
  } catch { return out; }
  for (const f of files) {
    let text = "";
    try { text = readFileSync(f, "utf8"); } catch { continue; }
    if (text.length > maxBytes) text = text.slice(0, maxBytes);
    for (const m of text.matchAll(SRC_RE)) {
      const spec = m[2];
      if (!spec.startsWith("@deepseek-ai")) continue;
      const base = spec.startsWith("@deepseek-ai/") ? spec.split("/").slice(0, 2).join("/") : spec;
      const set = out.get(base) ?? new Set();
      const nameMatch = text.slice(m.index + m[0].length).match(/^\s*\{([^{}]{0,400})\}/);
      if (nameMatch) {
        for (const raw of nameMatch[1].split(",")) {
          const nm = raw.trim().split(/\s+as\s+/)[0];
          if (nm) set.add(nm);
        }
      } else {
        set.add("*");
      }
      out.set(base, set);
    }
  }
  return out;
}

// Tokens an upgrade guide names as removed/renamed/changed (backticked, near a change keyword).
export function changedTokensFromGuide(text) {
  const out = new Set();
  const kw = /(remov|dropp|renam|no longer|break|changed|migrat|deprecat|废弃|移除|改名|不再|破坏|变更|迁移)/i;
  const blocks = text.split(/\n\n+/);
  for (const b of blocks) {
    if (!kw.test(b)) continue;
    for (const m of b.matchAll(/`([^`]{2,80})`/g)) {
      const t = m[1];
      if (t.startsWith("@deepseek-ai/") || /^[A-Za-z_$][\w$]*$/.test(t)) out.add(t);
    }
  }
  return out;
}

// row ids declared by a bundle's patch files (crude, sufficient for collision detection).
export function patchRowIds(pkgName) {
  const root = pluginRoot(pkgName);
  const manifest = readPluginManifest(pkgName);
  const patchRel = manifest?.dsh?.bundle?.patch || "cordis.patch.yml";
  let text = "";
  try { text = readFileSync(join(root, patchRel), "utf8"); } catch { return []; }
  return [...text.matchAll(/\bid:\s*['"]?([\w.@/-]+)['"]/g)].map((m) => m[1]);
}
// List plugins currently running under the compatibility layer (version exemption).
export function listCompatLayer(config) {
  const state = readState(config) || {};
  const pending = Object.keys(state.compatPending || {});
  let exemptions = {};
  try {
    const cpath = config?.compatibilityPath || join(dshHome(), "profiles", "web", "compatibility.json");
    if (existsSync(cpath)) exemptions = JSON.parse(readFileSync(cpath, "utf8"));
  } catch {}
  const map = new Map();
  // Exemption keys are 'pkg@version'.
  for (const [full, versions] of Object.entries(exemptions)) {
    const at = full.lastIndexOf('@');
    const pkg = at > 0 ? full.slice(0, at) : full;
    const ver = at > 0 ? full.slice(at + 1) : null;
    const installedVer = state.plugins?.[pkg] || null;
    const cur = map.get(pkg) || {
      pkg,
      version: installedVer || ver,
      pending: pending.includes(pkg),
      checks: state.compatPending?.[pkg]?.checks || 0,
      lastVerdict: state.compatPending?.[pkg]?.lastVerdict || null,
      runtime: [],
      compatOnly: !installedVer,
    };
    cur.runtime = cur.runtime.concat(versions || []);
    if (installedVer) { cur.version = installedVer; cur.compatOnly = false; }
    else if (ver && !cur.version) cur.version = ver;
    map.set(pkg, cur);
  }
  // Add pending-only packages that are not yet in the exemption store.
  for (const pkg of pending) {
    if (map.has(pkg)) continue;
    map.set(pkg, {
      pkg,
      version: state.plugins?.[pkg] || null,
      pending: true,
      checks: state.compatPending?.[pkg]?.checks || 0,
      lastVerdict: state.compatPending?.[pkg]?.lastVerdict || null,
      runtime: [],
      compatOnly: !state.plugins?.[pkg],
    });
  }
  return [...map.values()];
}

export function listTranslations(config) {
  const dir = join(config?.stateDir || join(dshHome(), "dsh-upgrade-sentinel"), "translations");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const tpath = join(dir, entry.name, "translation.json");
    try {
      const d = JSON.parse(readFileSync(tpath, "utf8"));
      out.push({ pkg: entry.name, status: d.status, from: d.from, to: d.to,
        guides: d.guides?.length || 0, at: d.at, validated: d.validation?.ok === true });
    } catch {}
  }
  return out;
}