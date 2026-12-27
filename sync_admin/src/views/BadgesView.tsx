import { useEffect, useMemo, useState } from 'react';
import { apiFetch, fmtDate, type AdminSession, type AdminUserSummary } from '../api';
import { IconLock } from '../components/Icons';

interface CatalogBadge {
  id: string;
  slug: string;
  name: string;
  category: string;
  description: string;
  color: string;
  asset_url: string;
  svg: string;
  owner_only: boolean;
  can_manage: boolean;
}

interface OwnedBadge {
  id: string;
  name: string;
  category: string;
  color: string;
  description: string;
  svg: string;
  owner_only: boolean;
}

interface TargetAccount {
  id: string;
  username: string;
  global_name: string | null;
  is_owner: boolean;
  staff_role: string | null;
  badges: OwnedBadge[];
}

interface BadgeHistoryRow {
  id: string;
  action: 'granted' | 'removed';
  badgeId: string;
  badgeName: string;
  badgeCategory: string;
  targetUserId: string;
  targetUsername: string;
  actorUserId: string;
  actorUsername: string;
  actorRole: string;
  reason: string | null;
  privileged: boolean;
  createdAt: string;
}

type PendingConfirm =
  | { kind: 'grant'; badge: CatalogBadge }
  | { kind: 'remove'; badge: OwnedBadge };

export function BadgesView({
  session,
  initialUserId,
}: {
  session: AdminSession;
  initialUserId?: string | null;
}) {
  const isOwner = session.role === 'owner';
  const [catalog, setCatalog] = useState<CatalogBadge[]>([]);
  const [history, setHistory] = useState<BadgeHistoryRow[]>([]);
  const [searchQ, setSearchQ] = useState('');
  const [candidates, setCandidates] = useState<AdminUserSummary[]>([]);
  const [target, setTarget] = useState<TargetAccount | null>(null);
  const [catalogQuery, setCatalogQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [historyFilterUserOnly, setHistoryFilterUserOnly] = useState(false);

  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [reason, setReason] = useState('');
  const [confirmPrivileged, setConfirmPrivileged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadCatalogAndHistory = async (userIdForHistory?: string | null) => {
    try {
      const histPath = userIdForHistory
        ? `/api/v1/sync/admin/v2/badges/history?user_id=${encodeURIComponent(userIdForHistory)}`
        : '/api/v1/sync/admin/v2/badges/history';
      const [c, h] = await Promise.all([
        apiFetch<{ badges: CatalogBadge[] }>('/api/v1/sync/admin/v2/badges/catalog'),
        apiFetch<{ history: BadgeHistoryRow[] }>(histPath),
      ]);
      setCatalog(c.badges);
      setHistory(h.history);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load badge catalog or history.');
    }
  };

  const loadTargetAccount = async (userId: string) => {
    setError(null);
    try {
      const res = await apiFetch<{ account: TargetAccount }>(`/api/v1/sync/admin/v2/accounts/${encodeURIComponent(userId)}`);
      setTarget(res.account);
      if (historyFilterUserOnly) {
        await loadCatalogAndHistory(userId);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load target account.');
    }
  };

  useEffect(() => {
    void loadCatalogAndHistory(historyFilterUserOnly && target ? target.id : null);
  }, [historyFilterUserOnly]);

  useEffect(() => {
    if (initialUserId) {
      void loadTargetAccount(initialUserId);
    }
  }, [initialUserId]);

  const searchUsers = async () => {
    if (!searchQ.trim()) return;
    setError(null);
    try {
      const res = await apiFetch<{ accounts: AdminUserSummary[] }>(
        `/api/v1/sync/admin/v2/accounts?q=${encodeURIComponent(searchQ.trim())}&limit=10`,
      );
      setCandidates(res.accounts);
      if (res.accounts.length === 0) {
        setError('No SYNC accounts matched that search.');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Account lookup failed.');
    }
  };

  const ownedIds = useMemo(() => new Set((target?.badges ?? []).map((b) => b.id)), [target]);

  const categories = useMemo(() => {
    const set = new Set<string>(['All']);
    for (const b of catalog) set.add(b.category);
    return Array.from(set);
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    const q = catalogQuery.trim().toLowerCase();
    return catalog.filter((b) => {
      if (categoryFilter !== 'All' && b.category !== categoryFilter) return false;
      if (!q) return true;
      return `${b.name} ${b.description} ${b.category} ${b.slug}`.toLowerCase().includes(q);
    });
  }, [catalog, catalogQuery, categoryFilter]);

  const targetProtected = Boolean(target?.is_owner && !isOwner);

  const openConfirm = (pending: PendingConfirm) => {
    setReason('');
    setConfirmPrivileged(false);
    setError(null);
    setConfirm(pending);
  };

  const executeConfirm = async () => {
    if (!confirm || !target) return;
    const isPrivileged = confirm.badge.owner_only;
    if (isPrivileged && !confirmPrivileged) {
      setError(`Tick the confirmation checkbox to ${confirm.kind} the privileged ${confirm.badge.name} badge.`);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (confirm.kind === 'grant') {
        await apiFetch(`/api/v1/sync/admin/v2/accounts/${encodeURIComponent(target.id)}/badges`, {
          method: 'POST',
          body: JSON.stringify({
            badge_id: confirm.badge.id,
            reason: reason.trim() || undefined,
            confirm_privileged: isPrivileged ? true : undefined,
          }),
        });
        setNotice(`Granted "${confirm.badge.name}" badge to @${target.username}. Recorded in audit logs.`);
      } else {
        await apiFetch(
          `/api/v1/sync/admin/v2/accounts/${encodeURIComponent(target.id)}/badges/${encodeURIComponent(confirm.badge.id)}`,
          {
            method: 'DELETE',
            body: JSON.stringify({
              reason: reason.trim() || undefined,
              confirm_privileged: isPrivileged ? true : undefined,
            }),
          },
        );
        setNotice(`Removed "${confirm.badge.name}" badge from @${target.username}. Recorded in audit logs.`);
      }
      setConfirm(null);
      setReason('');
      setConfirmPrivileged(false);
      await Promise.all([
        loadTargetAccount(target.id),
        loadCatalogAndHistory(historyFilterUserOnly ? target.id : null),
      ]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Badge update failed.');
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && <div className="alert alertError">{error}</div>}
      {notice && <div className="alert alertSuccess">{notice}</div>}

      <div className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
          <div>
            <h3 style={{ margin: 0, fontSize: 15 }}>Badge Management</h3>
            <p className="dim" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
              Grant or remove SYNC profile badges. The <strong>Founder</strong> and <strong>Administrator</strong> identity badges are strictly{' '}
              <strong>Owner-only</strong> — separate from admin roles — and all changes are immutably audit-logged.
            </p>
          </div>
          <span className={`pill ${isOwner ? 'pillYellow' : 'pillBlue'}`}>
            {isOwner ? 'Owner Authority Active' : 'Standard Admin (Privileged Badges Locked)'}
          </span>
        </div>

        <div className="row">
          <input
            className="input"
            style={{ flex: 1 }}
            placeholder="Search SYNC account by username, display name, or ID…"
            value={searchQ}
            onChange={(e) => setSearchQ(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void searchUsers()}
          />
          <button className="btn btnPrimary" onClick={() => void searchUsers()}>Search Account</button>
        </div>

        {candidates.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {candidates.map((u) => (
              <button
                key={u.id}
                className="btn between"
                style={{ width: '100%' }}
                onClick={() => {
                  setCandidates([]);
                  void loadTargetAccount(u.id);
                }}
              >
                <span>
                  {u.global_name || u.username} (@{u.username})
                  {u.is_founder ? ' · Owner' : ''}
                </span>
                <span className="mono dim">{u.badge_count} badges · {u.id}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {target && (
        <div className="twoCol">
          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            <div className="between" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 15 }}>
                  Owned Badges — @{target.username} ({target.badges.length})
                </h3>
                <div className="mono dim" style={{ fontSize: 11.5 }}>{target.id}</div>
              </div>
              {target.is_owner && <span className="pill pillYellow">Owner Account</span>}
            </div>

            {targetProtected && (
              <div className="alert alertError">
                Only the verified SYNC Owner can add or remove badges on the owner account.
              </div>
            )}

            {target.badges.length === 0 ? (
              <p className="dim" style={{ margin: 0, fontSize: 13 }}>This account currently has no badges.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 440, overflowY: 'auto' }}>
                {target.badges.map((b) => {
                  const locked = (b.owner_only && !isOwner) || targetProtected;
                  return (
                    <div
                      key={b.id}
                      className="between"
                      style={{
                        gap: 10,
                        padding: '10px 12px',
                        borderRadius: 10,
                        border: '1px solid var(--border)',
                        background: 'rgba(255,255,255,0.02)',
                      }}
                    >
                      <div className="row" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
                        <span style={{ width: 26, height: 26, flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: b.svg }} />
                        <div style={{ minWidth: 0 }}>
                          <div className="row" style={{ gap: 6 }}>
                            <strong style={{ fontSize: 13 }}>{b.name}</strong>
                            {b.owner_only && (
                              <span className="pill pillYellow" style={{ gap: 4 }}>
                                <IconLock size={11} /> Owner-Only
                              </span>
                            )}
                          </div>
                          <div className="dim" style={{ fontSize: 11.5 }}>{b.category} • {b.description}</div>
                        </div>
                      </div>
                      <button
                        className={`btn btnSm ${locked ? '' : 'btnDanger'}`}
                        disabled={locked}
                        title={
                          targetProtected
                            ? 'Owner account is protected'
                            : b.owner_only && !isOwner
                              ? 'Only the verified SYNC Owner can remove this badge'
                              : `Remove ${b.name} badge`
                        }
                        onClick={() => openConfirm({ kind: 'remove', badge: b })}
                      >
                        {locked ? <><IconLock size={12} /> Locked</> : 'Remove Badge'}
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>Available SYNC Badges ({filteredCatalog.length})</h3>
            <div className="row" style={{ gap: 8 }}>
              <input
                className="input"
                style={{ flex: 1 }}
                placeholder="Filter badges…"
                value={catalogQuery}
                onChange={(e) => setCatalogQuery(e.target.value)}
              />
              <select className="input" style={{ width: 150 }} value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
                {categories.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 400, overflowY: 'auto' }}>
              {filteredCatalog.map((b) => {
                const alreadyOwned = ownedIds.has(b.id);
                const locked = !b.can_manage || targetProtected;
                return (
                  <div
                    key={b.id}
                    className="between"
                    style={{
                      gap: 10,
                      padding: '10px 12px',
                      borderRadius: 10,
                      border: '1px solid var(--border)',
                      opacity: alreadyOwned ? 0.72 : 1,
                    }}
                  >
                    <div className="row" style={{ flexWrap: 'nowrap', minWidth: 0 }}>
                      <span style={{ width: 26, height: 26, flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: b.svg }} />
                      <div style={{ minWidth: 0 }}>
                        <div className="row" style={{ gap: 6 }}>
                          <strong style={{ fontSize: 13 }}>{b.name}</strong>
                          {b.owner_only && (
                            <span className="pill pillYellow" style={{ gap: 4 }}>
                              <IconLock size={11} /> Owner-Only
                            </span>
                          )}
                        </div>
                        <div className="dim" style={{ fontSize: 11.5 }}>{b.category} • {b.description}</div>
                      </div>
                    </div>
                    {alreadyOwned ? (
                      <span className="pill pillGreen">Owned</span>
                    ) : (
                      <button
                        className={`btn btnSm ${locked ? '' : 'btnPrimary'}`}
                        disabled={locked}
                        title={
                          targetProtected
                            ? 'Owner account is protected'
                            : !b.can_manage
                              ? 'Only the verified SYNC Owner can grant this badge'
                              : `Grant ${b.name} badge`
                        }
                        onClick={() => openConfirm({ kind: 'grant', badge: b })}
                      >
                        {locked ? <><IconLock size={12} /> Owner Only</> : 'Grant'}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        </div>
      )}

      <section className="card tableWrap" style={{ padding: 0 }}>
        <div className="between" style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)', flexWrap: 'wrap', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Badge Grant &amp; Removal History ({history.length})</h3>
          {target && (
            <label className="row muted" style={{ fontSize: 12.5, gap: 6, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={historyFilterUserOnly}
                onChange={(e) => setHistoryFilterUserOnly(e.target.checked)}
              />
              Filter to @{target.username}
            </label>
          )}
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Action</th>
              <th>Badge</th>
              <th>Account</th>
              <th>Administrator</th>
              <th>Reason</th>
              <th>Date</th>
            </tr>
          </thead>
          <tbody>
            {history.length === 0 ? (
              <tr><td colSpan={6} className="muted">No badge grant or removal records yet.</td></tr>
            ) : (
              history.map((h) => (
                <tr key={h.id}>
                  <td>
                    <span className={`pill ${h.action === 'granted' ? 'pillGreen' : 'pillRed'}`}>
                      {h.action === 'granted' ? 'GRANTED' : 'REMOVED'}
                    </span>
                    {h.privileged && <span className="pill pillYellow" style={{ marginLeft: 4 }}>Owner-Only</span>}
                  </td>
                  <td><strong>{h.badgeName}</strong></td>
                  <td>@{h.targetUsername}</td>
                  <td className="muted">{h.actorUsername} <span className="dim">({h.actorRole})</span></td>
                  <td className="muted">{h.reason || '—'}</td>
                  <td className="dim">{fmtDate(h.createdAt)}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {confirm && target && (
        <div className="modalBackdrop" onClick={() => setConfirm(null)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>
              {confirm.kind === 'remove' ? 'Confirm Remove Badge' : 'Confirm Grant Badge'}
            </h3>
            <div
              className="row"
              style={{
                gap: 12,
                padding: '12px',
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'rgba(255,255,255,0.03)',
              }}
            >
              <span style={{ width: 32, height: 32, flexShrink: 0 }} dangerouslySetInnerHTML={{ __html: confirm.badge.svg }} />
              <div>
                <div style={{ fontWeight: 800, fontSize: 14 }}>{confirm.badge.name}</div>
                <div className="dim" style={{ fontSize: 12 }}>{confirm.badge.category} • {confirm.badge.description}</div>
              </div>
            </div>

            {confirm.kind === 'remove' ? (
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Removing <strong>{confirm.badge.name}</strong> from <strong>@{target.username}</strong> will immediately make this badge{' '}
                <strong>disappear from their SYNC profile</strong>. This action is recorded in immutable audit logs.
              </p>
            ) : (
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>
                Grant <strong>{confirm.badge.name}</strong> to <strong>@{target.username}</strong>? The user will receive a native SYNC notification and this action will be recorded in immutable audit logs.
              </p>
            )}

            {confirm.badge.owner_only && (
              <div className="alert alertError" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ fontWeight: 700 }}>Privileged Owner-Only Badge</div>
                <div style={{ fontSize: 12.5 }}>
                  The <strong>{confirm.badge.name}</strong> badge is a protected platform identity badge (separate from admin roles).
                </div>
                <label className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 12.5 }}>
                  <input
                    type="checkbox"
                    checked={confirmPrivileged}
                    onChange={(e) => setConfirmPrivileged(e.target.checked)}
                  />
                  I confirm this privileged {confirm.kind === 'remove' ? 'removal' : 'assignment'} as the verified SYNC Owner.
                </label>
              </div>
            )}

            <div className="field">
              <label className="label">Optional Reason</label>
              <textarea
                className="textarea"
                maxLength={280}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder={confirm.kind === 'remove' ? 'Why is this badge being removed?' : 'Reason or note for granting this badge…'}
              />
            </div>

            <div className="row">
              <button
                className={`btn ${confirm.kind === 'remove' ? 'btnDanger' : 'btnPrimary'}`}
                disabled={busy || (confirm.badge.owner_only && !confirmPrivileged)}
                onClick={() => void executeConfirm()}
              >
                {busy
                  ? confirm.kind === 'remove' ? 'Removing…' : 'Granting…'
                  : confirm.kind === 'remove' ? 'Remove Badge' : 'Grant Badge'}
              </button>
              <button className="btn" onClick={() => setConfirm(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
