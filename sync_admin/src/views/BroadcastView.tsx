import { useEffect, useState } from 'react';
import { apiFetch, fmtDate, type AdminSession } from '../api';
import { IconRefresh } from '../components/Icons';

interface BroadcastPreview {
  eligible_count: number;
  skipped_count: number;
  direct_messages_disabled: boolean;
  max_length: number;
}

interface BroadcastRecord {
  broadcastId: string;
  mode: 'all' | 'test';
  content: string;
  actorUsername: string;
  totalEligible: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  createdAt: string;
}

interface SendResponse {
  ok: boolean;
  broadcast: BroadcastRecord;
  duplicate?: boolean;
  failed_user_ids?: string[];
}

export function BroadcastView({ session }: { session: AdminSession }) {
  const [preview, setPreview] = useState<BroadcastPreview | null>(null);
  const [history, setHistory] = useState<BroadcastRecord[]>([]);
  const [content, setContent] = useState('');
  const [loading, setLoading] = useState(true);
  const [busyMode, setBusyMode] = useState<'test' | 'all' | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmChecked, setConfirmChecked] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const maxLen = preview?.max_length ?? 4000;
  const trimmed = content.trim();
  const dmsDisabled = Boolean(preview?.direct_messages_disabled);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [p, h] = await Promise.all([
        apiFetch<BroadcastPreview>('/api/v1/sync/admin/v2/broadcast/preview'),
        apiFetch<{ broadcasts: BroadcastRecord[] }>('/api/v1/sync/admin/v2/broadcast/history'),
      ]);
      setPreview(p);
      setHistory(h.broadcasts);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load Syncia broadcast status.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const sendBroadcast = async (mode: 'test' | 'all') => {
    if (!trimmed) return;
    setBusyMode(mode);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<SendResponse>('/api/v1/sync/admin/v2/broadcast', {
        method: 'POST',
        signal: AbortSignal.timeout(120_000),
        body: JSON.stringify({
          content: trimmed,
          mode,
          confirm_all: mode === 'all',
          idempotency_key: `${session.user.id}:${mode}:${Date.now()}`,
        }),
      });
      const b = res.broadcast;
      if (mode === 'test') {
        setNotice(
          `Test DM sent from Syncia to @${session.user.username} (${b.sentCount} sent, ${b.failedCount} failed).`,
        );
      } else {
        setNotice(
          `Syncia broadcast complete — Sent: ${b.sentCount} • Skipped: ${b.skippedCount} • Failed: ${b.failedCount}.`,
        );
        setContent('');
        setConfirmOpen(false);
        setConfirmChecked(false);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Syncia broadcast failed.');
      setConfirmOpen(false);
      setConfirmChecked(false);
    } finally {
      setBusyMode(null);
    }
  };

  return (
    <>
      {error && <div className="alert alertError">{error}</div>}
      {notice && <div className="alert alertSuccess">{notice}</div>}
      {dmsDisabled && (
        <div className="alert alertError">
          Direct messages are currently disabled on this SYNC instance. Enable direct messages before sending Syncia broadcasts.
        </div>
      )}

      <div className="twoCol">
        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div className="between">
            <div>
              <h3 style={{ margin: 0, fontSize: 15 }}>Compose Syncia DM Broadcast</h3>
              <p className="muted" style={{ margin: '4px 0 0', fontSize: 12.5 }}>
                Messages are delivered directly from <strong>Syncia</strong> (@syncia) to each user&apos;s DM inbox in real time.
              </p>
            </div>
            <button className="btn btnSm" onClick={() => void load()} disabled={loading}>
              <IconRefresh size={14} /> Refresh
            </button>
          </div>

          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="pill pillYellow">
              {loading ? 'Counting users…' : `${preview?.eligible_count ?? 0} eligible recipients`}
            </span>
            <span className="pill">
              {loading ? '—' : `${preview?.skipped_count ?? 0} skipped (bots / system / deleted / suspended)`}
            </span>
          </div>

          <div className="field">
            <div className="between">
              <label className="label" htmlFor="syncia-broadcast-msg">Message Content</label>
              <span className="dim mono" style={{ fontSize: 11.5 }}>
                {content.length} / {maxLen}
              </span>
            </div>
            <textarea
              id="syncia-broadcast-msg"
              className="textarea"
              style={{ minHeight: 160, resize: 'vertical' }}
              maxLength={maxLen}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Write the message Syncia will DM to everyone on SYNC…"
              disabled={busyMode !== null}
            />
          </div>

          <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
            <button
              className="btn"
              disabled={!trimmed || busyMode !== null || dmsDisabled}
              onClick={() => void sendBroadcast('test')}
            >
              {busyMode === 'test' ? 'Sending Test DM…' : `Send Test DM to @${session.user.username}`}
            </button>
            <button
              className="btn btnPrimary"
              disabled={!trimmed || busyMode !== null || dmsDisabled || loading || (preview?.eligible_count ?? 0) === 0}
              onClick={() => {
                setConfirmChecked(false);
                setConfirmOpen(true);
              }}
            >
              {busyMode === 'all'
                ? 'Broadcasting…'
                : `Broadcast to All (${preview?.eligible_count ?? 0})`}
            </button>
          </div>
        </section>

        <section className="card" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Live DM Preview</h3>
          <div
            style={{
              background: '#09090d',
              border: '1px solid var(--border-strong)',
              borderRadius: 12,
              padding: 16,
              display: 'flex',
              gap: 12,
              alignItems: 'flex-start',
            }}
          >
            <div
              className="avatarCircle"
              style={{
                width: 40,
                height: 40,
                flexShrink: 0,
                background: 'linear-gradient(135deg, #8b5cf6, #ec4899)',
                color: '#fff',
                fontWeight: 900,
              }}
              aria-hidden="true"
            >
              S
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="row" style={{ gap: 6, marginBottom: 6 }}>
                <strong style={{ fontSize: 14 }}>Syncia</strong>
                <span className="pill pillYellow" style={{ fontSize: 10, padding: '2px 6px' }}>SYSTEM</span>
                <span className="dim" style={{ fontSize: 11.5 }}>Today</span>
              </div>
              <div
                style={{
                  fontSize: 13.5,
                  lineHeight: 1.5,
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-word',
                  color: trimmed ? 'var(--text)' : 'var(--text-dim)',
                }}
              >
                {trimmed || 'Your message preview will appear here as Syncia will send it.'}
              </div>
            </div>
          </div>
          <p className="dim" style={{ margin: 0, fontSize: 12, lineHeight: 1.45 }}>
            Each broadcast opens or reuses Syncia&apos;s official system DM channel with every eligible account, pushes a live gateway event to online users, and records an immutable audit log entry.
          </p>
        </section>
      </div>

      <section className="card tableWrap" style={{ padding: 0 }}>
        <div style={{ padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
          <h3 style={{ margin: 0, fontSize: 15 }}>Broadcast History ({history.length})</h3>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Mode</th>
              <th>Sent By</th>
              <th>Message</th>
              <th>Delivery</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={5} className="muted">Loading broadcast history…</td></tr>
            ) : history.length === 0 ? (
              <tr><td colSpan={5} className="muted">No Syncia broadcasts sent yet.</td></tr>
            ) : (
              history.map((b) => (
                <tr key={b.broadcastId}>
                  <td className="dim">{fmtDate(b.createdAt)}</td>
                  <td>
                    <span className={b.mode === 'all' ? 'pill pillYellow' : 'pill'}>
                      {b.mode === 'all' ? 'ALL USERS' : 'TEST'}
                    </span>
                  </td>
                  <td><strong>@{b.actorUsername}</strong></td>
                  <td style={{ maxWidth: 360, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>
                    {b.content.length > 180 ? `${b.content.slice(0, 180)}…` : b.content}
                  </td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    <span style={{ color: 'var(--green)' }}>{b.sentCount} sent</span>
                    {b.skippedCount > 0 ? <span className="dim"> • {b.skippedCount} skipped</span> : null}
                    {b.failedCount > 0 ? <span style={{ color: 'var(--red)' }}> • {b.failedCount} failed</span> : null}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </section>

      {confirmOpen && (
        <div className="modalBackdrop" onClick={() => busyMode === null && setConfirmOpen(false)}>
          <div className="modalCard" onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: 0 }}>Confirm Global Syncia DM</h3>
            <p className="muted" style={{ margin: 0, fontSize: 13.5 }}>
              Syncia will immediately send this direct message to <strong>{preview?.eligible_count ?? 0}</strong> eligible SYNC users.
            </p>
            <div
              style={{
                background: '#09090d',
                border: '1px solid var(--border-strong)',
                borderRadius: 10,
                padding: 12,
                fontSize: 13,
                lineHeight: 1.5,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: 180,
                overflowY: 'auto',
              }}
            >
              {trimmed}
            </div>
            <label className="row" style={{ gap: 8, cursor: 'pointer', fontSize: 13 }}>
              <input
                type="checkbox"
                checked={confirmChecked}
                onChange={(e) => setConfirmChecked(e.target.checked)}
                disabled={busyMode !== null}
              />
              <span>I understand this will DM every eligible SYNC user as Syncia and cannot be undone.</span>
            </label>
            <div className="row" style={{ justifyContent: 'flex-end', gap: 10 }}>
              <button className="btn" disabled={busyMode !== null} onClick={() => setConfirmOpen(false)}>
                Cancel
              </button>
              <button
                className="btn btnPrimary"
                disabled={!confirmChecked || busyMode !== null}
                onClick={() => void sendBroadcast('all')}
              >
                {busyMode === 'all' ? 'Sending to Everyone…' : 'Send Broadcast Now'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
