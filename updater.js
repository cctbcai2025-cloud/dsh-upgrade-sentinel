// Self-update engine: git fast-forward pull from published GitHub repos.
// Source of truth = the GitHub repo each plugin was published from. A local checkout is a
// git repo, so updating means: fetch -> compare -> --ff-only merge; a failed pull is rolled
// back to the previous commit, and a dirty checkout is never overwritten. Nothing here
// installs other plugins or runs scripts.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const REPO = 'https://github.com/cctbcai2025-cloud/dsh-upgrade-sentinel.git';
export const COMPANION_REPO = 'https://github.com/cctbcai2025-cloud/local-upgrade-sentinel.git';
const API = {
  main: 'https://api.github.com/repos/cctbcai2025-cloud/dsh-upgrade-sentinel/commits/master',
  companion: 'https://api.github.com/repos/cctbcai2025-cloud/local-upgrade-sentinel/commits/master',
};

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30000 }).trim();
}

// Generic git fast-forward self-updater. cwd = local checkout, apiUrl = GitHub commits API
// endpoint for the target repo/branch. Each instance is independent and self-contained.
export function createGitSelfUpdater({ cwd, repoUrl, apiUrl, branch = 'master', log }) {
  let state = { repo: repoUrl, branch, phase: 'idle', busy: false, lastCheckAt: null, remoteSha: null, localSha: null, updateAvailable: false, lastError: null };
  const set = (patch) => { state = { ...state, ...patch, updatedAt: new Date().toISOString() }; };
  let activeCheck, activeUpdate;

  function localSha() { try { return git(cwd, ['rev-parse', 'HEAD']); } catch { return null; } }
  function clean() { try { return git(cwd, ['status', '--porcelain']); } catch { return null; } }

  async function remoteSha() {
    const res = await fetch(apiUrl, { headers: { 'User-Agent': 'dsh-upgrade-sentinel', Accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error('GitHub API HTTP ' + res.status);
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
        git(cwd, ['fetch', 'origin', branch, '--quiet']);
        const remote = git(cwd, ['rev-parse', 'origin/' + branch]);
        if (remote === before) { set({ phase: 'current', busy: false, localSha: before, remoteSha: remote, updateAvailable: false }); return state; }
        set({ phase: 'pulling' });
        git(cwd, ['merge', '--ff-only', 'origin/' + branch]);
        const after = localSha();
        set({ phase: 'succeeded', localSha: after, remoteSha: remote, updateAvailable: false, beforeSha: before, busy: false });
        log?.info?.('upgrade-sentinel: self-updated ' + repoUrl + ' ' + (before?.slice(0, 7) || '?') + ' -> ' + (after?.slice(0, 7) || '?'));
        return state;
      } catch (e) {
        // rollback: best-effort reset to the previous commit, never force if dirty
        let rolledBack = false;
        try { if (before) { git(cwd, ['reset', '--hard', before]); rolledBack = true; } } catch { /* keep failure */ }
        set({ phase: 'failed', busy: false, lastError: String(e?.message || e), rolledBack });
        log?.warn?.('upgrade-sentinel: self-update failed for ' + repoUrl + ': ' + (e?.message || e));
        return state;
      } finally { activeUpdate = undefined; }
    })();
    return activeUpdate;
  }

  return { status: () => ({ ...state }), check, update, REPO: repoUrl };
}

// Main Cordis plugin updater (backward-compatible signature: createSentinelUpdater(cwd, config, log)).
export function createSentinelUpdater(cwd, config = {}, log) {
  return createGitSelfUpdater({ cwd, repoUrl: REPO, apiUrl: API.main, branch: 'master', log });
}

// Locate the installed dsh-go companion checkout, if present.
export function companionCwd() {
  const root = process.env.DSH_HOME || '/root/.dsh';
  const p = join(root, 'dsh-go', 'plugins', 'local-upgrade-sentinel');
  return existsSync(p) && existsSync(join(p, '.git')) ? p : null;
}

// Companion (dsh-go native plugin) updater. Returns null when the checkout is absent, so
// callers can simply filter(Boolean).
export function createCompanionUpdater(config = {}, log) {
  const cwd = companionCwd();
  if (!cwd) return null;
  return createGitSelfUpdater({ cwd, repoUrl: COMPANION_REPO, apiUrl: API.companion, branch: 'master', log });
}
