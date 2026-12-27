import { useEffect, useState } from 'react';
import { API_BASE, apiFetch, canPerm, fmtDate, type AdminSession } from '../api';

interface AuditRow {
  id: string;
  at: string;
  actorUsername: string;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string;
  reason: string | null;
}

export function AuditLogsView() {
  const [entries, setEntries] = useState<AuditRow[]>([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async (query = q) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ entries: AuditRow[] }>(`/api/v1/sync/admin/v2/audit?q=${encodeURIComponent(query)}`);
      setEntries(res.entries);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load audit logs.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load('');
  }, []);

  return (
    <>
      {error && <div className="alert alertError">{error}</div>}
      <div className="card row">
        <input className="input" style={{ maxWidth: 340 }} placeholder="Filter by actor, action, target, reason…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void load()} />
        <button className="btn btnPrimary" onClick={() => void load()}>Filter</button>
      </div>
      <div className="card tableWrap" style={{ padding: 0 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Actor</th>
              <th>Action</th>
              <th>Target</th>
              <th>Reason</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} className="muted">Loading audit trail…</td></tr>
            ) : entries.length === 0 ? (
              <tr><td colSpan={5} className="muted">No audit entries recorded yet.</td></tr>
            ) : (
              entries.map((e) => (
                <tr key={e.id}>
                  <td className="dim">{fmtDate(e.at)}</td>
                  <td><strong>{e.actorUsername}</strong> <span className="pill">{e.actorRole}</span></td>
                  <td className="mono">{e.action}</td>
                  <td className="mono dim">{e.targetType}:{e.targetId.slice(0, 14)}</td>
                  <td className="muted">{e.reason || '—'}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

interface StaffRow {
  userId: string;
  username: string;
  role: string;
  assignedByUsername: string;
  assignedAt: string;
}

export function AdminSettingsView({
  session,
  onRevokeSession,
}: {
  session: AdminSession;
  onRevokeSession: () => Promise<void>;
}) {
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [perms, setPerms] = useState<Record<string, string[]>>({});
  const [userIdInput, setUserIdInput] = useState('');
  const [roleInput, setRoleInput] = useState<'admin' | 'moderator' | 'reviewer'>('moderator');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await apiFetch<{ staff: StaffRow[]; role_permissions: Record<string, string[]> }>('/api/v1/sync/admin/v2/staff');
      setStaff(res.staff);
      setPerms(res.role_permissions);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load staff roster.');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const assign = async (targetUserId: string, role: string | null) => {
    setError(null);
    setNotice(null);
    try {
      await apiFetch('/api/v1/sync/admin/v2/staff', {
        method: 'PUT',
        body: JSON.stringify({ user_id: targetUserId, role }),
      });
      setNotice(role ? `Assigned ${role} role.` : 'Removed staff role.');
      setUserIdInput('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Role update failed.');
    }
  };

  return (
    <>
      {error && <div className="alert alertError">{error}</div>}
      {notice && <div className="alert alertSuccess">{notice}</div>}

      <section className="card">
        <div className="between">
          <div>
            <h3 style={{ margin: 0, fontSize: 15 }}>Active Admin Session</h3>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
              Signed in as <strong>@{session.user.username}</strong> ({session.role}) • Backend: <span className="mono">{API_BASE}</span>
            </p>
          </div>
          <button className="btn btnDanger" onClick={() => void onRevokeSession()}>Revoke Session & Sign Out</button>
        </div>
      </section>

      {canPerm(session, 'staff:manage') && (
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Assign Staff Role (Owner Only)</h3>
          <div className="row">
            <input className="input" style={{ maxWidth: 260 }} placeholder="Exact SYNC User ID" value={userIdInput} onChange={(e) => setUserIdInput(e.target.value)} />
            <select className="select" style={{ maxWidth: 180 }} value={roleInput} onChange={(e) => setRoleInput(e.target.value as 'admin' | 'moderator' | 'reviewer')}>
              <option value="admin">Admin</option>
              <option value="moderator">Moderator</option>
              <option value="reviewer">Community Reviewer</option>
            </select>
            <button className="btn btnPrimary" onClick={() => void assign(userIdInput.trim(), roleInput)} disabled={!userIdInput.trim()}>
              Assign Role
            </button>
          </div>
        </section>
      )}

      <section className="card tableWrap" style={{ padding: 0 }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Explicit Staff Assignments</h3>
        </div>
        <table className="table">
          <thead><tr><th>Username</th><th>User ID</th><th>Role</th><th>Assigned By</th><th /></tr></thead>
          <tbody>
            {staff.length === 0 ? (
              <tr><td colSpan={5} className="muted">No delegated staff assigned yet (Owner account holds full access).</td></tr>
            ) : (
              staff.map((s) => (
                <tr key={s.userId}>
                  <td><strong>@{s.username}</strong></td>
                  <td className="mono dim">{s.userId}</td>
                  <td><span className="pill pillYellow">{s.role}</span></td>
                  <td className="muted">{s.assignedByUsername}</td>
                  <td style={{ textAlign: 'right' }}>
                    {canPerm(session, 'staff:manage') && (
                      <button className="btn btnSm btnDanger" onClick={() => void assign(s.userId, null)}>Revoke</button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      <section className="card">
        <h3 style={{ margin: '0 0 10px', fontSize: 15 }}>Server-Side RBAC Matrix</h3>
        <div className="twoCol">
          {Object.entries(perms).map(([role, list]) => (
            <div key={role} className="card" style={{ background: '#070709' }}>
              <div style={{ fontWeight: 800, marginBottom: 6, textTransform: 'uppercase', color: 'var(--yellow)', fontSize: 12 }}>{role}</div>
              <div className="row" style={{ gap: 5 }}>
                {list.map((p) => <span key={p} className="pill mono" style={{ fontSize: 10.5 }}>{p}</span>)}
              </div>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
