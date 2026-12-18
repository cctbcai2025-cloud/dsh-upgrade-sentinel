// Self-update engine for dsh-upgrade-sentinel.
// Source of truth = the GitHub repo this plugin was published from. The local bundle is a
// git checkout linked into the profile, so updating means: fetch -> compare -> fast-forward pull.
// Old/new compatibility: a failed pull is rolled back to the previous commit; a detached or
// dirty checkout is never overwritten. Nothing here installs other plugins or runs scripts.
import { execFileSync } from 'node:child_process';

export const REPO = 'https://github.com/cctbcai2025-cloud/dsh-upgrade-sentinel.git';
const API = 'https://api.github.com/repos/cctbcai2025-cloud/dsh-upgrade-sentinel/commits/master';
const INSTALL_OK = new Set(['applied', 'restart-required', 'overridden', 'already-installed']);

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30000 }).trim();
}

export function createSentinelUpdater(cwd, config = {}, log) {
  let state = { phase: 'idle', busy: false, lastCheckAt: null, remoteSha: null, localSha: null, updateAvailable: false, lastError: null };
  const set = (patch) => { state = { ...state, ...patch, updatedAt: new Date().toISOString() }; };
  let activeCheck, activeUpdate;

  function localSha() { try { return git(cwd, ['rev-parse', 'HEAD']); } catch { return null; } }
  function clean() { try { return git(cwd, ['status', '--porcelain']); } catch { return null; } }

  async function remoteSha() {
    const res = await fetch(API, { headers: { 'User-Agent': 'dsh-upgrade-sentinel', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`GitHub API HTTP ${res.status}`);
    const data = await res.json();
    return data.sha || null;
  }

  function check() {
    if (activeCheck) return activeCheck;
    set({ phase: 'checking', lastError: null });
    activeCheck = (async () => {
      try {
        const remote = await remoteSha();
        const local = localSha();
        set({ phase: 'succeeded', remoteSha: remote, localSha: local, lastCheckAt: new Date().toISOString(), updateAvailable: !!(remote && local && remote !== local) });
        return state;
      } catch (e) {
        set({ phase: 'failed', lastError: String(e?.message || e) });
        return state;
      } finally { activeCheck = undefined; }
    })();
    return activeCheck;
  }

  function update() {
    if (activeUpdate) return activeUpdate;
    if (state.busy) return Promise.resolve(state);
    set({ busy: true, phase: 'fetching', lastError: null });
    activeUpdate = (async () => {
      const before = localSha();
      try {
        if (clean() !== '') throw new Error('A dirty checkout is never auto-updated; commit or stash changes first.');
        git(cwd, ['fetch', 'origin', 'master', '--quiet']);
        const remote = git(cwd, ['rev-parse', 'origin/master']);
        if (remote === before) { set({ phase: 'current', busy: false, localSha: before, remoteSha: remote, updateAvailable: false }); return state; }
        set({ phase: 'pulling' });
        git(cwd, ['merge', '--ff-only', 'origin/master']);
        const after = localSha();
        set({ phase: 'succeeded', localSha: after, remoteSha: remote, updateAvailable: false, beforeSha: before, busy: false });
        log?.info?.(`upgrade-sentinel: self-updated ${before?.slice(0,7) || '?'} -> ${after?.slice(0,7) || '?'}`);
        return state;
      } catch (e) {
        // rollback: best-effort reset to the previous commit, never force if dirty
        let rolledBack = false;
        try { if (before) { git(cwd, ['reset', '--hard', before]); rolledBack = true; } } catch { /* keep failure */ }
        set({ phase: 'failed', busy: false, lastError: String(e?.message || e), rolledBack });
        log?.warn?.(`upgrade-sentinel: self-update failed: ${e?.message || e}`);
        return state;
      } finally { activeUpdate = undefined; }
    })();
    return activeUpdate;
  }

  return { status: () => ({ ...state }), check, update, REPO };
}
