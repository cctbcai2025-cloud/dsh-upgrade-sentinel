// Compatibility-layer-first policy for dsh-upgrade-sentinel.
// Principle: never force a restart or disable immediately. Put a plugin into the
// compatibility layer (version exemption) first, mark it pending, and re-evaluate on
// the next engine start. Only when verification keeps failing across restarts do we
// consider a permanent translation layer or a disable.

const PENDING_KEY = 'compatPending';

export function isPending(state, pkg) {
  return !!(state?.[PENDING_KEY]?.[pkg]);
}

export function markPending(state, pkg, meta) {
  state[PENDING_KEY] = state[PENDING_KEY] || {};
  state[PENDING_KEY][pkg] = {
    at: new Date().toISOString(),
    checks: 0,
    meta: meta || null,
  };
  return state[PENDING_KEY][pkg];
}

export function recordCheck(state, pkg, verdict) {
  const entry = state?.[PENDING_KEY]?.[pkg];
  if (!entry) return null;
  entry.checks = (entry.checks || 0) + 1;
  entry.lastVerdict = verdict;
  entry.lastCheckAt = new Date().toISOString();
  return entry;
}

export function clearPending(state, pkg) {
  if (state?.[PENDING_KEY]) delete state[PENDING_KEY][pkg];
}

// Decide the action for a blocked plugin. Compatibility layer always wins first.
// Returns { action: 'exempt'|'verify'|'translate'|'disable', ... }.
export function decideAction({ blocked, exempted, pending, verdictHistory = [] }) {
  if (blocked && !exempted) return { action: 'exempt', reason: 'first-sight: enter compatibility layer without restart' };
  if (exempted && pending) {
    const failures = verdictHistory.filter((v) => v === 'fail').length;
    if (failures === 0) return { action: 'verify', reason: 'pending: verify on this start before deciding' };
    if (failures < 3) return { action: 'verify', reason: `pending: ${failures} failure(s), keep compat layer and re-check` };
    return { action: 'translate', reason: 'repeated failures: build permanent translation compatibility layer' };
  }
  if (blocked && exempted && !pending) return { action: 'verify', reason: 'exempted: verify usability' };
  return { action: 'none', reason: 'no action needed' };
}

// Batch upgrade descriptor: which plugins to update and in which order (compat first).
export function buildBatchPlan(plugins, { skip = [] } = {}) {
  const items = Object.entries(plugins || {}).filter(([name]) => !skip.includes(name));
  const exemptFirst = items.filter(([, p]) => p?.compat === true || p?.blocked === true);
  const rest = items.filter(([, p]) => !(p?.compat === true || p?.blocked === true));
  return [...exemptFirst, ...rest].map(([name, p]) => ({ name, version: p?.version || null, compatFirst: p?.compat === true || p?.blocked === true }));
}
