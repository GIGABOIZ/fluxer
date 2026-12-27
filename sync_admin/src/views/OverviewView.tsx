import { useEffect, useState } from 'react';
import { apiFetch, fmtDate, resolveMediaUrl, type AdminUserSummary } from '../api';

interface OverviewResponse {
  metrics: {
    total_accounts: number;
    total_servers: number;
    pending_submissions: number;
    approved_communities: number;
    suspended_communities: number;
    rejected_submissions: number;
    open_reports: number;
    total_gifts_granted: number;
    restricted_accounts: number;
  };
  recent_registrations: AdminUserSummary[];
  recent_actions: Array<{
    id: string;
    at: string;
    actorUsername: string;
    action: string;
    targetType: string;
    targetId: string;
    reason: string | null;
  }>;
  recent_submissions: Array<{
    submissionId: string;
    guildName: string;
    status: string;
    submittedByUsername: string;
    createdAt: string;
  }>;
}

export function OverviewView({
  onOpenAccount,
  onNavigate,
}: {
  onOpenAccount: (id: string) => void;
  onNavigate: (tab: string) => void;
}) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiFetch<OverviewResponse>('/api/v1/sync/admin/v2/overview'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load dashboard.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  if (loading) return <div className="card muted">Loading real platform telemetry…</div>;
  if (error) return <div className="alert alertError">{error}</div>;
  if (!data) return null;

  const m = data.metrics;
  return (
    <>
      <div className="kpiGrid">
        <div className="kpiCard">
          <span className="kpiLabel">Registered Accounts</span>
          <span className="kpiValue">{m.total_accounts.toLocaleString()}</span>
        </div>
        <div className="kpiCard">
          <span className="kpiLabel">Total Servers</span>
          <span className="kpiValue">{m.total_servers.toLocaleString()}</span>
        </div>
        <div className="kpiCard" style={{ cursor: 'pointer' }} onClick={() => onNavigate('community_requests')}>
          <span className="kpiLabel">Pending Submissions</span>
          <span className="kpiValue kpiYellow">{m.pending_submissions.toLocaleString()}</span>
        </div>
        <div className="kpiCard" style={{ cursor: 'pointer' }} onClick={() => onNavigate('communities')}>
          <span className="kpiLabel">Approved Communities</span>
          <span className="kpiValue">{m.approved_communities.toLocaleString()}</span>
        </div>
        <div className="kpiCard">
          <span className="kpiLabel">Suspended Communities</span>
          <span className="kpiValue">{m.suspended_communities.toLocaleString()}</span>
        </div>
        <div className="kpiCard" style={{ cursor: 'pointer' }} onClick={() => onNavigate('reports')}>
          <span className="kpiLabel">Open Reports</span>
          <span className="kpiValue">{m.open_reports.toLocaleString()}</span>
        </div>
      </div>

      <div className="twoCol">
        <section className="card">
          <div className="between" style={{ marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>Recent Registrations</h3>
            <button className="btn btnSm" onClick={() => onNavigate('accounts')}>View Directory</button>
          </div>
          {data.recent_registrations.length === 0 ? (
            <p className="dim">No accounts found yet.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {data.recent_registrations.map((u) => {
                const av = resolveMediaUrl(u.avatar_url);
                return (
                  <div key={u.id} className="between" style={{ gap: 10 }}>
                    <div className="row" style={{ minWidth: 0 }}>
                      {av ? (
                        <img src={av} alt="" className="avatarCircle" />
                      ) : (
                        <span className="avatarCircle">{u.username.slice(0, 1).toUpperCase()}</span>
                      )}
                      <div>
                        <div style={{ fontWeight: 700, fontSize: 13.5 }}>{u.global_name || u.username}</div>
                        <div className="dim" style={{ fontSize: 11.5 }}>@{u.username} • {fmtDate(u.created_at)}</div>
                      </div>
                    </div>
                    <button className="btn btnSm" onClick={() => onOpenAccount(u.id)}>Inspect</button>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="card">
          <div className="between" style={{ marginBottom: 12 }}>
            <h3 style={{ margin: 0, fontSize: 15 }}>Recent Admin Actions</h3>
            <button className="btn btnSm" onClick={() => onNavigate('audit')}>Full Audit Log</button>
          </div>
          {data.recent_actions.length === 0 ? (
            <p className="dim">No administrative actions recorded yet.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {data.recent_actions.map((a) => (
                <div key={a.id} style={{ paddingBottom: 8, borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                  <div className="between">
                    <span style={{ fontWeight: 700, fontSize: 13 }}>{a.action.replace(/_/g, ' ')}</span>
                    <span className="dim" style={{ fontSize: 11 }}>{fmtDate(a.at)}</span>
                  </div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {a.actorUsername} → {a.targetType} <span className="mono">{a.targetId.slice(0, 12)}</span>
                    {a.reason ? ` — ${a.reason}` : ''}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
