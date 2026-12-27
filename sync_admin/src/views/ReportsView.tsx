import { useEffect, useState } from 'react';
import { apiFetch, canPerm, fmtDate, type AdminSession } from '../api';

interface ReportSummary {
  reportId: string;
  reportType: 'message' | 'user' | 'guild';
  status: 'open' | 'reviewing' | 'resolved' | 'dismissed';
  category: string;
  reason: string;
  reporterUsername: string;
  targetUsername: string | null;
  targetGuildId: string | null;
  hasCapturedContext: boolean;
  createdAt: string;
}

interface ReportCaseDetail extends ReportSummary {
  capturedContext: string | null;
  resolutionNote: string | null;
  notes: Array<{ id: string; at: string; byUsername: string; body: string }>;
}

export function ReportsView({ session }: { session: AdminSession }) {
  const [statusFilter, setStatusFilter] = useState('all');
  const [reports, setReports] = useState<ReportSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [accessPromptId, setAccessPromptId] = useState<string | null>(null);
  const [accessReason, setAccessReason] = useState('');
  const [activeCase, setActiveCase] = useState<ReportCaseDetail | null>(null);
  const [resolutionNote, setResolutionNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (st = statusFilter) => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ reports: ReportSummary[] }>(`/api/v1/sync/admin/v2/reports?status=${encodeURIComponent(st)}`);
      setReports(res.reports);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load reports.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load('all');
  }, []);

  const openCase = async () => {
    if (!accessPromptId || accessReason.trim().length < 4) {
      setError('Enter an investigation reason (at least 4 characters) — access is audit logged.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ report: ReportCaseDetail }>(
        `/api/v1/sync/admin/v2/reports/${encodeURIComponent(accessPromptId)}`,
        { headers: { 'X-Sync-Access-Reason': accessReason.trim() } },
      );
      setActiveCase(res.report);
      setResolutionNote(res.report.resolutionNote || '');
      setAccessPromptId(null);
      setAccessReason('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to open case.');
    } finally {
      setBusy(false);
    }
  };

  const resolveCase = async (status: 'reviewing' | 'resolved' | 'dismissed') => {
    if (!activeCase) return;
    setBusy(true);
    setError(null);
    try {
      const res = await apiFetch<{ report: ReportCaseDetail }>(
        `/api/v1/sync/admin/v2/reports/${encodeURIComponent(activeCase.reportId)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status, resolution_note: resolutionNote.trim() || undefined }),
        },
      );
      setActiveCase(res.report);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not update report.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="card" style={{ borderColor: 'rgba(255,230,0,0.28)' }}>
        <strong style={{ fontSize: 13.5 }}>Privacy-Safe Case Moderation</strong>
        <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
          SYNC does not allow unrestricted browsing of private DMs. Staff may only inspect captured context inside explicitly
          submitted report cases, and every access requires a logged investigation reason.
        </p>
      </div>

      {error && <div className="alert alertError">{error}</div>}

      <div className="card tabs">
        {['all', 'open', 'reviewing', 'resolved', 'dismissed'].map((st) => (
          <button
            key={st}
            className={`tabBtn ${statusFilter === st ? 'tabBtnActive' : ''}`}
            onClick={() => {
              setStatusFilter(st);
              void load(st);
            }}
          >
            {st.charAt(0).toUpperCase() + st.slice(1)}
          </button>
        ))}
      </div>

      <div className="card tableWrap" style={{ padding: 0 }}>
        <table className="table">
          <thead>
            <tr>
              <th>Type</th>
              <th>Category</th>
              <th>Reporter</th>
              <th>Target</th>
              <th>Status</th>
              <th>Filed</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="muted">Loading moderation reports…</td></tr>
            ) : reports.length === 0 ? (
              <tr><td colSpan={7} className="muted">No reports filed in this queue.</td></tr>
            ) : (
              reports.map((r) => (
                <tr key={r.reportId}>
                  <td><span className="pill">{r.reportType}</span></td>
                  <td>{r.category}</td>
                  <td className="muted">{r.reporterUsername}</td>
                  <td>{r.targetUsername ? `@${r.targetUsername}` : r.targetGuildId || '—'}</td>
                  <td><span className={`pill ${r.status === 'open' ? 'pillYellow' : r.status === 'resolved' ? 'pillGreen' : ''}`}>{r.status}</span></td>
                  <td className="dim">{fmtDate(r.createdAt)}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className="btn btnSm" onClick={() => { setAccessPromptId(r.reportId); setAccessReason(''); }}>
                      Open Case
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {accessPromptId && (
        <div className="modalBackdrop" onClick={() => setAccessPromptId(null)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>Audit-Logged Case Access</h3>
            <p className="muted" style={{ margin: 0, fontSize: 13 }}>
              State why you are opening this moderation case. Your username, role, timestamp, and reason are recorded immutably.
            </p>
            <textarea className="textarea" value={accessReason} onChange={(e) => setAccessReason(e.target.value)} placeholder="e.g. Reviewing reported harassment message…" />
            <div className="row">
              <button className="btn btnPrimary" disabled={busy} onClick={() => void openCase()}>Record Reason & Open</button>
              <button className="btn" onClick={() => setAccessPromptId(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {activeCase && (
        <div className="modalBackdrop" onClick={() => setActiveCase(null)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <div className="between">
              <h3 style={{ margin: 0 }}>Case <span className="mono">{activeCase.reportId.slice(0, 8)}</span></h3>
              <span className="pill pillYellow">{activeCase.status}</span>
            </div>
            <div className="muted" style={{ fontSize: 13 }}>
              <strong>Reason:</strong> {activeCase.reason}
            </div>
            {activeCase.capturedContext && (
              <div className="card" style={{ background: '#050507', fontSize: 13, whiteSpace: 'pre-wrap' }}>
                <div className="kpiLabel" style={{ marginBottom: 6 }}>Captured Reported Context</div>
                {activeCase.capturedContext}
              </div>
            )}
            {canPerm(session, 'reports:resolve') && (
              <>
                <div className="field">
                  <label className="label">Resolution Note</label>
                  <textarea className="textarea" value={resolutionNote} onChange={(e) => setResolutionNote(e.target.value)} />
                </div>
                <div className="row">
                  <button className="btn" disabled={busy} onClick={() => void resolveCase('reviewing')}>Mark Reviewing</button>
                  <button className="btn btnSuccess" disabled={busy} onClick={() => void resolveCase('resolved')}>Resolve</button>
                  <button className="btn btnDanger" disabled={busy} onClick={() => void resolveCase('dismissed')}>Dismiss</button>
                  <button className="btn" onClick={() => setActiveCase(null)}>Close</button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
}
