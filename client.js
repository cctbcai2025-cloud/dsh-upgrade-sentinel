window.__ModuleLoader__.load({
  id: 'dsh-upgrade-sentinel',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const dict = {
      zh: {
        title: '升級哨兵', update: '更新到最新版', working: '正在更新…', refresh: '重新整理',
        subtitle: '自動追蹤 GitHub 上的新版本；抓到新版就更新本插件並保留新舊相容。',
        status: '目前狀態', phase: '階段', local: '本機版本', remote: '遠端版本', available: '發現新版本', current: '已是最新版',
        check: '檢查更新', checking: '正在檢查…', lastCheck: '上次檢查',
        notice: '更新會拉取 GitHub 上最新的_commit 並自動重新載入。若工作方式有变动，请手动重启 DSH。',
        caution: '有未提交的改动时不会自动更新，以免覆盖你的修改。更新失败会自动回滚到原版本。',
        detail: '操作详情', ready: '准备就绪', fetching: '正在抓取远端…', pulling: '正在更新…', succeeded: '更新完成，请重启 DSH 生效。', failed: '更新失败，请查看详情。', rolledBack: '已回滚到原版本。',
        error: '请求失败', rejected: '更新请求校验失败，请重新载入页面后重试。',
        batch: '一鍵批次升級', batching: '批次升級中…', compat: '相容層狀態', translate: '永久相容層', translating: '正在新增…', compatHint: '遇更新先進相容層，下次重啟再驗證；不需立即重啟。',
        moveToCompat: '將異常插件移至相容層', moving: '移動中…', movedHint: '已將偵測到的異常插件移至相容層，等待下次重啟驗證。', autoFix: '自動修復異常插件', autoFixing: '自動修復中…', autoFixHint: '先嘗試將有新版本的插件更新，再將仍異常的插件移至相容層；不會立即重啟引擎。',
        inCompat: '使用兼容層的插件', inTrans: '已生成永久兼容層的插件', noPlugins: '無', pending: '待驗證', validated: '已驗證', draft: '待人工審核', from: '起', to: '至', guides: '指南條目',
      },
      en: {
        title: 'Upgrade sentinel', update: 'Update to latest', working: 'Updating…', refresh: 'Refresh',
        subtitle: 'Tracks new versions on GitHub and updates this plugin with old/new compatibility.',
        status: 'Status', phase: 'Phase', local: 'Local', remote: 'Remote', available: 'Update available', current: 'Up to date',
        check: 'Check for updates', checking: 'Checking…', lastCheck: 'Last checked',
        notice: 'Pulls the latest commit and reloads automatically. Restart DSH if behavior changed.',
        caution: 'Uncommitted changes are never overwritten; a failed update rolls back automatically.',
        detail: 'Details', ready: 'Ready', fetching: 'Fetching remote…', pulling: 'Pulling…', succeeded: 'Updated. Restart DSH to activate.', failed: 'Update failed. See details.', rolledBack: 'Rolled back to the previous version.',
        error: 'Request failed', rejected: 'Update request verification failed. Reload and retry.',
        batch: 'Batch upgrade', batching: 'Upgrading…', compat: 'Compat status', translate: 'Permanent compat', translating: 'Generating…', compatHint: 'Updates enter the compat layer first; verified on next start, no forced restart.',
        moveToCompat: 'Move abnormal plugins to compat layer', moving: 'Moving…', movedHint: 'Detected abnormal plugins have been moved to the compat layer; verify on next DSH restart.', autoFix: 'Auto-fix abnormal plugins', autoFixing: 'Auto-fixing…', autoFixHint: 'Updates plugins with new releases first, then moves remaining abnormal plugins to the compat layer; no forced engine restart.',
        inCompat: 'Plugins on the compat layer', inTrans: 'Plugins with a permanent translation layer', noPlugins: 'None', pending: 'pending', validated: 'validated', draft: 'needs review', from: 'from', to: 'to', guides: 'guide items',
      },
    };
    const css = `.dus{color:var(--dsw-alias-label-primary);font-size:14px;line-height:1.6;max-width:760px;padding:4px 0 24px}.dus h2{font-size:20px;font-weight:600;margin:0 0 8px}.dus p{margin:8px 0 16px}.dus-muted{color:var(--dsw-alias-label-secondary)}.dus-card{border:1px solid var(--dsw-alias-border-l1);border-radius:12px;padding:20px;margin:20px 0;background:var(--dsw-alias-bg-layer-1)}.dus-actions{display:flex;flex-wrap:wrap;gap:10px;margin:18px 0}.dus button{font:inherit;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;padding:8px 14px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);cursor:pointer}.dus button:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}.dus button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:3px}.dus button:disabled{opacity:.55;cursor:wait}.dus .dus-primary{font-weight:600;border-color:var(--dsw-alias-brand-primary)}.dus pre{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px;max-height:360px;overflow:auto;padding:12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2)}.dus-badge{display:inline-block;padding:2px 10px;border-radius:12px;font-size:12px}.dus-ok{background:var(--dsw-alias-state-success-bg);color:var(--dsw-alias-state-success-primary)}.dus-new{background:var(--dsw-alias-state-warning-bg);color:var(--dsw-alias-state-warning-primary)}`;
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        for (const [lang, d] of Object.entries(dict)) ctx.effect(() => ctx.locale.register('dus', lang, d));
        const t = ctx.locale.bind('dus');
        function Page() {
          React.useSyncExternalStore(fn => ctx.locale.subscribe(fn), () => ctx.locale.getSnapshot());
          const [s, setS] = React.useState(null);
          const [err, setErr] = React.useState('');
          const [busy, setBusy] = React.useState('');
          const alive = React.useRef(true);
          async function req(action) {
            const post = action !== 'status' && action !== 'check';
            const r = await fetch('./api/upgrade-sentinel' + (action === 'check' ? '?action=check' : ''), {
              method: post ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
              headers: post ? { 'x-upgrade-sentinel': '1' } : {},
              body: post ? JSON.stringify({ action: action === 'update' ? 'update' : action }) : undefined,
            });
            if (!r.ok) { const d = await r.json().catch(() => null); if (d?.code === 'UI_REQUEST_REJECTED') throw new Error(t('rejected')); throw new Error('HTTP ' + r.status); }
            return r.json();
          }
          function load(action = 'status') { setBusy(action); req(action).then((v) => { if (alive.current) { setS(v); setErr(''); } }).catch((e) => { if (alive.current) setErr(String(e.message || e)); }).finally(() => { if (alive.current) setBusy(''); }); }
          React.useEffect(() => { alive.current = true; load('status'); const id = setInterval(() => { if (!busy) load('status'); }, 5000); return () => { alive.current = false; clearInterval(id); }; }, []);
          const phase = s?.phase || 'idle';
          return h('div', { className: 'dus' },
            h('h2', null, t('title')),
            h('p', { className: 'dus-muted' }, t('subtitle')),
            h('p', { className: 'dus-muted' }, t('compatHint')),
            h('div', { className: 'dus-card' },
              h('div', null, h('b', null, t('status') + ': '),
                s?.updateAvailable ? h('span', { className: 'dus-badge dus-new' }, t('available')) : h('span', { className: 'dus-badge dus-ok' }, t('current'))),
              h('div', null, t('phase') + ': ' + t(phase)),
              h('div', null, t('local') + ': ' + (s?.localSha?.slice(0, 7) || '—') + '   ' + t('remote') + ': ' + (s?.remoteSha?.slice(0, 7) || '—')),
              h('div', { className: 'dus-muted' }, t('lastCheck') + ': ' + (s?.lastCheckAt || '—')),
              err && h('p', { className: 'dus-error' }, t('error') + ': ' + err),
              h('div', { className: 'dus-actions' },
                h('button', { onClick: () => load('check'), disabled: !!busy }, busy === 'check' ? t('checking') : t('check')),
                h('button', { className: 'dus-primary', onClick: () => load('update'), disabled: !s?.updateAvailable || !!busy }, busy === 'update' ? t('working') : t('update')),
                h('button', { onClick: () => load('status'), disabled: !!busy }, t('refresh')),
                h('button', { onClick: () => load('batch-upgrade'), disabled: !!busy }, busy === 'batch-upgrade' ? t('batching') : t('batch')),
                h('button', { onClick: () => load('translate'), disabled: !!busy }, busy === 'translate' ? t('translating') : t('translate')),
                h('button', { onClick: () => load('move-to-compat'), disabled: !!busy }, busy === 'move-to-compat' ? t('moving') : t('moveToCompat')),
                h('button', { onClick: () => load('auto-fix'), disabled: !!busy }, busy === 'auto-fix' ? t('autoFixing') : t('autoFix')),
              ),
            ),
            h('p', null, t('notice')),
            h('p', { className: 'dus-muted' }, t('caution')),
            h('div', { className: 'dus-card' },
              h('b', null, t('inCompat') + '（' + (s?.compat?.length || 0) + '）'),
              (s?.compat?.length ? (s.compat).map((p) => h('div', { key: p.pkg }, p.pkg + ' @ ' + (p.version || '?') + (p.compatOnly ? '（僅相容層）' : '') + (p.pending ? ' · ' + t('pending') + ' ' + p.checks : '') + (p.runtime?.length ? ' · DSH ' + p.runtime.join('/') : ''))) : h('div', { className: 'dus-muted' }, t('noPlugins'))),
            ),
            h('div', { className: 'dus-card' },
              h('b', null, t('inTrans') + '（' + (s?.translations?.length || 0) + '）'),
              (s?.translations?.length ? (s.translations).map((p) => h('div', { key: p.pkg }, p.pkg + ' · ' + (p.validated ? t('validated') : t('draft')) + ' · ' + t('from') + ' ' + (p.from || '最早') + ' ' + t('to') + ' ' + p.to + ' · ' + p.guides + ' ' + t('guides'))) : h('div', { className: 'dus-muted' }, t('noPlugins'))),
            ),
            h('details', null, h('summary', null, t('detail')), h('pre', null, JSON.stringify(s || {}, null, 2))),
          );
        }
        ctx.slots.inject('settings.section', () => ctx.slots.register({ name: 'settings.section', id: 'dsh-upgrade-sentinel', order: 42, label: () => t('title') }, Page));
        // Third UI: compact always-on status badge in the composer dock.
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock', id: 'dsh-sentinel-dock', order: 6,
        }, function Dock() {
          const [v, setV] = React.useState(null);
          React.useEffect(() => {
            let alive = true;
            const refresh = () => {
              fetch('./api/upgrade-sentinel', { credentials: 'same-origin', cache: 'no-store' })
                .then((r) => r.ok ? r.json() : null).then((d) => { if (alive) setV(d); }).catch(() => {});
            };
            refresh();
            const id = setInterval(refresh, 15000);
            return () => { alive = false; clearInterval(id); };
          }, []);
          const cls = 'dus-badge ' + (v?.updateAvailable ? 'dus-new' : 'dus-ok');
          const tip = t('local') + ' ' + (v?.localSha || '').slice(0, 7) + ' / ' + t('remote') + ' ' + (v?.remoteSha || '').slice(0, 7);
          return h('span', { className: cls, title: tip }, t('title') + ' · ' + (v?.updateAvailable ? t('available') : t('current')));
        }));
      },
    };
  },
});
