import { useEffect, useState } from 'react';
import { apiFetch, fmtDate, resolveMediaUrl, type AdminUserSummary } from '../api';

export function AccountsView({ onOpenAccount }: { onOpenAccount: (id: string) => void }) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [rows, setRows] = useState<AdminUserSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const limit = 20;

  const load = async (q = query, f = filter, p = page) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ q, filter: f, page: String(p), limit: String(limit) });
      const res = await apiFetch<{ accounts: AdminUserSummary[]; total: number; page: number }>(`/api/v1/sync/admin/v2/accounts?${qs}`);
      setRows(res.accounts);
      setTotal(res.total);
      setPage(res.page);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load accounts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load('', 'all', 1);
  }, []);

  const totalPages = Math.max(1, Math.ceil(total / limit));

  return (
    <>
      {error && <div className="alert alertError">{error}</div>}
      <div className="card toolbar" style={{ justifyContent: 'space-between' }}>
        <div className="row" style={{ flex: 1 }}>
          <input
            className="input"
            style={{ maxWidth: 340 }}
            placeholder="Search username, display name, or exact ID…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load(query, filter, 1)}
          />
          <button className="btn btnPrimary" onClick={() => void load(query, filter, 1)}>Search</button>
        </div>
        <div className="tabs">
          {['all', 'verified', 'staff', 'suspended', 'bot'].map((f) => (
            <button
              key={f}
              className={`tabBtn ${filter === f ? 'tabBtnActive' : ''}`}
              onClick={() => {
                setFilter(f);
                void load(query, f, 1);
              }}
            >
              {f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
        </div>
      </div>

      <div className="card tableWrap" style={{ padding: 0 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Account</th>
              <th>Account ID</th>
              <th>Status</th>
              <th>Badges</th>
              <th>Created</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="muted">Searching account directory…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={6} className="muted">No matching accounts found.</td></tr>
            ) : (
              rows.map((u) => {
                const av = resolveMediaUrl(u.avatar_url);
                return (
                  <tr key={u.id}>
                    <td>
                      <div className="row">
                        {av ? <img src={av} alt="" className="avatarCircle" /> : <span className="avatarCircle">{u.username.slice(0, 1).toUpperCase()}</span>}
                        <div>
                          <div style={{ fontWeight: 700 }}>{u.global_name || u.username}</div>
                          <div className="dim" style={{ fontSize: 12 }}>@{u.username}</div>
                        </div>
                      </div>
                    </td>
                    <td className="mono dim">{u.id}</td>
                    <td>
                      <div className="row">
                        {u.is_founder && <span className="pill pillYellow">Founder</span>}
                        {u.is_staff && !u.is_founder && <span className="pill pillBlue">Staff</span>}
                        {u.is_suspended && <span className="pill pillRed">Suspended</span>}
                        {u.is_restricted && <span className="pill pillAmber">Restricted</span>}
                        {!u.is_suspended && !u.is_restricted && u.email_verified && <span className="pill pillGreen">Verified</span>}
                      </div>
                    </td>
                    <td>{u.badge_count}</td>
                    <td className="dim">{fmtDate(u.created_at)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <button className="btn btnSm btnPrimary" onClick={() => onOpenAccount(u.id)}>Open Profile</button>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="between">
        <span className="dim" style={{ fontSize: 12.5 }}>{total.toLocaleString()} accounts • Page {page} of {totalPages}</span>
        <div className="row">
          <button className="btn btnSm" disabled={page <= 1} onClick={() => void load(query, filter, page - 1)}>Previous</button>
          <button className="btn btnSm" disabled={page >= totalPages} onClick={() => void load(query, filter, page + 1)}>Next</button>
        </div>
      </div>
    </>
  );
}
