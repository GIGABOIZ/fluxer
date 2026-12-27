import { useEffect, useState } from 'react';
import { apiFetch, fmtDate, resolveMediaUrl } from '../api';

interface SubmissionItem {
  submissionId: string;
  guildId: string;
  guildName: string;
  live_guild_name?: string;
  live_icon?: string | null;
  live_banner?: string | null;
  live_member_count?: number;
  guildOwnerId: string;
  submittedByUsername: string;
  description: string;
  categoryType: number;
  primaryLanguage: string;
  customTags: string[];
  status: 'pending' | 'under_review' | 'approved' | 'rejected' | 'suspended';
  changesRequested: boolean;
  reviewReason: string | null;
  createdAt: string;
  updatedAt: string;
  history: Array<{ at: string; byUsername: string; fromStatus: string; toStatus: string; note: string | null }>;
}

const STATUS_PILL: Record<SubmissionItem['status'], string> = {
  pending: 'pillYellow',
  under_review: 'pillBlue',
  approved: 'pillGreen',
  rejected: 'pillRed',
  suspended: 'pillAmber',
};

export function CommunitiesView({ mode }: { mode: 'requests' | 'directory' }) {
  const defaultStatus = mode === 'directory' ? 'approved' : 'pending';
  const [statusFilter, setStatusFilter] = useState<string>(defaultStatus);
  const [search, setSearch] = useState('');
  const [items, setItems] = useState<SubmissionItem[]>([]);
  const [categories, setCategories] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [selected, setSelected] = useState<SubmissionItem | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async (st = statusFilter, q = search) => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ status: st, q });
      const res = await apiFetch<{ submissions: SubmissionItem[]; categories: Record<string, string> }>(
        `/api/v1/sync/admin/v2/communities?${qs}`,
      );
      setItems(res.submissions);
      setCategories(res.categories || {});
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load community submissions.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setStatusFilter(defaultStatus);
    void load(defaultStatus, '');
  }, [mode]);

  const act = async (
    item: SubmissionItem,
    action: 'under_review' | 'approve' | 'reject' | 'request_changes' | 'suspend' | 'restore',
  ) => {
    if (['reject', 'request_changes', 'suspend'].includes(action) && reason.trim().length < 3) {
      setError('Enter a reason before rejecting, requesting changes, or suspending.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiFetch(`/api/v1/sync/admin/v2/communities/${encodeURIComponent(item.submissionId)}/review`, {
        method: 'POST',
        body: JSON.stringify({ action, reason: reason.trim() || undefined }),
      });
      setNotice(`Updated "${item.live_guild_name || item.guildName}" (${action.replace('_', ' ')}).`);
      setSelected(null);
      setReason('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  const tabs =
    mode === 'directory'
      ? [
          { id: 'approved', label: 'Approved' },
          { id: 'suspended', label: 'Suspended' },
        ]
      : [
          { id: 'pending', label: 'Pending' },
          { id: 'under_review', label: 'Under Review' },
          { id: 'rejected', label: 'Rejected' },
          { id: 'all', label: 'All' },
        ];

  return (
    <>
      {error && <div className="alert alertError">{error}</div>}
      {notice && <div className="alert alertSuccess">{notice}</div>}

      <div className="card toolbar" style={{ justifyContent: 'space-between' }}>
        <div className="tabs">
          {tabs.map((t) => (
            <button
              key={t.id}
              className={`tabBtn ${statusFilter === t.id ? 'tabBtnActive' : ''}`}
              onClick={() => {
                setStatusFilter(t.id);
                void load(t.id, search);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="row">
          <input
            className="input"
            style={{ width: 240 }}
            placeholder="Search server name, ID, owner…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load()}
          />
          <button className="btn" onClick={() => void load()}>Search</button>
        </div>
      </div>

      {loading ? (
        <div className="card muted">Loading submissions…</div>
      ) : items.length === 0 ? (
        <div className="card muted">No community submissions found in this view.</div>
      ) : (
        <div className="cardGrid">
          {items.map((sub) => {
            const icon = resolveMediaUrl(sub.live_icon);
            return (
              <article key={sub.submissionId} className="card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div className="between">
                  <div className="row">
                    {icon ? (
                      <img src={icon} alt="" className="avatarCircle" />
                    ) : (
                      <span className="avatarCircle">{(sub.live_guild_name || sub.guildName).slice(0, 1).toUpperCase()}</span>
                    )}
                    <div>
                      <div style={{ fontWeight: 800 }}>{sub.live_guild_name || sub.guildName}</div>
                      <div className="dim" style={{ fontSize: 11.5 }}>
                        {categories[String(sub.categoryType)] || 'Community'} • {sub.live_member_count ?? 0} members
                      </div>
                    </div>
                  </div>
                  <span className={`pill ${STATUS_PILL[sub.status]}`}>{sub.status.replace('_', ' ')}</span>
                </div>
                <p className="muted" style={{ margin: 0, fontSize: 13, lineHeight: 1.45 }}>{sub.description}</p>
                <div className="row">
                  {sub.customTags.slice(0, 4).map((tag) => (
                    <span key={tag} className="pill">#{tag}</span>
                  ))}
                </div>
                <div className="dim" style={{ fontSize: 11.5 }}>
                  By @{sub.submittedByUsername} • {fmtDate(sub.createdAt)}
                </div>
                <button className="btn btnPrimary btnSm" style={{ marginTop: 'auto' }} onClick={() => { setSelected(sub); setReason(''); }}>
                  Review Submission
                </button>
              </article>
            );
          })}
        </div>
      )}

      {selected && (
        <div className="modalBackdrop" onClick={() => setSelected(null)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <div className="between">
              <h3 style={{ margin: 0 }}>{selected.live_guild_name || selected.guildName}</h3>
              <span className={`pill ${STATUS_PILL[selected.status]}`}>{selected.status.replace('_', ' ')}</span>
            </div>
            {resolveMediaUrl(selected.live_banner) && (
              <div className="profileBanner" style={{ height: 110, borderRadius: 10, backgroundImage: `url(${resolveMediaUrl(selected.live_banner)})` }} />
            )}
            <div className="muted" style={{ fontSize: 13, lineHeight: 1.5 }}>{selected.description}</div>
            <div className="dim" style={{ fontSize: 12 }}>
              Submission ID: <span className="mono">{selected.submissionId}</span><br />
              Guild ID: <span className="mono">{selected.guildId}</span><br />
              Owner ID: <span className="mono">{selected.guildOwnerId}</span> (@{selected.submittedByUsername})<br />
              Language: {selected.primaryLanguage} • Members: {selected.live_member_count ?? 0}
            </div>
            <div className="field">
              <label className="label">Staff Reason / Note (required for reject, request changes, suspend)</label>
              <textarea className="textarea" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Explain approval note, requested edits, or rejection reason…" />
            </div>
            <div className="row">
              {selected.status !== 'approved' && (
                <button className="btn btnPrimary" disabled={busy} onClick={() => void act(selected, selected.status === 'suspended' ? 'restore' : 'approve')}>
                  {selected.status === 'suspended' ? 'Restore Listing' : 'Approve & Publish'}
                </button>
              )}
              {selected.status === 'pending' && (
                <button className="btn" disabled={busy} onClick={() => void act(selected, 'under_review')}>Mark Under Review</button>
              )}
              {(selected.status === 'pending' || selected.status === 'under_review') && (
                <>
                  <button className="btn" disabled={busy} onClick={() => void act(selected, 'request_changes')}>Request Changes</button>
                  <button className="btn btnDanger" disabled={busy} onClick={() => void act(selected, 'reject')}>Reject</button>
                </>
              )}
              {selected.status === 'approved' && (
                <button className="btn btnDanger" disabled={busy} onClick={() => void act(selected, 'suspend')}>Suspend Listing</button>
              )}
              <button className="btn" onClick={() => setSelected(null)}>Close</button>
            </div>
            {selected.history.length > 0 && (
              <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
                <div className="kpiLabel" style={{ marginBottom: 8 }}>Submission History</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {[...selected.history].reverse().map((h, i) => (
                    <div key={i} className="dim" style={{ fontSize: 12 }}>
                      <strong style={{ color: 'var(--text)' }}>{h.toStatus}</strong> • {fmtDate(h.at)} by {h.byUsername}
                      {h.note ? ` — ${h.note}` : ''}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
