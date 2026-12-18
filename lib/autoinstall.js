// Ensure the preferred free-model bundle is present so narration can use it.
// Read-only check first; only installs when the bundle is genuinely missing.
const PREFERRED = 'dsh-our-free-model';
const INSTALL_OK = new Set(['applied', 'restart-required', 'overridden']);

export async function ensureFreeModel(pm, config, log) {
  if (config?.autoInstallFreeModel === false) return { skipped: true };
  const wanted = config?.preferredFreeModel || PREFERRED;
  let listed = [];
  try {
    const r = await pm.listBundles();
    listed = Array.isArray(r) ? r : (r?.entries ?? r?.items ?? []);
  } catch (e) { return { error: `list failed: ${e?.message || e}` }; }
  const found = listed.some((b) => b && (b.name === wanted || b.name?.endsWith(`/${wanted}`) || b.source?.includes?.(wanted)));
  if (found) return { present: true, name: wanted };
  try {
    const r = await pm.installBundle(wanted, { saveExact: false });
    const ok = r && (INSTALL_OK.has(r.application) || r.application === 'already-installed');
    log?.info?.(`upgrade-sentinel: auto-installed ${wanted} (${r?.application ?? 'unknown'})`);
    return { installed: ok, name: wanted, application: r?.application };
  } catch (e) {
    log?.warn?.(`upgrade-sentinel: auto-install ${wanted} failed: ${e?.message || e}`);
    return { error: `${e?.message || e}` };
  }
}
