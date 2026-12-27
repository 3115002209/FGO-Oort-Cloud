// 用户数据 → 获取用户数据: what the bar's button and the line under it say, from the store's
// acquisition (witchalice_app/acquisition.py: its step, or how the last one ended).
export function acquireLabel(a, t) {
  return a?.status === 'running' ? t('profile.acquire.fetching') : t('profile.acquire.fetch');
}

/** Whether 取消 can still stop it: not once the account is being written. */
export function canCancel(a) {
  return a?.status === 'running' && a.phase !== 'saving';
}

/** { kind, text, step } of the banner over every page for one that started by itself (settings.autoAcquire): the
    game closing and opening again would be a surprise.  null for one started with its own button, and for one that
    has ended when `page` is 用户数据, which says the end itself. */
export function autoText(a, t, activeId, accounts, page) {
  if (!a?.auto) return null;
  if (a.status === 'running') return { kind: 'running', text: t('profile.acquire.autoRunning'), step: acquireText(a, t).text };
  if (page === 'profile') return null;
  const said = a.status === 'cancelled' ? null : acquireText(a, t, activeId, accounts);
  return a.warning ? { kind: 'error', text: [said?.text, t(a.warning)].filter(Boolean).join(' ') } : said;
}

/** { kind, text } of the line under the bar, null when there is nothing to say. */
export function acquireText(a, t, activeId, accounts) {
  if (!a || a.status === 'idle') return null;
  if (a.status === 'running') return { kind: 'running', text: t('profile.acquire.phase.' + (a.phase || 'starting')) };
  if (a.status === 'cancelled') return { kind: 'cancelled', text: t('profile.acquire.cancelled') };
  if (a.status === 'failed') {
    const reason = t(a.reason || 'error.acquire.internal');
    // "rollback": not all of it could be put back, so not "the accounts are unchanged"
    return { kind: 'error', text: a.code === 'rollback' ? reason : t('profile.acquire.failed', { reason }) };
  }
  const r = a.result;
  if (!r) return null;
  const said = {
    // its name now, if it was renamed since
    account: (accounts || []).find((x) => x.id === r.accountId)?.name ?? r.accountName ?? '',
    owner: r.userName || r.userId || '',
    at: String(r.updatedAt || a.at || '').replace('T', ' '),
  };
  if (a.status === 'duplicate') return { kind: 'same', text: t('profile.acquire.duplicate', said) };
  if (r.ownership === 'new') return { kind: 'ok', text: t('profile.acquire.created', said) };
  if (r.accountId !== activeId) return { kind: 'ok', text: t('profile.acquire.other', said) };
  if (r.ownership === 'adopt') return { kind: 'ok', text: t('profile.acquire.adopted', said) };
  return { kind: 'ok', text: t('profile.acquire.ok', said) };
}
